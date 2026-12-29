import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { SAMPLES, type Sample } from "./samples";

// A pretend chat app, to look at the widgets without Claude, ChatGPT, a sign-in or a database:
//
//   npm run preview:widgets
//
// After you change a widget, stop it (Ctrl+C) and run it again.
//
// It shows the built files (widgets/dist/) in the same kind of locked box, and plays the app's
// side of the conversation with the kit's own AppBridge. It is only for your computer: nothing in
// this folder is deployed.

const pages = import.meta.glob<string>("../dist/*.html", { query: "?raw", import: "default", eager: true });
const form = document.querySelector<HTMLFormElement>("#choices")!;
const stage = document.querySelector("#stage")!;
const log = document.querySelector("#log")!;
const choice = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
const fill = (name: string, options: string[]) => choice(name).replaceChildren(...options.map((option) => new Option(option)));

// The choices are kept in the address, so a view can be reloaded or shared.
const saved = new URLSearchParams(location.search);
fill("widget", Object.keys(SAMPLES));
if (saved.has("widget")) choice("widget").value = saved.get("widget")!;
fill("state", Object.keys(SAMPLES[choice("widget").value]!));
for (const name of ["state", "theme", "width"]) if (saved.has(name)) choice(name).value = saved.get(name)!;

form.addEventListener("change", () => {
  const next = new URLSearchParams([...new FormData(form)] as [string, string][]);
  if (next.get("widget") !== saved.get("widget")) next.delete("state");
  location.search = next.toString();
});

const note = (text: string) => log.append(`${text}\n`);

async function show(widget: string, sample: Sample): Promise<void> {
  const theme = choice("theme").value as "light" | "dark";
  document.body.classList.toggle("dark", theme === "dark");
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts"); // no cookies, no storage, no way out
  frame.style.width = `${choice("width").value}px`;
  frame.style.colorScheme = theme;
  stage.append(frame);

  const bridge = new AppBridge(null, { name: "Preview", version: "1.0.0" }, { serverTools: {}, updateModelContext: { text: {} } }, { hostContext: { theme } });
  bridge.onsizechange = ({ height }) => {
    if (height) frame.style.height = `${height}px`;
  };
  bridge.oncalltool = async (call) => {
    note(`The widget called ${call.name} with ${JSON.stringify(call.arguments)}`);
    await new Promise((resolve) => setTimeout(resolve, 600)); // slow enough to see the loading state
    return sample.onCall?.(call.arguments ?? {}) ?? { isError: true, content: [{ type: "text", text: "This sample has no answer for that." }] };
  };
  bridge.onupdatemodelcontext = async ({ content }) => {
    note(`The widget told the model: ${JSON.stringify(content)}`);
    return {};
  };
  bridge.oninitialized = async () => {
    await bridge.sendToolInput({ arguments: sample.input });
    if (sample.result) await bridge.sendToolResult(sample.result);
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  frame.srcdoc = pages[`../dist/${widget}.html`]!;
}

await show(choice("widget").value, SAMPLES[choice("widget").value]![choice("state").value]!);
