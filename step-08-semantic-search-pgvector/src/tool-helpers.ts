import { z } from "zod";
import { failureKind } from "./db";
import { logFields, type TenantContext } from "./tenant";

// Small pieces shared by the tools.

export const isoDate = z.iso.date("Use a date like 2026-03-31 (year-month-day).");

type ToolError = { isError: true; content: { type: "text"; text: string }[] };
export const toolError = (text: string): ToolError => ({ isError: true, content: [{ type: "text", text }] });

/**
 * The check every admin tool makes first: null for an admin, or the refusal to return. The role
 * was read from the database for this very request (src/tenant.ts).
 */
export const adminsOnly = (tenant: TenantContext, action: string, soFar: string): ToolError | null =>
  tenant.role === "admin" ? null : toolError(`Forbidden (403): only company admins can ${action}, and you are a member. ${soFar} Ask an admin of your company.`);

/** One log line that says why a call failed: which company, user and request, which tool, what kind of failure. Never a row, a query or a name. */
export function logFailure(tool: string, tenant: TenantContext, error: unknown): void {
  console.error(JSON.stringify({ event: "tool_failed", ...logFields(tenant), tool, failure: failureKind(error) }));
}

/** Turns a database failure into a clear message the model can act on, which says nothing about the database's insides. */
export async function safelyQuery<T>(tool: string, tenant: TenantContext, work: () => Promise<T>): Promise<T | ToolError> {
  try {
    return await work();
  } catch (error) {
    logFailure(tool, tenant, error);
    return toolError(`${tool} couldn't get an answer from the sales database in time. Nothing was changed. It may be waking up: try again in a few seconds. If it keeps failing, tell the user the sales database is having trouble.`);
  }
}

export const wrongWayRound = (from: string, to: string) => toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);

// Runs a tool's work and turns an unexpected failure (D1 down, rate limited)
// into a recoverable error instead of an exception. The details go to the Worker's logs,
// not to the model: internal error text is no help to it and can leak how the server works.
export async function safely<T>(tool: string, tenant: TenantContext, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await work();
  } catch (error) {
    logFailure(tool, tenant, error);
    return toolError(
      `${tool} couldn't reach the sign-in database just now, so the work may not have finished. Try again in a moment; if it keeps failing, tell the user the sign-in service is having trouble.`,
    );
  }
}
