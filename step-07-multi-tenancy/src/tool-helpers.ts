import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { identityFrom } from "./auth/identity";
import { failureKind } from "./db";

// Small pieces shared by the sales tools and the order tools.

export const isoDate = z.iso.date("Use a date like 2026-03-31 (year-month-day).");

type ToolError = { isError: true; content: { type: "text"; text: string }[] };
export const toolError = (text: string): ToolError => ({ isError: true, content: [{ type: "text", text }] });

/** One log line for a failed call: which company, which tool, what kind of failure. Never a row, a query or a name. */
export function logFailure(tool: string, ctx: Pick<ServerContext, "http">, error: unknown): void {
  console.error(JSON.stringify({ event: "tool_failed", org: `org:${identityFrom(ctx).orgId}`, tool, failure: failureKind(error) }));
}

/** Turns a database failure into a clear message the model can act on, which says nothing about the database's insides. */
export async function safelyQuery<T>(tool: string, ctx: Pick<ServerContext, "http">, work: () => Promise<T>): Promise<T | ToolError> {
  try {
    return await work();
  } catch (error) {
    logFailure(tool, ctx, error);
    return toolError(`${tool} couldn't get an answer from the sales database in time. Nothing was changed. It may be waking up: try again in a few seconds. If it keeps failing, tell the user the sales database is having trouble.`);
  }
}

export const wrongWayRound = (from: string, to: string) => toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);
