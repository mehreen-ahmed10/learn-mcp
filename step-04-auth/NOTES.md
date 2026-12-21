Live server: https://learn-mcp-step-04.mehreen-builds.workers.dev/mcp

# Step 04 notes: Adding Authorization with Better Auth and D1

Route: On my own (Semester edition / On my own / FDE Hackathon, keep one)
Hours: in class 6 · at home 2 · total 8
Defence video: there are the screenshot of the results of chatgpt and claude.

## What I built and how to run it

The step 03 notes server, now behind sign-in. When someone adds it in Claude or ChatGPT, they sign in on the server's own page and approve access. After that, every call to `/mcp` carries a token that says who they are and which company they connected for. Each user belongs to a company with a role (`admin` or `member`), and each user sees only their own notes. It deploys as its own Worker, `learn-mcp-step-04`, so step 03 stays live.

- **Cloudflare CLI.** This step moved from Wrangler to `cf`: `cloudflare.config.ts` replaces `wrangler.jsonc`, and the step builds with Cloudflare's Vite plugin (`vite.config.ts`).
- **Resources:**
  - its own KV namespace for notes, `learn-mcp-step-04-notes` (bound as `NOTES`)
  - a D1 database for sign-in data only, `learn-mcp-step-04-auth` (bound as `AUTH_DB`)
- **Better Auth** (`src/auth/auth.ts`) is the OAuth server, with four plugins:
  - `mcp()` issues tokens that are only valid for this server's `/mcp`.
  - `jwt()` signs the tokens.
  - `cimd()` lets apps identify themselves with a URL. It fetches that URL through `src/auth/safe-fetch.ts`, which allows HTTPS only, follows no redirects and accepts no local addresses.
  - `organization()` handles companies and roles. Your first sign-up creates a personal company with you as admin.
- **Sign-in and consent pages** (`src/auth/pages.ts`) are plain HTML served by the Worker.
- **The `/mcp` gate** (`src/index.ts`):
  - With no token or a bad one, the answer is a 401 whose `WWW-Authenticate` header points to `/.well-known/oauth-protected-resource`.
  - The user and company come only from the verified token (`sub`, `org_id`).
  - The role is looked up in D1's `member` table on every call, so a removed member gets a 403 on their next call.
  - Tools read the caller with `identityFrom(ctx)` (`src/auth/identity.ts`).
- **Per-user notes:** every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, built only in `src/tenant-keys.ts`. Listing uses that prefix, so another user's note ID is just "not found". The `note://` resources use the same keys and are marked `cacheScope: "private"`.
- **New tools:**
  - `who_am_i` shows the caller's user, company and role.
  - `list_company_members` is for admins only. A member gets "Forbidden (403): only company admins…".
- **Tables:** generated with `npx auth generate` into `migrations/0001_better_auth.sql`, and applied to the local and live D1.
- **Tests:** 25, all passing. They sign in for real first, then check:
  - the 401 and the discovery documents
  - the identity seen by tools
  - a demoted user and a removed member
  - one user can't read, list or delete another's note
  - a member can't call `list_company_members`

Run these from inside `step-04-auth/` (copy `.dev.vars.example` to `.dev.vars` first and fill in the secret):

```powershell
npm.cmd install
npm.cmd run typecheck
npm.cmd test
npm.cmd run dev
npm.cmd run deploy
```

The first deploy of a new Worker needs its secret uploaded with it: `npx.cmd cf deploy --secrets-file <file>`, using a git-ignored file that is deleted afterwards. Later deploys are just `npm.cmd run deploy`.

## My decisions

- **Email and password sign-in**, not "Sign in with GitHub": nothing extra to set up.
- **Dynamic Client Registration kept as a fallback**, as the step asks. Both Claude and ChatGPT used Client ID Metadata Documents instead (see below).
- **Single sign-on (SSO) skipped for now.** It's optional in this step; I'd add Better Auth's SSO plugin when a client company asks to sign in with its own identity provider.
- **Check Seret Key** I ran the secret command myself, so the secret never appeared in the chat.
- **Check in other AI.** I signed in to ChatGPT with a second email on purpose, to prove users can't see each other's notes.

## Testing in the clients

The live D1's `oauthClient` table shows how each app registered: both used **Client ID Metadata Documents** (`clientDiscoveryId: cimd`), and no app used Dynamic Client Registration.

| App | Its client ID |
| --- | --- |
| Claude | `https://claude.ai/oauth/mcp-oauth-client-metadata` |
| ChatGPT | `https://chatgpt.com/oauth/client.json` |

### claude.ai

- Connected as a custom connector, signed in on my sign-in page with a new account, and clicked **Allow** on the consent page.
- `who_am_i` showed my user, my personal company and the role **admin**.
- I saved a note about Ali at Karachi Foods, and `list_notes` listed it.

### ChatGPT

- Connected the same `/mcp` URL with OAuth, and signed in with a **second account** (a different email).
- `list_notes` returned **0 notes**: the Karachi Foods note belongs to my Claude account, so the second user can't see it. Each user's notes are kept apart.

## Screenshots

- **claude.png:** Shows the successful MCP connection through Claude, user authentication, and the Karachi Foods note being created and listed.

- **chatgpt.png:** Shows the second user connected through ChatGPT. The `list_notes` tool returned 0 notes, confirming that users cannot access each other's private notes.

## Practice

Practice:
1b, 2c, 3d, 4a, 5b, 6c, 7a, 8d, 9c, 10a, 11b, 12d, 13c, 14b, 15a

## Reflection

- What I learned: How to implement authentication, OAuth, JWT tokens, organization-based roles and per-user data isolation
- What was hard, and how I got past it: Configuring OAuth and ensuring that different users could not access each other's notes.
- What I will learn next on my own: How to build an admin dashboard, inspect server activity and manage users and permissions.
