import { memorySkillFiles, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";

// Skills over MCP: instructions that an AI app can load from this server, next to the tools they use.
// The SDK answers skills/list, skills/get and resources/read, and works out each file's digest (its
// fingerprint) and size, so an app can check that it got the exact files its user approved.
// We decide what is in the folder, who may see it, and how long an answer may be kept.

// Every Markdown file in skills/ becomes public to every signed-in user of every company, so keep
// company data and drafts out of it. test/skills.test.ts holds the list of files we mean to serve.
const files = import.meta.glob<string>("../skills/**/*.md", { query: "?raw", import: "default", eager: true });

// The same for every company. They are checked once, when the Worker starts, and "strict" stops the
// start if a skill is broken, instead of leaving it out without a word.
export const sharedSkills = await SkillsExtension.load(
  memorySkillFiles(
    Object.fromEntries(
      // Git on Windows may turn line endings into \r\n. That would change a file's digest, and every
      // user would have to approve the skill again, so we always serve \n.
      Object.entries(files).map(([path, text]) => [path.replace("../skills/", ""), text.replaceAll("\r\n", "\n")]),
    ),
  ),
  {
    strict: true,
    // private: only the caller's own app may keep an answer, never a cache that people share.
    // ttlMs 0: ask again each time, so a corrected skill isn't held back by an old copy.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  },
);
