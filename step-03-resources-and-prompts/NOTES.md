Live MCP URL: https://learn-mcp-step-03.mehreen-builds.workers.dev/mcp

# Step 03 notes: Resources and Prompts

The step 02 notes server, now offering its notes all three MCP ways: the four notes tools (unchanged), each note as a resource at `note://{id}`, and one prompt, `summarize_notes`. It deploys as its own Worker, `learn-mcp-step-03`, with its own KV namespace (`learn-mcp-step-03-notes`, bound as `NOTES`), so step 02 stays live and untouched.

## How it is built

- `src/resources.ts` registers one resource template, `note://{id}`.
  - `resources/list` shows the newest 50 notes from the KV metadata (one KV call), each with its title and a line like "meeting note · Lahore Traders · 2026-12-17".
  - `resources/read` returns the note as Markdown. An unknown or badly shaped ID never reaches KV and gets the standard not-found error (code -32602 with the URI in `error.data`, as the 2026-07-28 spec asks).
- `src/prompts.ts` registers `summarize_notes` with one optional text argument, `tag`. A tag that names a kind (`call`, `meeting`, `email`, `follow_up`, `general`) picks that kind; any other tag is read as an account. The prompt only builds a message telling the model to use `list_notes`, `get_note` and any attached `note://` resources, and to group the summary by account with follow-ups last.
- `src/tools.ts` is the step 02 tools, plus a callback that runs after a successful `create_note` or `delete_note`. `src/index.ts` uses it to call `handler.notify.resourcesChanged()`, which sends `notifications/resources/list_changed` to clients listening with `subscriptions/listen`.
- The notice only reaches clients listening on the same running copy of the Worker, because the server is stateless and Cloudflare runs many copies. That's fine here: the notice only says "fetch the list again", and the list always comes fresh from KV. I watched it arrive locally with two curl commands against `npm run dev`.
- Tests (`test/`): the step 02 tests, plus resources (template, list, read, removed after delete, not-found) and the prompt (listed with an optional tag, message with no tag, an account tag, a kind tag, a too-long tag). 15 tests in all.

## Run, test and deploy

Run these from inside `step-03-resources-and-prompts/`:

```powershell
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run deploy
```

The KV namespace was created once with `npx.cmd wrangler kv namespace create learn-mcp-step-03-notes`, and its id is in `wrangler.jsonc`.

## Testing in the clients

### claude.ai

First test (17 December):

- The **+** menu showed the **Summarise my notes** prompt, and running it worked: Claude listed and read the notes and summarised them.
- The menu did **not** list my notes as resources, so I couldn't attach a note there. Claude read the notes with `get_note` instead.

Retest after the redeploy with the fixed prompt wording (19 December):

- I saved a new call note ("Ali at Karachi Foods wants a price list on Friday", account Karachi Foods), and it was saved under the Karachi Foods account.
- **Summarise my notes** with the tag `Karachi Foods` summarised only the Karachi Foods notes.
- This time my note **did** show up as a resource: under **+** > **Plugins** > **Files**, "Call with Ali at Karachi Foods" was listed by its title, and I could attach it to the chat.
- Only one title was listed, although two Karachi Foods notes exist. The MCP Inspector showed why: both notes are titled "Call with Ali at Karachi Foods", so the menu shows what looks like one entry. Each note still has its own `note://` address.

### MCP Inspector

- **Resources:** List Templates showed the **Note** template (`note://{id}`), and List Resources showed "Call with Ali at Karachi Foods". Reading it returned the note as Markdown.
- **Prompts:** `summarize_notes` was listed, and **Get Prompt** with the tag `Karachi Foods` built the message.
- The message first said "whose kind is "Karachi Foods" or whose account…", which read oddly for an account name. I fixed the wording: an account tag now says "only my notes for the account "Karachi Foods"", and a kind tag such as `follow_up` says "only my follow_up notes". The tests check both.

Retest after the redeploy (19 December):

- The Inspector connected to the live URL over Streamable HTTP. It showed **MCP 2025-11-25**, so it used the older protocol version, and my server still answered it (the SDK keeps a fallback for older clients).
- **List Resources** showed 2 resources, both titled "Call with Ali at Karachi Foods". Opening one returned the note as `text/markdown`.
- **Get Prompt** for `summarize_notes` with the tag `Karachi Foods` returned the fixed wording: "Summarise only my notes for the account "Karachi Foods"".

### ChatGPT (developer mode)

- ChatGPT showed only the **tools**. I saw no menu for prompts or resources.
- "Summarise my notes for Karachi Foods" called `list_notes` and `get_note` and summarised two Karachi Foods notes. They were duplicates, because an earlier ChatGPT chat had already saved the same note a second time.

Retest after the redeploy (19 December):

- "Summarise my notes for Karachi Foods." worked for 7 seconds, read both Karachi Foods notes and pointed out that they were duplicates of the same call.
- **It added dates the notes don't contain.** It gave the date of the call as "December 17, 2026" and the deadline as "Friday, December 18, 2026". The notes only say Ali wants the price list "on Friday". December 17 is when the older note was saved (not necessarily when the call happened), and the newest note was saved on December 19, when "Friday" would mean December 25. So ChatGPT guessed the dates and presented them as facts. That's a hallucination, and the reason the prompt tells the model to "use only what the notes say". A rep should check dates against the note before sending anything to a customer.

