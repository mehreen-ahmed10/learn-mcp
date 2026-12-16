import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Tool names, descriptions and schemas are prompts: the model reads them to decide
// which tool to call and what to send, so they say plainly what each tool does and when.

const greetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example \"Sara\"."),
});

const greetOutput = z.object({
  greeting: z.string().describe("The greeting text."),
});

const getTimeInput = z.object({
  timezone: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA time zone name such as \"Asia/Karachi\" or \"America/New_York\". Leave it out to get UTC.",
    ),
});

const getTimeOutput = z.object({
  timezone: z.string().describe("The IANA time zone the time is shown in."),
  localTime: z.string().describe("The current date and time in that zone, written for people."),
  iso: z.string().describe("The current instant as an ISO 8601 timestamp in UTC."),
});

// True if the runtime knows this IANA zone. Intl throws a RangeError for unknown names.
function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Say hello to a person by name. Use this when the user asks you to greet someone or say hello to them.",
      inputSchema: greetInput,
      outputSchema: greetOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's first MCP server.`;
      // Structured content for programs, plus a short text summary for the model and older clients.
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, in UTC or in a given IANA time zone. Use this when the user asks what time or date it is, here or in a city or country; convert a place to its IANA zone first (Lahore is \"Asia/Karachi\").",
      inputSchema: getTimeInput,
      outputSchema: getTimeOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      if (!isValidTimeZone(zone)) {
        // A clear, recoverable error: the model can read it and retry with a valid zone.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a known IANA time zone. Use a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const localTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        dateStyle: "full",
        timeStyle: "long",
      }).format(now);
      // The UTC format already ends in "UTC", so only other zones get their name added.
      const summary = zone === "UTC" ? `It is ${localTime}.` : `It is ${localTime} (${zone}).`;

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { timezone: zone, localTime, iso: now.toISOString() },
      };
    },
  );
}
