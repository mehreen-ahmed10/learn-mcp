import { env, withEnv } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tenantKey } from "../src/tenant";
import { connect, signUp, signUpAndConnect, Browser, type Connection } from "./auth-helpers";
import { callMcp, callTool, callToolHere, postMcp } from "./mcp-client";

// Company settings, inviting and removing people, and choosing a company when connecting.

const run = (who: Connection, tool: string, args: Record<string, unknown> = {}) => callTool(tool, args, 1, who.token);
const statusOf = async (who: Connection) => (await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "who_am_i", arguments: {} } }, who.token)).status;
const verify = (email: string) => env.AUTH_DB.prepare("UPDATE user SET emailVerified = 1 WHERE email = ?").bind(email).run(); // what npm run user:verify does
const makeMember = ({ userId, orgId }: Connection) => env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(userId, orgId).run();
const peopleIn = async (orgId: string) => (await env.AUTH_DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ?").bind(orgId).first<{ n: number }>())!.n;

type Invited = { link: string; role: string; expiresAt: string };
const invite = async (admin: Connection, email: string, role?: string) => {
  const result = await run(admin, "invite_member", { email, ...(role && { role }) });
  expect(result.isError, result.content[0]!.text).toBeFalsy();
  return result.structuredContent as unknown as Invited;
};
const idIn = (link: string) => new URL(link).searchParams.get("id")!;
/** What the Join button on /accept-invitation sends. */
const accept = (browser: Browser, link: string) =>
  browser.fetch("/api/auth/organization/accept-invitation", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invitationId: idIn(link) }) });

/** An admin with their company, and a verified person who has joined it. */
async function companyWithMember(role?: string) {
  const boss = await signUp("Boss Bano");
  const admin = await connect(boss.browser);
  const person = await signUp("Sana");
  await verify(person.email);
  expect((await accept(person.browser, (await invite(admin, person.email, role)).link)).status).toBe(200);
  return { boss, admin, person, member: await connect(person.browser, admin.orgId) };
}

