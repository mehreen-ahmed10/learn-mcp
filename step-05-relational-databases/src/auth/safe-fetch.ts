// The fetch that cimd() uses to read an AI app's Client ID Metadata Document.
//
// Why it exists: with CIMD, the app's client_id is a URL, and our server fetches it.
// A URL that someone else chose is a classic server-side request forgery (SSRF) risk:
// an attacker could point it at an internal address and make our server call it.
// Better Auth asks every app to supply a transport that refuses that.
//
// What Workers already give us: a Worker's outbound fetch leaves through Cloudflare's
// network, which can't reach private networks, loopback or the Worker's own host. So we
// can't (and don't need to) pin DNS answers ourselves, as the Node.js transport does.
// What we still check here, before any request leaves:
//   - HTTPS only, on the default port, with no user name or password in the URL
//   - no IP-address hosts and no local names (localhost, *.local, *.internal)
//   - GET or HEAD only, a short timeout and a size limit
//   - no redirects: a 301, 302, 303, 307 or 308 is refused, never followed or passed on,
//     because the document must come from the exact URL that is the client_id
// And one thing we must let through: 304 Not Modified. Better Auth caches a document and
// later asks "has it changed?" with If-None-Match (the ETag it saw) or If-Modified-Since.
// We forward those two headers, and a 304 means "use your cached copy".
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024; // a metadata document is a few hundred bytes

// The only request headers we pass on. Anything else Better Auth (or anyone) sets is dropped.
const FORWARDED_HEADERS = ["Accept", "If-None-Match", "If-Modified-Since"] as const;

// Every redirect status. 304 is not one of them: it is a cache answer, not a redirect.
const REDIRECT_STATUSES = new Set([300, 301, 302, 303, 305, 306, 307, 308]);

// Statuses that may not carry a body. A Response with one of these and a body (even an
// empty one) throws in the Workers runtime, so they must be rebuilt with a null body.
const NO_BODY_STATUSES = new Set([204, 205, 304]);

function isAllowedUrl(url: URL): boolean {
  if (url.protocol !== "https:" || url.port !== "") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  // IPv4 literals, and IPv6 literals (which URL keeps in brackets).
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return false;
  if (host === "localhost" || !host.includes(".")) return false;
  if (/\.(localhost|local|internal|lan|home|test|invalid)$/.test(host)) return false;
  return true;
}

// Reads the body chunk by chunk and stops at MAX_BYTES, so a huge or endless
// response can't use up the Worker's memory.
async function readCapped(response: Response, url: URL): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`Client metadata from ${url.origin} is larger than ${MAX_BYTES} bytes`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export const safeFetchClientMetadata: ClientMetadataResourceFetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (!isAllowedUrl(url)) {
    throw new Error(`Refusing to fetch client metadata from ${url.origin}: not a public HTTPS URL`);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    throw new Error(`Refusing ${request.method}: client metadata is only ever read`);
  }

  const headers = new Headers({ Accept: "application/json" });
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  // Stop at our own timeout, or earlier if Better Auth gives up first.
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(url, {
    method: request.method,
    headers,
    // Hand the redirect back to us instead of following it, so we can refuse it below.
    redirect: "manual",
    signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });

  if (REDIRECT_STATUSES.has(response.status)) {
    await response.body?.cancel();
    throw new Error(
      `Refusing a ${response.status} redirect from ${url.origin}: a client metadata document must be served at its client_id URL itself`,
    );
  }

  const noBody = request.method === "HEAD" || NO_BODY_STATUSES.has(response.status);
  if (noBody) await response.body?.cancel();
  const body = noBody ? null : await readCapped(response, url);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};