## Screenshots

- `claude.png`: claude.ai running the **Summarise my notes** prompt from the **+** menu, summarising only the Karachi Foods notes.
- `claude-resource.png` (optional extra): the note "Call with Ali at Karachi Foods" under **+** > **Plugins** > **Files**.
- `chatgpt.png`: ChatGPT summarising the Karachi Foods notes, with **"Worked for 7s"** opened to show the `list_notes` and `get_note` calls.
- `inspector.png` (optional extra): the MCP Inspector reading a `note://` resource.

## Why MCP prompts are rarely used today

An MCP prompt is a ready-made request the **user** picks, usually from a slash menu or a "+" menu, before the model does anything. This server's `summarize_notes` is one: it only builds a message ("Summarise my notes, using list_notes and get_note…") and the model does the rest.

They have mostly fallen out of use for a few reasons:

- **The user has to find and pick them.** The model never chooses a prompt by itself. If the user just types "summarise my notes", the prompt is never used, even though it exists for exactly that.
- **Clients show them differently, or not at all.** Some hosts list them as slash commands, some tuck them into a menu, and some don't show them. So a server can't count on users seeing them.
- **They only start a conversation.** A prompt is a one-off message at the beginning. It can't guide the model halfway through a task, when it actually needs the know-how.
- **Good tool descriptions already do much of the job.** The model reads each tool's description and works out the steps itself, so many prompts would only repeat what the tools already say.

## How a skill served over MCP (step 10) is different

| | MCP prompt (this step) | Skill over MCP (step 10) |
| --- | --- | --- |
| **Who picks it** | The user, by choosing it from a menu | The model, when the task matches the skill's short description |
| **When it loads** | Once, at the start, as the first message | Only when needed: the model first sees a one-line summary, and reads the full instructions (a `skill://` resource) when the task calls for it |
| **What it holds** | One message template with text arguments | Instructions, plus any reference files or examples the skill needs |
| **Across clients** | Depends on each client having a prompt menu | Built on resources and tools, which every client supports, so it works the same in Claude and ChatGPT |

So a skill works better across clients because it doesn't depend on a menu that some clients lack, and because the model decides to use it at the right moment instead of waiting for the user to remember it. Prompts are still in the 2026-07-28 spec, which is why this step builds one, but for reusable procedures the bootcamp uses skills from step 10 on.

## Tool, resource or prompt? A review of the whole server

The rule I used: **the model decides** → tool; **the app or user attaches data** → resource; **the user starts a repeated task** → prompt. Anything that changes data must be a tool, because resources and prompts never change anything.

| Feature | It is a | Why |
| --- | --- | --- |
| `create_note` | Tool | It changes data (saves a note), and the model should decide when the user's words mean "save this". Only tools can have side effects. |
| `delete_note` | Tool | It removes data for good. It's a tool with `destructiveHint: true`, so the host asks the user first. Step 16 adds a proper confirmation. |
| `list_notes` | Tool | The model needs it on its own to find note IDs and to page through every note with a cursor, which `resources/list` can't do here. |
| `get_note` | Tool | The model reads a note when the conversation needs it, without the user attaching anything. |
| `note://{id}` | Resource | The same note, but chosen by the user or app: a rep attaches an account's notes to the chat on purpose. It's read-only and has a stable address. |
| Resource list changed notice | Notification | Not a primitive itself: it tells listening apps to fetch the `note://` list again after a create or delete. |
| `summarize_notes` | Prompt | A task the user repeats ("summarise my notes for Karachi Foods") and starts themselves. It only builds a message; the tools do the work. |

### Overlaps, and why they stay

- **`get_note` and `note://{id}` return the same note.** That's on purpose. The tool is for when the model decides it needs a note; the resource is for when the user decides to attach one. In my tests ChatGPT never offered resources, and claude.ai listed them only on my second try (under + > Plugins > Files). The model can't read a resource the user didn't attach, so removing `get_note` would leave those clients unable to read a note.
- **`list_notes` and `resources/list` both list notes.** The tool pages through all notes; the resource list shows only the newest 50 for a picker. Both read the same KV metadata, so they never disagree.

### What should move

- **Nothing needs to move now.** Every feature that changes data is a tool, and every resource and prompt is read-only.
- **Later, `summarize_notes` should become a skill (step 10).** Then the model would use it whenever someone asks for a summary, even without picking it from a menu, and it would work the same in every client.
- **Not worth adding:** per-note update notices (`resources/updated`). Notes can't be edited, only created or deleted, so the list-changed notice already covers every change.

## Practice questions

Practice:
1-D, 2-A, 3-B, 4-C, 5-D, 6-A, 7-B, 8-C, 9-D, 10-B 


## Reflection

- What I learned:I learned how to design MCP tools with clear names, descriptions, input schemas, structured outputs, annotations, and error handling. I also understood how resources and prompts differ from tools.
- What was hard and how I got past it: Understanding structured content, tool annotations, and error handling was challenging. I overcame this by reviewing Claude's explanations, testing the tools, and checking their responses.
- What I will learn next on my own: I will learn more about MCP resources, resource templates, prompts, and how to secure MCP servers with authentication.
