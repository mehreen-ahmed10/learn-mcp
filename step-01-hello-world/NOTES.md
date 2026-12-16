Live MCP URL: https://learn-mcp-step-01.mehreen-builds.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two tools: `greet` (says hello to a name) and `get_time` (the current time in UTC or an IANA time zone). It serves MCP over Streamable HTTP at `/mcp`, with no auth yet.

## How it is built

- `src/index.ts` creates Cloudflare's stateless `createMcpHandler` once, at module level. Its factory builds a fresh `McpServer` (MCP SDK v2, `@modelcontextprotocol/server`) on every request, so requests never share state.
- `src/tools.ts` registers the two tools, each with a Zod 4 input and output schema, `readOnlyHint: true`, and a text summary plus `structuredContent`.
- `test/stateless.test.ts` sends 20 concurrent `greet` calls inside the Workers runtime and checks that each reply has its own name.

## Run it locally

Run these from inside `step-01-hello-world/`:

```powershell
npm install
npm run dev
```

The server listens at `http://localhost:8787/mcp`. To inspect it, run this in a second terminal:

```powershell
npx @modelcontextprotocol/inspector@latest
```

In the Inspector, choose **Streamable HTTP**, enter `http://localhost:8787/mcp`, click **Connect**, then open **Tools** and click **List Tools**.

## Test it

```powershell
npm run typecheck
npm test
```

`typecheck` regenerates `worker-configuration.d.ts` with `wrangler types` and then runs `tsc` (type-checking only, no build). `test` runs Vitest inside the Workers runtime through `@cloudflare/vitest-plugin`.

## Deploy it

```powershell
npx wrangler login
npm run deploy
```

Run `wrangler login` once per computer. `npm run deploy` runs `wrangler deploy` and publishes the Worker `learn-mcp-step-01` to `https://learn-mcp-step-01.mehreen-builds.workers.dev`. Clients connect to that address plus `/mcp`.

## Connect it

- **Claude:** go to Customize → Connectors, click **+ Add**, then **Add custom connector**. Paste the live URL and choose **No sign-in**. In a chat, turn it on under **+ → Connectors**.
- **ChatGPT:** go to chatgpt.com/plugins, click **+**, then **Add custom MCP server**. Paste the live URL, choose **No authentication**, click **Create as a plugin**, then **Install**. In a chat, type `@` and pick the plugin.
- Test prompt: "Use the greet tool to say hello to Mehreen."

## Practice questions

Practice: 
1b, 2d, 3a, 4c, 5a, 6c, 7b, 8d, 9b, 10c

## Reflection

- What I learned: I learned how to build a remote MCP server using TypeScript and Cloudflare Workers, and how AI connects to it and uses its tools.
- What was hard and how I got past it: Setting up the server and testing the MCP tools was challenging, but I overcame it by following Claude's guidance and checking the results in MCP Inspector.
- What I will learn next on my own: I will learn Step 02, Tool Design, and how to create more useful MCP tools.
