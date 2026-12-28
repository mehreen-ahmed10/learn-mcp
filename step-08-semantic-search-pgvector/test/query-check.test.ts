import { env, withEnv } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { signUpAndConnect, type Connection } from "./auth-helpers";
import { callToolHere } from "./mcp-client";
import { answersOf, loadZebra } from "./zebra";

// THE QUERY CHECK. Row-level security hides a query that forgot its "org_id = $1": the answer
// is still right, so the data matrix can't see the mistake. But one of our two guards is
// gone, and nobody knows. So here the tools run with the second guard switched off: their
// connection is the owner's, which has BYPASSRLS. Every query must keep companies apart by itself.
//
// Two identical companies make the same calls, one with row-level security and one without.
// If every query has its own filter, the answers are the same.

const withoutRls = <T>(work: () => Promise<T>) => withEnv({ ...env, HYPERDRIVE: { connectionString: env.TEST_OWNER_URL } }, work) as Promise<T>;

describe.skipIf(!env.TEST_OWNER_URL)("query check: every tool's own queries filter by company", () => {
  let guarded: Connection;
  let unguarded: Connection;
  beforeAll(async () => {
    guarded = await signUpAndConnect("Zara");
    unguarded = await signUpAndConnect("Zara");
    await loadZebra(guarded.orgId);
    await loadZebra(unguarded.orgId);
  });

  it("really does switch row-level security off for one of them", async () => {
    const companies = () => withDb(env.HYPERDRIVE, async (db) => (await db.query<{ n: number }>("SELECT count(DISTINCT org_id)::int AS n FROM orders")).rows[0]!.n);
    expect(await companies()).toBe(0);
    expect(await withoutRls(companies)).toBeGreaterThanOrEqual(3);
  });

  it("gives the same answer to every call with and without row-level security", async () => {
    const expected = await answersOf(guarded, (tool, args) => callToolHere(tool, args, guarded.token));
    const actual = await answersOf(unguarded, (tool, args) => withoutRls(() => callToolHere(tool, args, unguarded.token)));
    const different = expected.filter(([, answer], i) => JSON.stringify(answer) !== JSON.stringify(actual[i]![1])).map(([label]) => label);
    expect(different, "These calls run a query with no org_id filter of its own").toEqual([]);
    expect(actual).toHaveLength(expected.length);
  }, 120_000); // every call of every tool, twice, over the internet: more than 30 seconds on a slow evening
});
