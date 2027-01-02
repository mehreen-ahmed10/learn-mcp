import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { memorySkillFiles, skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { PLAYBOOK_DESCRIPTION, PLAYBOOK_NAME, PLAYBOOK_URI, readPlaybook, renderPlaybook } from "./playbook";
import { tenantFrom } from "./tenant";
import { logFailure } from "./tool-helpers";

// Skills over MCP: instructions that an AI app can load from this server, next to the tools they use.
// The SDK answers skills/list, skills/get and resources/read, and works out each file's digest (its
// fingerprint) and size, so an app can check that it got the exact files its user approved.
// We decide what is served, who may see it, and how long an answer may be kept.

// ---------- shared skills: the same for every company ----------

// Every Markdown file in skills/ becomes public to every signed-in user of every company, so keep
// company data and drafts out of it. test/skills.test.ts holds the list of files we mean to serve.
const files = import.meta.glob<string>("../skills/**/*.md", { query: "?raw", import: "default", eager: true });
const sharedFiles = Object.fromEntries(
  // Git on Windows may turn line endings into \r\n. That would change a file's digest, and every
  // user would have to approve the skill again, so we always serve \n.
  Object.entries(files).map(([path, text]) => [path.replace("../skills/", ""), text.replaceAll("\r\n", "\n")]),
);
// They are checked once, when the Worker starts, and "strict" stops the start if a skill is broken,
// instead of leaving it out without a word.
const shared = (await SkillsExtension.load(memorySkillFiles(sharedFiles), { strict: true })).entries;

// ---------- company-playbook: built for the caller's company, on every request ----------

async function playbookText(ctx: ServerContext): Promise<string> {
  const tenant = tenantFrom(ctx); // from the verified token, never from the address the app asks for
  try {
    return renderPlaybook(await readPlaybook(tenant));
  } catch (error) {
    // An error, and not a list without the playbook: an app would take that as "it was removed".
    logFailure(PLAYBOOK_NAME, tenant, error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The company playbook couldn't be read just now. Try again in a few seconds.");
  }
}
const playbookEntry = async (ctx: ServerContext) => skillEntry(PLAYBOOK_NAME, { "SKILL.md": await playbookText(ctx) });

// ---------- both, behind one extension, because a server can have only one ----------

export const skills = new SkillsExtension({
  source: {
    list: async (_page, ctx) => ({ skills: [...shared, await playbookEntry(ctx)] }),
    get: async (uri, ctx) => (uri === PLAYBOOK_URI ? playbookEntry(ctx) : shared.find((skill) => skill.uri === uri)),
    read: async (uri, ctx) => {
      const path = uri.replace("skill://", "");
      const text = uri === PLAYBOOK_URI ? await playbookText(ctx) : Object.hasOwn(sharedFiles, path) ? sharedFiles[path] : undefined;
      return text === undefined ? undefined : { text, mimeType: "text/markdown" };
    },
    // For resources/list. Only names and descriptions, which are the same for everyone.
    listResources: async () => [
      ...shared.map(({ uri, frontmatter }) => ({ uri, name: frontmatter.name, description: frontmatter.description, mimeType: "text/markdown" })),
      { uri: PLAYBOOK_URI, name: PLAYBOOK_NAME, description: PLAYBOOK_DESCRIPTION, mimeType: "text/markdown" },
    ],
  },
  strict: true,
  // private: the answer depends on who asks, so only the caller's own app may keep it, never a cache
  // that people share. ttlMs 0: ask again each time, so a change isn't held back by an old copy.
  cacheHint: { ttlMs: 0, cacheScope: "private" },
});
