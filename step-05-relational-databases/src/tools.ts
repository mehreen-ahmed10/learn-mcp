import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { identityFrom, toRole } from "./auth/identity";
import {
  NOTE_ID_PATTERN,
  NOTE_KINDS,
  createNote,
  deleteNote,
  getNote,
  listNotes,
  noteSchema,
  noteSummarySchema,
  type NoteSummary,
} from "./notes-store";

// Tool names, descriptions and schemas are prompts: the model reads them to decide
// which tool to call and what to send, so they say plainly what each tool does, when to
// use it, and which sibling tool to use instead.

const noteId = z
  .string()
  .trim()
  .regex(NOTE_ID_PATTERN, "A note ID looks like note_8234012345678_1a2b3c4d. Call list_notes to find one.")
  .describe("The note's ID, as returned by list_notes or create_note, for example note_8234012345678_1a2b3c4d.");

const listNotesInput = z.object({
  limit: z
    .number()
    .int()
    .min(1, "limit must be between 1 and 50.")
    .max(50, "limit can be at most 50. To see more notes, use the nextCursor from the result to get the next page.")
    .default(20)
    .describe("How many notes to return, newest first. Between 1 and 50; defaults to 20."),
  cursor: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe("The nextCursor from a previous list_notes call, to get the next page. Leave it out for the first page."),
});

const getNoteInput = z.object({ id: noteId });

const createNoteInput = z.object({
  title: z
    .string()
    .trim()
    .min(1, "The title is empty. Give the note a short title, for example \"Call with Ali at Karachi Foods\".")
    .max(120, "The title is over 120 characters. Shorten it and put the details in body.")
    .describe("A short title, for example \"Call with Ali at Karachi Foods\". Up to 120 characters."),
  body: z
    .string()
    .trim()
    .min(1, "The body is empty. Put the note's text in body.")
    .max(4000, "The body is over 4,000 characters. Shorten it, or split it into two notes.")
    .describe("The full note text, in the user's words. Up to 4,000 characters."),
  kind: z
    .enum(NOTE_KINDS, {
      error: "kind must be one of call, meeting, email, follow_up or general. Use general if none of them fits.",
    })
    .default("general")
    .describe("What kind of note it is: call, meeting, email, follow_up or general. Defaults to general."),
  account: z
    .string()
    .trim()
    .min(1, "account is empty. Leave account out if the note isn't about a customer account.")
    .max(100, "account is over 100 characters. Use just the account's name, for example \"Karachi Foods\".")
    .optional()
    .describe("The customer account the note is about, for example \"Karachi Foods\". Leave it out if there isn't one."),
});

const deleteNoteInput = z.object({ id: noteId });

// Output schemas: the shape of each tool's structuredContent. Programs (and from step 9,
// widgets) read these fields directly instead of parsing the text summary.
const listNotesOutput = z.object({
  notes: z.array(noteSummarySchema).describe("The notes on this page, newest first, without their full text."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to list_notes to get the next page, or null when there are no more notes."),
});

const deleteNoteOutput = z.object({
  deletedId: z.string().describe("The ID of the note that was deleted."),
});

// A company in this step has a handful of people; this cap keeps the reply small if not.
const MAX_MEMBERS = 100;

const companyMembersOutput = z.object({
  members: z
    .array(
      z.object({
        name: z.string().describe("The member's name."),
        email: z.string().describe("The member's email address."),
        role: z.enum(["admin", "member"]).describe("Their role in the company."),
        joinedAt: z.string().describe("When they joined the company, as an ISO 8601 timestamp in UTC."),
      }),
    )
    .describe(`The company's members, earliest first, at most ${MAX_MEMBERS}.`),
});

const whoAmIOutput = z.object({
  userId: z.string().describe("The signed-in user's ID."),
  orgId: z.string().describe("The ID of the company this connection is for."),
  role: z.enum(["admin", "member"]).describe("The user's current role in that company."),
});

// A tool error the model can read and act on. isError tells the model the call failed,
// and the text says what went wrong and what to do next.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// Runs a tool's work and turns an unexpected failure (KV down, rate limited, a bad cursor)
// into a recoverable error instead of an exception. The details go to the Worker's logs,
// not to the model: internal error text is no help to it and can leak how the server works.
export async function safely<T>(tool: string, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await work();
  } catch (error) {
    console.error(`${tool} failed`, error);
    return toolError(
      `${tool} couldn't reach the notes store just now, so nothing was changed. Try again in a moment; if it keeps failing, tell the user the notes service is having trouble.`,
    );
  }
}

function summaryLine(note: NoteSummary): string {
  const account = note.account ? ` · ${note.account}` : "";
  return `- ${note.id}: ${note.title} (${note.kind}${account}, ${note.createdAt})`;
}