describe("admin tools, used by a member", () => {
  it("are refused with a clear 403-style error, and change nothing", async () => {
    const usman = await signUpAndConnect("Usman");
    await makeMember(usman);
    for (const [tool, args] of [
      ["update_company_settings", { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1 }],
      ["invite_member", { email: "friend@example.com", role: "admin" }],
      ["remove_member", { email: "friend@example.com" }],
    ] as const) {
      const result = await run(usman, tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0]!.text, tool).toMatch(/^Forbidden \(403\): only company admins/);
    }
    expect(await env.AUTH_DB.prepare("SELECT 1 FROM invitation WHERE organizationId = ?").bind(usman.orgId).first()).toBeNull();
  });

  it("carry the right annotations, so an app knows when to ask first", async () => {
    const reader = await signUpAndConnect("Reader");
    const { tools } = ((await callMcp(1, "tools/list", {}, reader.token)) as { result: { tools: { name: string; annotations: Record<string, boolean> }[] } }).result;
    const hints = (name: string) => tools.find((t) => t.name === name)!.annotations;
    for (const name of ["list_my_companies", "get_company_settings"]) expect(hints(name)).toMatchObject({ readOnlyHint: true });
    for (const name of ["update_company_settings", "remove_member"]) expect(hints(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(hints("invite_member")).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});

describe.skipIf(!env.TEST_OWNER_URL)("company settings", () => {
  afterEach(() => vi.restoreAllMocks());
  const first = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 };
  const settingsOf = async (who: Connection) => (await run(who, "get_company_settings")).structuredContent!.settings;

  it("aren't guessed: they are empty until an admin sends all three", async () => {
    const ayesha = await signUpAndConnect("Ayesha");
    expect(await settingsOf(ayesha)).toBeNull();
    const partial = await run(ayesha, "update_company_settings", { currency: "PKR" });
    expect(partial.isError).toBe(true);
    expect(partial.content[0]!.text).toContain("all three are needed");
    expect(await settingsOf(ayesha)).toBeNull();
    expect((await run(ayesha, "update_company_settings", first)).structuredContent).toEqual({ settings: first });
    expect(await settingsOf(ayesha)).toEqual(first);
  });

  it("are cached under the company's own key, and an update clears the copy", async () => {
    const [ayesha, rival] = await Promise.all([signUpAndConnect("Ayesha"), signUpAndConnect("Rival")]);
    const theirs = { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 10.5 };
    await run(ayesha, "update_company_settings", first);
    await run(rival, "update_company_settings", theirs);
    const key = tenantKey(ayesha, "settings");
    expect(await env.COMPANY_CACHE.get(key)).toBeNull();
    expect(await settingsOf(ayesha)).toEqual(first);
    expect(await env.COMPANY_CACHE.get(key, "json")).toEqual(first);
    // It expires by itself within five minutes, so an old copy can't live on.
    const { keys } = await env.COMPANY_CACHE.list({ prefix: key });
    expect(keys[0]!.expiration! - Date.now() / 1000).toBeLessThanOrEqual(301);

    // The copy really is used: change it by hand and the tool shows that.
    await env.COMPANY_CACHE.put(key, JSON.stringify({ ...first, sales_threshold: 1 }));
    expect(await settingsOf(ayesha)).toMatchObject({ sales_threshold: 1 });

    // One field changes, the others stay, and the next read is right.
    await run(ayesha, "update_company_settings", { sales_threshold: 75000 });
    expect(await settingsOf(ayesha)).toEqual({ ...first, sales_threshold: 75000 });
    expect(await settingsOf(rival)).toEqual(theirs);
  });

  it("still work from Neon when the cache is down or holds rubbish", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ayesha = await signUpAndConnect("Ayesha");
    const down = async () => { throw new Error("KV is down"); };
    const broken = { ...env, COMPANY_CACHE: { get: down, put: down, delete: down } };
    const results = (await withEnv(broken, async () => [await callToolHere("update_company_settings", first, ayesha.token), await callToolHere("get_company_settings", {}, ayesha.token)])) as Awaited<ReturnType<typeof callTool>>[];
    for (const result of results) expect(result.structuredContent).toEqual({ settings: first });
    await env.COMPANY_CACHE.put(tenantKey(ayesha, "settings"), '{"currency":"rupees"}');
    expect(await settingsOf(ayesha)).toEqual(first);
  });

  it.each([
    ["no fields", {}, "Nothing to change"],
    ["a currency that doesn't exist", { ...first, currency: "ABC" }, "isn't a currency code"],
    ["a month 13", { ...first, fiscal_year_start_month: 13 }, "fiscal_year_start_month"],
    ["a negative threshold", { ...first, sales_threshold: -1 }, "sales_threshold"],
  ])("refuse %s", async (_what, change, message) => {
    const ayesha = await signUpAndConnect("Ayesha");
    const result = await run(ayesha, "update_company_settings", change);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(message);
    expect(await settingsOf(ayesha)).toBeNull();
  });
});

describe("inviting someone", () => {
  it("lets the right, verified person join, as a member unless the admin said otherwise", async () => {
    const { admin, member } = await companyWithMember();
    expect((await run(member, "who_am_i")).structuredContent).toMatchObject({ orgId: admin.orgId, role: "member" });
    const { member: second } = await companyWithMember("admin");
    expect((await run(second, "who_am_i")).structuredContent).toMatchObject({ role: "admin" });
  });

  it("needs a verified email: having the link and the right address isn't enough", async () => {
    const admin = await signUpAndConnect("Boss Bano");
    const person = await signUp("Sana");
    const { link } = await invite(admin, person.email.toUpperCase()); // capitals don't matter
    expect((await accept(person.browser, link)).status).toBe(403);
    expect(await peopleIn(admin.orgId)).toBe(1);
    await verify(person.email);
    expect((await accept(person.browser, link)).status).toBe(200);
    expect((await accept(person.browser, link)).status).toBe(400); // a link works once
    expect(await peopleIn(admin.orgId)).toBe(2);
  });

  it("nobody can mark their own email as verified when they sign up", async () => {
    const { browser } = await signUp("Warm Up");
    const email = `sneaky.${crypto.randomUUID()}@example.com`;
    await browser.fetch("/api/auth/sign-up/email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Sneaky", email, password: "a-long-test-password", emailVerified: true }) });
    expect((await env.AUTH_DB.prepare("SELECT emailVerified FROM user WHERE email = ?").bind(email).first<{ emailVerified: number }>())?.emailVerified ?? 0).toBe(0);
  });

  it("refuses someone else who has the link, and someone who isn't signed in", async () => {
    const admin = await signUpAndConnect("Boss Bano");
    const { link } = await invite(admin, "sana@example.com");
    const thief = await signUp("Thief");
    await verify(thief.email);
    expect((await accept(thief.browser, link)).status).toBe(403);
    expect((await accept(new Browser(), link)).status).toBe(401);
    expect(await peopleIn(admin.orgId)).toBe(1);
  });

  it("refuses an invitation that has run out", async () => {
    const admin = await signUpAndConnect("Boss Bano");
    const person = await signUp("Sana");
    await verify(person.email);
    const { link, expiresAt } = await invite(admin, person.email);
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(48 * 3_600_000);
    await env.AUTH_DB.prepare("UPDATE invitation SET expiresAt = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), idIn(link)).run();
    expect((await accept(person.browser, link)).status).toBe(400);
  });

  it("gives the same link when asked twice, and a new one for another role", async () => {
    const admin = await signUpAndConnect("Boss Bano");
    const person = await signUp("Sana");
    await verify(person.email);
    const asMember = await invite(admin, person.email);
    expect((await invite(admin, person.email)).link).toBe(asMember.link);
    const asAdmin = await invite(admin, person.email, "admin");
    expect(asAdmin.link).not.toBe(asMember.link);
    expect((await accept(person.browser, asMember.link)).status).toBe(400); // replaced
    expect((await accept(person.browser, asAdmin.link)).status).toBe(200);
    const again = await run(admin, "invite_member", { email: person.email });
    expect(again.content[0]!.text).toContain("already in your company");
  });

  it("doesn't reveal that an address has an account in another company", async () => {
    const admin = await signUpAndConnect("Boss Bano");
    const stranger = await signUp("Stranger");
    const words = async (email: string) => (await run(admin, "remove_member", { email })).content[0]!.text.replace(email, "<email>");
    expect(await words(stranger.email)).toBe(await words("nobody-at-all@example.com"));
    expect((await run(admin, "invite_member", { email: stranger.email })).content[0]!.text).toContain("Invitation ready");
  });
});

