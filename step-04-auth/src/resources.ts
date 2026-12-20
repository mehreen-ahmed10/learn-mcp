import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { identityFrom } from "./auth/identity";
import { NOTE_ID_PATTERN, type Note, type NoteSummary, getNote, listNotes } from "./notes-store";

// Resources are read-only data with an address. Unlike a tool, the model doesn't call a
// resource: the app or the user picks one and attaches it to the chat. Each note gets the
// address note://<id>, so the same notes the tools work with can also be attached directly.

// resources/list has no cursor here, so we show the newest notes only. list_notes (the tool)
// still pages through all of them, and any note can be read by its URI even if it isn't listed.
const LISTED_NOTES = 50;

export function noteUri(id: string): string {
  return `note://${id}`;
}

// A short line under the note's title in the client's resource picker.
function describe(note: NoteSummary): string {
  const account = note.account ? ` · ${note.account}` : "";
  return `${note.kind} note${account} · ${note.createdAt.slice(0, 10)}`;
}

// The note as Markdown, the same facts get_note returns, so attaching it or calling the tool
// gives the model the same picture.
function asMarkdown(note: Note): string {
  const account = note.account ? `- Account: ${note.account}\n` : "";
  return `# ${note.title}\n\n- Kind: ${note.kind}\n${account}- Created: ${note.createdAt}\n- ID: ${note.id}\n\n${note.body}\n`;
}

export function registerResources(server: McpServer, notes: KVNamespace): void {
  server.registerResource(
    "note",
    // One template covers every note, instead of registering each note one by one.
    new ResourceTemplate("note://{id}", {
      // resources/list: the newest notes, from the KV metadata, so one KV call lists them all.
      // Only the caller's own notes, from the verified token.
      list: async (ctx) => {
        const page = await listNotes(notes, identityFrom(ctx), { limit: LISTED_NOTES });
        return {
          resources: page.notes.map((note) => ({
            uri: noteUri(note.id),
            name: note.id,
            title: note.title,
            description: describe(note),
            mimeType: "text/markdown",
          })),
          // The list depends on who is asking, so no shared cache may hand it to anyone else.
          cacheScope: "private",
        };
      },
    }),
    {
      title: "Note",
      description: "One saved note (a call, meeting, email, follow-up or general note) as Markdown, by its ID.",
      mimeType: "text/markdown",
    },
    // resources/read: one note's full text.
    async (uri, { id }, ctx) => {
      // A template variable can be a list in RFC 6570, so accept only one plain ID, and check
      // its shape before touching KV so a made-up URI never turns into an odd KV key.
      const noteId = typeof id === "string" ? id : undefined;
      const note = noteId && NOTE_ID_PATTERN.test(noteId) ? await getNote(notes, identityFrom(ctx), noteId) : null;
      if (!note) {
        // The standard "not found" error: the SDK sends it as -32602 with the URI in error.data,
        // as the 2026-07-28 spec asks, so the client can tell the user the note is missing.
        throw new ResourceNotFoundError(
          uri.href,
          `No note at ${uri.href}. It may have been deleted. List the resources, or call list_notes, to see the notes that exist.`,
        );
      }
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: asMarkdown(note) }],
        // A private note: only the requesting client may cache it.
        cacheScope: "private",
      };
    },
  );
}
