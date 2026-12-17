# Bad tool vs good tool: `save` vs `create_note`

The same job, saving a note, designed two ways. The bad version is in `src/bad-tools.ts` (never registered), and the good one is `create_note` in `src/tools.ts`.

The model never sees our code. It sees only each tool's **name, description, input schema and annotations**, and picks a tool from those. So those four things decide whether it calls the tool correctly.

| | Bad: `save` | Good: `create_note` |
| --- | --- | --- |
| Name | `save`: save what? It could be a file, a setting or a contact | `create_note`: names the action and the thing, in the user's words |
| Description | None | Says what it does, when to use it ("note, save, record or remember") and that it returns an ID |
| Inputs | `data` and `type`, any strings, no limits, no explanation | `title` (1 to 120 characters), `body` (1 to 4,000), `kind` (one of five values), optional `account`, each with a `.describe()` |
| Annotations | None, so the host has to assume the worst | Not read-only, not destructive, not idempotent: the host knows it adds data and is safe to run once |
| Result | `"ok"` | The new note's ID and fields as structured content, plus a short summary |
| Errors | Throws `"bad input"` | Returns `isError: true` with a message that says how to fix the input |

## Why the good version gets called correctly more often

1. **It gets picked for the right requests.** Some clients, claude.ai among them, search tool names and descriptions for the user's words and show the model only the matches. "Save a note about my call with Ali" matches `create_note` and its description. `save` has no description, so it is either missed or picked for unrelated "save" requests.
2. **The model knows what to send.** With `data` and `type`, the model has to guess: is `data` the title, the text or JSON? What values does `type` take? Different guesses mean messy, inconsistent notes. Named, described fields with limits and an enum leave no guess, and a bad value is rejected before it is stored.
3. **It can recover.** When the input is wrong, the good tool says exactly what to fix, so the model retries correctly. The bad tool throws, and the model may tell the user the server is broken.
4. **It can do the next step.** The good tool returns the note's ID, so the model can read or delete that note later. After `"ok"`, the model can't find what it saved.
5. **The host can protect the user.** Annotations let Claude and ChatGPT decide when to ask before a call. With none, a client can't tell a harmless save from a delete.