describe("removing someone", () => {
  it("ends their access on the very next call, with the same token", async () => {
    const { admin, person, member } = await companyWithMember();
    expect(await statusOf(member)).toBe(200);
    expect((await run(admin, "remove_member", { email: person.email })).structuredContent).toEqual({ removed: person.email });
    expect(await statusOf(member)).toBe(403);
    expect(await statusOf(admin)).toBe(200);
    // The app's approval and refresh tokens for this company are gone too.
    for (const table of ["oauthConsent", "oauthRefreshToken"]) {
      expect(await env.AUTH_DB.prepare(`SELECT 1 FROM ${table} WHERE userId = ? AND referenceId = ?`).bind(member.userId, admin.orgId).first(), table).toBeNull();
    }
    // Their own company is untouched, and is the only one they can connect to now.
    const back = await connect(person.browser);
    expect(back.orgId).not.toBe(admin.orgId);
    expect(await statusOf(back)).toBe(200);
  });

  it("cancels the invitations that could bring them back", async () => {
    const { admin, person, member } = await companyWithMember("admin");
    const other = await signUp("Their Other Account");
    await verify(other.email);
    const { link } = await invite(member, other.email, "admin");
    await run(admin, "remove_member", { email: person.email });
    expect((await accept(other.browser, link)).status).toBe(400);
    expect(await peopleIn(admin.orgId)).toBe(1);
  });

  it("never touches another company, even for someone who is in both", async () => {
    const { person, member } = await companyWithMember();
    const outsider = await signUpAndConnect("Outsider");
    const result = await run(outsider, "remove_member", { email: person.email });
    expect(result.content[0]!.text).toContain("Nobody in your company");
    expect(await statusOf(member)).toBe(200);
  });

  it("won't remove the only admin, but will remove one of two", async () => {
    const { boss, admin, member } = await companyWithMember("admin");
    expect((await run(member, "remove_member", { email: boss.email })).isError).toBeFalsy();
    expect(await statusOf(admin)).toBe(403);
    const alone = await signUp("Alone");
    const only = await connect(alone.browser);
    const refused = await run(only, "remove_member", { email: alone.email });
    expect(refused.content[0]!.text).toContain("only admin");
    expect(await statusOf(only)).toBe(200);
  });
});

describe("someone in two companies", () => {
  it("picks one each time they connect, and each token stays in its own company", async () => {
    const { admin, person, member } = await companyWithMember();
    const own = (await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member WHERE userId = ? AND organizationId <> ?").bind(member.userId, admin.orgId).first<{ id: string }>())!.id;
    const home = await connect(person.browser, own);
    expect(home.orgId).toBe(own);
    expect((await run(home, "who_am_i")).structuredContent).toMatchObject({ orgId: own, role: "admin" });
    expect((await run(member, "who_am_i")).structuredContent).toMatchObject({ orgId: admin.orgId, role: "member" });

    // An admin at home, and still only a member at work.
    expect((await run(home, "list_company_members")).isError).toBeFalsy();
    expect((await run(member, "list_company_members")).isError).toBe(true);

    for (const [who, current] of [[home, "Sana's company"], [member, "Boss Bano's company"]] as const) {
      const { companies, howToSwitch } = (await run(who, "list_my_companies")).structuredContent as { companies: { name: string; role: string; current: boolean }[]; howToSwitch: string };
      expect(companies.map((c) => [c.name, c.role])).toEqual([["Sana's company", "admin"], ["Boss Bano's company", "member"]]);
      expect(companies.filter((c) => c.current).map((c) => c.name)).toEqual([current]);
      expect(howToSwitch).toMatch(/connects it again/);
    }
  });

  it("can't pick a company they aren't in", async () => {
    const { person } = await companyWithMember();
    const victim = await signUpAndConnect("Victim");
    await expect(connect(person.browser, victim.orgId)).rejects.toThrow(/set-active failed \(403\)/);
  });
});

describe("the pages", () => {
  it.each(["/sign-in", "/consent", "/choose-company", "/accept-invitation?id=<script>x</script>"])("%s runs only its own script and can't be framed", async (path) => {
    const response = await new Browser().fetch(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    const html = await response.text();
    expect(html).not.toContain("<script>x");
    expect(html).not.toMatch(/\$\{|@@/);
    expect(html.match(/<script>/g)).toHaveLength(1);
  });
});
