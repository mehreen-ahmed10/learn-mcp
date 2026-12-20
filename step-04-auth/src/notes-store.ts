import { z } from "zod";

// Every note lives in Workers KV under the key "note:<id>". KV is shared by every copy of
// the Worker, so a note created through one copy can be read through any other.

export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "general"] as const;

// An ID looks like note_8234012345678_1a2b3c4d. The number counts down as time passes, so
// KV, which lists keys in alphabetical order, lists the newest notes first.
export const NOTE_ID_PATTERN = /^note_\d{13}_[0-9a-f]{8}$/;

export const noteSchema = z.object({
  id: z.string().describe("The note's ID, for example note_8234012345678_1a2b3c4d."),
  title: z.string().describe("A short title for the note."),
  body: z.string().describe("The full text of the note."),
  kind: z.enum(NOTE_KINDS).describe("What kind of note it is."),
  account: z.string().optional().describe("The customer account the note is about, if any."),
  createdAt: z.string().describe("When the note was created, as an ISO 8601 timestamp in UTC."),
});
export type Note = z.infer<typeof noteSchema>;

// The small summary kept in each key's KV metadata, so listing notes needs one KV call,
// not one read per note. KV metadata is capped at 1,024 bytes, which these fields fit.
export const noteSummarySchema = noteSchema.pick({ id: true, title: true, kind: true, account: true, createdAt: true });
export type NoteSummary = z.infer<typeof noteSummarySchema>;

// Larger than any real Date.now() for centuries, so the countdown stays 13 digits long.
const COUNTDOWN_FROM = 9_999_999_999_999;

function newNoteId(now: number): string {
  const countdown = String(COUNTDOWN_FROM - now).padStart(13, "0");
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `note_${countdown}_${random}`;
}

function keyFor(id: string): string {
  return `note:${id}`;
}

export async function createNote(
  kv: KVNamespace,
  input: { title: string; body: string; kind: Note["kind"]; account?: string | undefined },
): Promise<Note> {
  const now = Date.now();
  const note: Note = {
    id: newNoteId(now),
    title: input.title,
    body: input.body,
    kind: input.kind,
    ...(input.account ? { account: input.account } : {}),
    createdAt: new Date(now).toISOString(),
  };
  const summary: NoteSummary = {
    id: note.id,
    title: note.title,
    kind: note.kind,
    ...(note.account ? { account: note.account } : {}),
    createdAt: note.createdAt,
  };
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const stored = await kv.get(keyFor(id), "json");
  // Parse what comes back rather than trusting it, so a damaged value can't break the tool.
  const parsed = noteSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

export async function listNotes(
  kv: KVNamespace,
  options: { limit: number; cursor?: string | undefined },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteSummary>({
    prefix: "note:",
    limit: options.limit,
    ...(options.cursor ? { cursor: options.cursor } : {}),
  });
  const notes = page.keys
    .map((key) => key.metadata)
    .filter((summary): summary is NoteSummary => summary !== undefined && summary !== null);
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(id));
  if (existing === null) return false;
  await kv.delete(keyFor(id));
  return true;
}
