Live MCP URL: https://learn-mcp-step-02.mehreen-builds.workers.dev/mcp

# Step 02 notes: Designing good tools

The step 01 server, turned into a notes toolset for Stockroom's sales reps: `list_notes`, `get_note`, `create_note` and `delete_note`. The notes are stored in Cloudflare Workers KV (namespace `learn-mcp-step-02-notes`, bound as `NOTES`), never in the Worker's memory. There is no sign-in yet (that comes in step 4), so only made-up notes go in it.

## How it is built

- `src/notes-store.ts` reads and writes notes in KV under `note:<id>`. Each key's metadata holds the title, kind, account and date, so `list_notes` needs one KV call. IDs like `note_8234012345678_1a2b3c4d` count down over time, so KV lists the newest first.
- `src/tools.ts` registers the four tools. Each has a title, a description that says when to use it and which tool to use instead, a tight Zod 4 input schema with error messages that say how to fix the input, an output schema, `structuredContent` plus a short text summary, and annotations:
  - `list_notes`, `get_note`: `readOnlyHint: true`
  - `create_note`: not read-only, not destructive, not idempotent
  - `delete_note`: `destructiveHint: true`, `idempotentHint: true`
- Not-found errors and a stale `cursor` return a clear message with a next step. A KV failure is caught by `safely()`, logged, and returned as a recoverable error instead of a thrown exception.
- `src/bad-tools.ts` is a deliberately bad version of `create_note` (`save`: no description, loose schema, returns `"ok"`). It is never registered. `TOOL-DESIGN-COMPARISON.md` explains why the good version is called correctly more often.
- Tests (`test/`): create, list, read and delete; paging; annotations and output schemas; error messages for bad input; a stale cursor; a KV failure; and 20 concurrent `create_note` calls that each read back from KV.

## Run, test and deploy

Run these from inside `step-02-tool-design/`:

```powershell
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run deploy
```

The KV namespace was created once with `npx.cmd wrangler kv namespace create learn-mcp-step-02-notes`, and its id is in `wrangler.jsonc`.

## Testing tool selection in Claude

| Prompt | Tool Claude used | Right? |
| --- | --- | --- |
| "I just got off the phone with Ali at Karachi Foods… can you jot that down?" | `create_note` | Yes |
| "Remind me to follow up with Sana at Lahore Traders next Tuesday…" | Claude's own scheduled reminder | No |
| "What notes do I have saved so far?" | `list_notes` | Yes |
| "Show me everything I wrote about Karachi Foods." | `get_note` | Yes |
| "I don't need the Lahore Traders reminder anymore, please get rid of it." | Deleted Claude's scheduled task | No (no note existed) |
| "Add a follow-up note: Sana at Lahore Traders, late invoice, next Tuesday." | `create_note` | Yes |

What I found:

- "Remind me" made Claude use its own scheduled reminder, not my notes tool. I changed `create_note`'s title to "Save a note or follow-up" and its description to mention follow-ups and reminder notes, but "remind me" still picked the reminder. That makes sense, because a note can't alert anyone at a set time. "Add a follow-up note…" picked `create_note`.
- In one chat the connector was off, so Claude saved the follow-up to its own memory instead. The connector has to be on in the chat for its tools to be picked.
- "Get rid of the reminder" deleted Claude's scheduled task, because that's where the reminder was. When I deleted a real note, Claude asked me before it ran `delete_note`, because the tool has `destructiveHint: true`. In **Auto** mode it doesn't ask.

## Testing in ChatGPT

I tested different prompts using ChatGPT with the Notes and Automations connectors.
- The prompt “Remind me to follow up with Sana at Lahore Traders next Tuesday about the late invoice” correctly selected the Automations tool and created a reminder.
- The prompt “Add a follow-up note: Sana at Lahore Traders, late invoice, next Tuesday” correctly selected the Notes tool and saved the note.
- When I asked to get rid of the Lahore Traders reminder, ChatGPT found the existing reminder and paused it.
- When I asked to delete the Lahore Traders note, ChatGPT selected the delete_note tool and deleted the note without asking for additional confirmation.

## Practice questions

Practice: 
1-B, 2-A, 3-C, 4-D, 5-A, 6-B, 7-D, 8-A, 9-C, 10-D

## Reflection

- What I learned: I learned how Claude/ChatGPT can use connectors to save notes, create reminders, retrieve information, and manage existing tasks.
- What was hard and how I got past it: Understanding which connector to use for different requests was a little challenging. I practised different prompts and observed how ChatGPT/Claude selected the correct tools.
- What I will learn next on my own: I will practise using more connectors, explore how tools work together, and learn how to manage tasks safely through AI.
