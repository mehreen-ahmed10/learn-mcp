import { afterEach, describe, expect, it, vi } from "vitest";
import { safeFetchClientMetadata } from "../src/auth/safe-fetch";
import { createAuth } from "../src/auth/auth";

// These tests replace the Worker's fetch with a fake, so no request leaves the test and we
// can make the "remote" server answer with any status we like.
const DOC_URL = "https://client.example.com/oauth/client.json";
const DOCUMENT = JSON.stringify({ client_id: DOC_URL, client_name: "Example", redirect_uris: ["https://client.example.com/cb"] });

function fakeRemote(response: () => Response) {
  const fake = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response());
  vi.stubGlobal("fetch", fake);
  return fake;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the CIMD fetcher refuses redirects", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} and does not follow it`, async () => {
      const remote = fakeRemote(
        () => new Response(null, { status, headers: { Location: "https://elsewhere.example.com/client.json" } }),
      );
      await expect(safeFetchClientMetadata(DOC_URL, { redirect: "manual" })).rejects.toThrow(
        new RegExp(`Refusing a ${status} redirect`),
      );
      // Exactly one request, to the client_id URL: the Location was never fetched.
      expect(remote).toHaveBeenCalledTimes(1);
      expect(String(remote.mock.calls[0]![0])).toBe(DOC_URL);
      expect(remote.mock.calls[0]![1]?.redirect).toBe("manual");
    });
  }
});

describe("the CIMD fetcher lets revalidation through", () => {
  it("passes a 304 Not Modified back with no body, and keeps its ETag", async () => {
    fakeRemote(() => new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
    const response = await safeFetchClientMetadata(DOC_URL, { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
    expect(response.headers.get("ETag")).toBe('"v1"');
  });

  it("forwards If-None-Match and If-Modified-Since, and drops other headers", async () => {
    const remote = fakeRemote(() => new Response(null, { status: 304 }));
    await safeFetchClientMetadata(DOC_URL, {
      headers: {
        Accept: "application/json",
        "If-None-Match": '"v1"',
        "If-Modified-Since": "Sun, 20 Dec 2026 10:00:00 GMT",
        Cookie: "session=should-never-leave",
      },
    });
    const sent = new Headers(remote.mock.calls[0]![1]?.headers);
    expect(sent.get("If-None-Match")).toBe('"v1"');
    expect(sent.get("If-Modified-Since")).toBe("Sun, 20 Dec 2026 10:00:00 GMT");
    expect(sent.get("Cookie")).toBeNull();
  });

  it("still returns a normal 200 document", async () => {
    fakeRemote(() => new Response(DOCUMENT, { status: 200, headers: { "Content-Type": "application/json", ETag: '"v1"' } }));
    const response = await safeFetchClientMetadata(DOC_URL);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ client_name: "Example" });
  });
});

describe("the CIMD fetcher's other limits", () => {
  for (const url of [
    "http://client.example.com/client.json", // not HTTPS
    "https://127.0.0.1/client.json", // an IP address
    "https://localhost/client.json", // a local name
    "https://client.example.com:8443/client.json", // a non-default port
    "https://user:pass@client.example.com/client.json", // credentials in the URL
  ]) {
    it(`never requests ${url}`, async () => {
      const remote = fakeRemote(() => new Response(DOCUMENT, { status: 200 }));
      await expect(safeFetchClientMetadata(url)).rejects.toThrow(/Refusing/);
      expect(remote).not.toHaveBeenCalled();
    });
  }

  it("stops reading a document larger than 64 KB", async () => {
    fakeRemote(() => new Response("x".repeat(70 * 1024), { status: 200 }));
    await expect(safeFetchClientMetadata(DOC_URL)).rejects.toThrow(/larger than/);
  });
});

describe("the auth secret", () => {
  const base = { database: undefined, baseURL: "http://localhost:8787", firstCompanyOf: async () => null, onNewCompany: async () => {} };
  for (const [label, secret] of [
    ["missing", ""],
    ["the .dev.vars.example placeholder", "replace-with-a-random-32-byte-secret"],
    ["too short", "short-secret"],
  ] as const) {
    it(`refuses a secret that is ${label}`, () => {
      expect(() => createAuth({ ...base, secret })).toThrow(/BETTER_AUTH_SECRET/);
    });
  }
});
