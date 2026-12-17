import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NOTE_KINDS } from "./notes-store";

// A prompt is a ready-made request the user picks (often from a slash menu). It only builds
// a message: it reads no notes and changes nothing. The model then does the work with the
// notes tools and resources, exactly as if the user had typed the request themselves.

// Prompt arguments are always text in MCP, so the tag is an optional string with a length limit.
const summarizeNotesArgs = z.object({
  tag: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Only summarise notes with this kind (call, meeting, email, follow_up or general) or this customer account, for example follow_up or Karachi Foods. Leave it empty for all notes.",
    ),
});

// Notes have no tag field, so a tag that names a kind (call, follow_up...) picks that kind,
// and any other tag is read as a customer account. The message then names only the one that fits.
function which(tag: string | undefined): string {
  if (!tag) return "all of my notes";
  const kind = NOTE_KINDS.find((k) => k === tag.toLowerCase());
  if (kind) return `only my ${kind} notes (the notes whose kind is "${kind}")`;
  return `only my notes for the account "${tag}" (match the account name, ignoring upper and lower case)`;
}

function instructions(tag: string | undefined): string {
  return [
    `Summarise ${which(tag)}.`,
    "",
    "How to do it:",
    "1. Call list_notes to see my notes, newest first. If it returns a nextCursor, call it again with that cursor until you have them all.",
    "2. Read the full text of each note you need with get_note, or use any note:// resources I have attached.",
    "3. Write the summary grouped by customer account (put notes with no account under \"Other\"). For each account give two or three short bullet points.",
    "4. End with a \"Follow-ups\" list of every promised action or follow_up note, with its account and date.",
    "",
    "Use only what the notes say. If no notes match, say so and suggest calling the prompt without a tag.",
  ].join("\n");
}

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarise my notes",
      description:
        "Summarise saved notes by customer account, with a list of follow-ups at the end. Optionally only notes of one kind or one account.",
      argsSchema: summarizeNotesArgs,
    },
    ({ tag }) => ({
      description: tag ? `Summarise notes for ${tag}` : "Summarise all notes",
      messages: [{ role: "user", content: { type: "text", text: instructions(tag) } }],
    }),
  );
}
