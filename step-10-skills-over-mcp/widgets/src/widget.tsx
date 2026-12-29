import "./widget.css";
import { type App, useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";

// The part every widget shares: connect to the app that shows us (Claude, ChatGPT or another
// one), follow its colours, wait for the tool's result, and say so when something goes wrong.
//
// It uses only the standard MCP Apps API, never something that one app alone has, so the same
// file works in all of them.

type ToolResult = Parameters<NonNullable<App["ontoolresult"]>>[0];

export interface WidgetContext {
  /** The connection to the app that shows us. */
  app: App;
  /** What the model sent to the tool, such as the filters it chose. */
  input: Record<string, unknown>;
}

interface WidgetProps<Data> {
  name: string;
  /** Draws the widget, once the tool's data has arrived. */
  children: (data: Data, context: WidgetContext) => ReactNode;
}

function Widget<Data>({ name, children }: WidgetProps<Data>) {
  const [result, setResult] = useState<ToolResult | null>(null);
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [cancelled, setCancelled] = useState(false);
  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Listen before connecting: the result may arrive the moment we are connected.
    onAppCreated: (created) => {
      created.ontoolinput = (sent) => setInput(sent.arguments ?? {});
      created.ontoolresult = setResult;
      created.ontoolcancelled = () => setCancelled(true);
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <Problem>This screen couldn't connect to the chat. The answer is in the text of the chat.</Problem>;
  if (cancelled) return <p className="note">This was stopped before it finished.</p>;
  if (!app || !result) return <p className="note" role="status">Loading…</p>;
  if (result.isError || !result.structuredContent) return <Problem>{textOf(result) || "Something went wrong. Ask again in the chat."}</Problem>;
  // The server checked this against the tool's output schema before it sent it (Zod, in src/).
  return children(result.structuredContent as Data, { app, input });
}

/** The text part of a tool's result: what the model reads, and where an error says what went wrong. */
export function textOf(result: Pick<ToolResult, "content">): string {
  return (result.content ?? []).map((part) => (part.type === "text" ? part.text : "")).join("\n").trim();
}

/**
 * Tells the model what the user did in the widget, without a message in the chat. It is a help, not
 * a must: an app that can't do it still has the widget.
 */
export async function tellModel(app: App, text: string): Promise<void> {
  if (!app.getHostCapabilities()?.updateModelContext) return;
  await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
}

export function Problem({ children }: { children: ReactNode }) {
  return <p className="error" role="alert">{children}</p>;
}

export function showWidget<Data>(name: string, draw: WidgetProps<Data>["children"]): void {
  createRoot(document.getElementById("root")!).render(<Widget<Data> name={name}>{draw}</Widget>);
}
