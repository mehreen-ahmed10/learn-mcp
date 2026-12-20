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
//   - GET or HEAD only, no redirects followed, a short timeout and a size limit
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024; // a metadata document is a few hundred bytes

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

  const response = await fetch(url, {
    method: request.method,
    headers: { Accept: request.headers.get("Accept") ?? "application/json" },
    // Return a redirect to Better Auth as it is; never follow it to another host.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const body = request.method === "HEAD" ? null : await readCapped(response, url);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};
