import { exports } from "cloudflare:workers";

// Signs a test user up and connects them the way Claude or ChatGPT would: register an app,
// authorize, consent, and swap the code for an access token. Everything runs inside the
// Worker under test, against the local D1 database, so it proves the real flow works.

const BASE = "http://localhost:8787"; // BETTER_AUTH_URL in test mode
const REDIRECT_URI = "https://client.example.com/callback";

export interface Connection {
  token: string;
  userId: string;
  orgId: string;
  /** What the app would send later to get a new token without the user. */
  refresh: { client_id: string; refresh_token: string };
}

// A tiny browser with a cookie jar, because Better Auth keeps the signed-in session in a cookie.
export class Browser {
  private cookies = new Map<string, string>();

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Origin", BASE);
    if (this.cookies.size) {
      headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await exports.default.fetch(new Request(BASE + path, { ...init, headers, redirect: "manual" }));
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  async postJson(path: string, body: unknown): Promise<Record<string, unknown>> {
    const response = await this.fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json()) as Record<string, unknown>;
    if (!response.ok) throw new Error(`${path} failed (${response.status}): ${JSON.stringify(data)}`);
    return data;
  }
}

// Keeps only the signed part of a page's query, as the sign-in and consent pages do.
function signedQuery(url: URL): string {
  const signed = new Set(url.searchParams.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
  }
  return out.toString();
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const toBase64Url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: toBase64Url(new Uint8Array(digest)) };
}

/** Creates an account, and returns the browser that is signed in to it. */
export async function signUp(name: string): Promise<{ browser: Browser; email: string }> {
  const browser = new Browser();
  const email = `${name.toLowerCase().replace(/\W+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.com`;
  await browser.postJson("/api/auth/sign-up/email", { name, email, password: "a-long-test-password" });
  return { browser, email };
}

export const signUpAndConnect = async (name: string): Promise<Connection> => connect((await signUp(name)).browser);

/**
 * Connects an app for whoever is signed in. Someone in several companies is sent to
 * /choose-company; pick says which company they press there. Without it, meeting that page is an error.
 */
export async function connect(browser: Browser, pick?: string): Promise<Connection> {
  // The app registers itself (Dynamic Client Registration, our fallback).
  const client = await browser.postJson("/api/auth/oauth2/register", {
    client_name: "Test app",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  const clientId = String(client.client_id);

  // Already signed in, so authorize goes straight to the consent page.
  const { verifier, challenge } = await pkce();
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email offline_access",
    state: "test",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });
  const authorizeResponse = await browser.fetch(`/api/auth/oauth2/authorize?${authorize}`, {
    headers: { Accept: "application/json" },
  });
  let nextUrl = new URL(
    authorizeResponse.headers.get("Location") ?? String(((await authorizeResponse.json()) as { url: string }).url),
    BASE,
  );

  if (nextUrl.pathname === "/choose-company") {
    if (!pick) throw new Error("Sent to /choose-company, but the test didn't say which company to pick.");
    // The same two calls as the page (src/auth/pages.ts).
    await browser.postJson("/api/auth/organization/set-active", { organizationId: pick });
    const next = await browser.postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: signedQuery(nextUrl) });
    nextUrl = new URL(String(next.url), BASE);
  } else if (pick) throw new Error(`Expected /choose-company, got ${nextUrl.pathname}`);
  if (nextUrl.pathname !== "/consent") throw new Error(`Expected /consent, got ${nextUrl.pathname}`);

  const consent = await browser.postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: signedQuery(nextUrl) });
  const code = new URL(String(consent.url)).searchParams.get("code");
  if (!code) throw new Error(`No code after consent: ${JSON.stringify(consent)}`);

  const tokenResponse = await browser.fetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }),
  });
  const tokens = (await tokenResponse.json()) as { access_token?: string; refresh_token: string };
  if (!tokens.access_token) throw new Error(`No access token: ${JSON.stringify(tokens)}`);

  const claims = JSON.parse(atob(tokens.access_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as {
    sub: string;
    org_id: string;
  };
  return { token: tokens.access_token, userId: claims.sub, orgId: claims.org_id, refresh: { client_id: clientId, refresh_token: tokens.refresh_token } };
}

// One signed-in user per test file, created on first use, for tests that just need a caller.
let defaultConnection: Promise<Connection> | undefined;
export function defaultUser(): Promise<Connection> {
  defaultConnection ??= signUpAndConnect("Default Tester");
  return defaultConnection;
}