// onNotesChanged runs after a note is created or deleted, so index.ts can tell listening
// clients that the list of note:// resources has changed. The tools don't need to know how.
// authDb is the sign-in database (D1), used only by list_company_members to read the
// company's member list. Notes stay in KV.
export function registerTools(
  server: McpServer,
  notes: KVNamespace,
  authDb: D1Database,
  onNotesChanged: () => void = () => {},
): void {
  // Shows the identity the server worked out from the token, so you can check sign-in
  // end to end from Claude or ChatGPT. It takes no input: the caller can't claim to be
  // anyone else.
  server.registerTool(
    "who_am_i",
    {
      title: "Who am I",
      description:
        "Show who the server thinks is calling: the signed-in user's ID, the company they connected with, and their role there (admin or member). Use this when the user asks which account or company they are using.",
      inputSchema: z.object({}),
      outputSchema: whoAmIOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      const { userId, orgId, role } = identityFrom(ctx);
      return {
        content: [{ type: "text" as const, text: `You are user ${userId}, signed in to company ${orgId} as ${role}.` }],
        structuredContent: { userId, orgId, role },
      };
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List the user's saved notes, newest first, with each note's ID, title, kind, account and date (no full text). Use this when the user asks what notes they have, or to find a note's ID. To read one note in full, use get_note.",
      inputSchema: listNotesInput,
      outputSchema: listNotesOutput,
      // Only reads, so a host may run it without asking the user first.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }, ctx) =>
      safely("list_notes", async () => {
        const page = await listNotes(notes, identityFrom(ctx), { limit, cursor });
        // An empty page after a cursor doesn't mean there are no notes: the cursor may be stale.
        if (page.notes.length === 0 && cursor) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No more notes on this page. The cursor may be out of date: call list_notes without a cursor to start again from the newest note.",
              },
            ],
            structuredContent: { notes: [], nextCursor: null },
          };
        }
        if (page.notes.length === 0) {
          return {
            content: [{ type: "text" as const, text: "There are no notes yet. Use create_note to add one." }],
            structuredContent: { notes: [], nextCursor: null },
          };
        }
        const more = page.nextCursor
          ? `\nMore notes exist: call list_notes again with cursor "${page.nextCursor}".`
          : "";
        return {
          content: [
            { type: "text" as const, text: `${page.notes.length} note(s), newest first:\n${page.notes.map(summaryLine).join("\n")}${more}` },
          ],
          structuredContent: page,
        };
      }),
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Get one note's full text by its ID. Use this when the user wants to read or check a specific note. If you don't have the ID, call list_notes first.",
      inputSchema: getNoteInput,
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }, ctx) =>
      safely("get_note", async () => {
        // Looks only among the caller's own notes, so someone else's ID is just "not found".
        const note = await getNote(notes, identityFrom(ctx), id);
        if (!note) {
          return toolError(
            `No note has the ID ${id}. It may have been deleted, or the ID may be mistyped. Call list_notes to see the notes that exist and their IDs.`,
          );
        }
        const account = note.account ? `Account: ${note.account}\n` : "";
        return {
          content: [
            {
              type: "text",
              text: `${note.title} (${note.kind}, ${note.createdAt})\nID: ${note.id}\n${account}\n${note.body}`,
            },
          ],
          structuredContent: note,
        };
      }),
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a note or follow-up",
      description:
        "Save a new note, follow-up or reminder note to the user's notes, such as what happened on a customer call or someone to follow up with. Use this when the user asks you to note, jot down, save, record or remember something, or to keep a follow-up about a customer. It stores the note only and does not send an alert at a set time. Returns the new note's ID.",
      inputSchema: createNoteInput,
      outputSchema: noteSchema,
      // Adds data but never changes or removes an existing note, so it isn't destructive.
      // Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      safely("create_note", async () => {
        const note = await createNote(notes, identityFrom(ctx), input);
        onNotesChanged();
        return {
          content: [{ type: "text" as const, text: `Saved note ${note.id}: ${note.title}.` }],
          structuredContent: note,
        };
      }),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its ID. Use this only when the user asks to delete or remove a specific note. If you don't have the ID, call list_notes first.",
      inputSchema: deleteNoteInput,
      outputSchema: deleteNoteOutput,
      // Removes data for good, so a host should ask the user before running it.
      // Idempotent: deleting the same note again changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }, ctx) =>
      safely("delete_note", async () => {
        const deleted = await deleteNote(notes, identityFrom(ctx), id);
        if (!deleted) {
          return toolError(
            `No note has the ID ${id}, so nothing was deleted. It may already be gone, or the ID may be mistyped. Call list_notes to check before trying again.`,
          );
        }
        onNotesChanged();
        return {
          content: [{ type: "text" as const, text: `Deleted note ${id}.` }],
          structuredContent: { deletedId: id },
        };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in the user's company, with each person's name, email, role (admin or member) and when they joined. Only company admins may use it; for a member it returns a permission error. Use this when an admin asks who is in their company or team.",
      inputSchema: z.object({}),
      outputSchema: companyMembersOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      const { orgId, role } = identityFrom(ctx);
      // The role was looked up in the database for this very request (src/index.ts).
      if (role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can list the company's members, and you are a member. Nothing was shown. If you need the member list, ask an admin of your company.",
        );
      }
      return safely("list_company_members", async () => {
        // Only this company's members: the company ID comes from the verified token.
        const { results } = await authDb
          .prepare(
            `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
             FROM member m JOIN user u ON u.id = m.userId
             WHERE m.organizationId = ?
             ORDER BY m.createdAt
             LIMIT ?`,
          )
          .bind(orgId, MAX_MEMBERS)
          .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
        const members = results.map((row) => ({
          name: row.name,
          email: row.email,
          role: toRole(row.role) ?? "member",
          // D1 may hand back a date as a string or a number; always show ISO 8601.
          joinedAt: new Date(row.joinedAt).toISOString(),
        }));
        const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}, joined ${m.joinedAt.slice(0, 10)}`);
        return {
          content: [{ type: "text" as const, text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }],
          structuredContent: { members },
        };
      });
    },
  );
}
