import { z } from "zod";

// Small pieces shared by the sales tools and the order tools.

export const isoDate = z.iso.date("Use a date like 2026-03-31 (year-month-day).");

type ToolError = { isError: true; content: { type: "text"; text: string }[] };
export const toolError = (text: string): ToolError => ({ isError: true, content: [{ type: "text", text }] });

// A database failure becomes a clear, recoverable message for the model. The details go to
// the Worker's logs only: Postgres error text can reveal table and column internals.
export async function safelyQuery<T>(tool: string, work: () => Promise<T>): Promise<T | ToolError> {
  try {
    return await work();
  } catch (error) {
    console.error(JSON.stringify({ event: "tool_failed", tool, message: error instanceof Error ? error.message : String(error) }));
    return toolError(`${tool} couldn't reach the sales database just now. Nothing was changed. Try again in a moment; if it keeps failing, tell the user the sales database is having trouble.`);
  }
}

export const wrongWayRound = (from: string, to: string) => toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);
