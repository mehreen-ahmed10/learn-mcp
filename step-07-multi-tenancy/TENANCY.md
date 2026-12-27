# Tenancy decision record

How this server keeps Stockroom's customers apart. A **tenant** is one customer company: its people, settings and data.

- **Status:** decided on 2026-12-24, built and tested by 2026-12-27. The plan below says what changed in which prompt.
- **Decision:** shared tables with row-level security for most companies, and a dedicated Neon database for companies on the **enterprise** tier. One deployment serves both.

## The problem

Stockroom is signing many small distributors on a shared plan, and one large retailer that insists on its own database and its own sign-in. One deployment must serve them all, and no company may ever see another's data.

## The three models compared

| | 1. Shared tables + row-level security | 2. A schema per company | 3. A database (Neon project) per company |
| --- | --- | --- | --- |
| **What it is** | One set of tables. Every row carries `org_id` | One database, with a separate named set of tables for each company | A separate database for each company, in its own Neon project |
| **Isolation** | Postgres checks every row. A query that forgets its filter still sees only its own company's rows. It depends on every table having the policy, and on a role that can't skip it | Depends on each connection pointing at the right schema. Nothing checks the rows, so a wrong setting reads another company's tables | Strongest: other companies' rows aren't in the database at all. It depends on the router opening the right database |
| **Cost** | Lowest: a new company is a few more rows | Shares one compute, but every company adds a full set of tables | Highest: storage and compute per company. An idle Neon project scales to zero, so it costs little while unused |
| **Migrations** | Run once | Run once per company, in the same database | Run once per database. One that is missed drifts behind |
| **Noisy neighbours** | One company's heavy queries can slow the others. Needs time limits and per-company limits | The same problem: the compute is shared | None between databases: each project has its own compute |
| **Backups and restore** | Restoring the database takes every company back in time. To restore one company, restore to a separate branch and copy its rows | One schema can be dumped and loaded alone, but Neon's instant restore still covers the whole database | One company can be restored without touching the others |
| **Compliance** | One region and one set of rules for everyone. Hard to promise "your data sits alone" | Little better than shared: same database, same region | Can sit in the region a contract names, and be exported or deleted as a whole |
| **What limits it** | Very large shared tables need tuning | Thousands of schemas strain the database's own catalog | The number of databases, connections and Hyperdrive configs to manage |

## The decision

| Tier | Who | Where its rows live |
| --- | --- | --- |
| `shared` (the default) | Small and medium distributors | The shared Neon database, kept apart by `org_id` and row-level security |
| `enterprise` | A customer with a written reason, such as the large retailer | Its own Neon project, reached through its own Hyperdrive config |

**Why shared for most.** Stockroom expects many small customers of a similar size. Shared tables cost the least, need one migration run, and the database itself catches a forgotten filter. Step 6 already built and tested that guard.

**Why a dedicated database for enterprise.** The retailer's contract asks for it, and it brings its own compute and its own restore. Use a separate Neon *project*, not a branch: a branch shares its project's limits, and Neon advises against a branch per customer.

**Why not a schema per company.** It has the extra migrations of model 3 without its isolation, separate compute or separate restore. Neon doesn't generally recommend it for this kind of product either.

**Where we differ from Neon's guide.** Neon recommends a project per customer for everyone, and calls shared tables a common choice and a good starting point. We start shared because the customers are small, and one database is far less to run. Look at this again if most customers start asking for their own database, or if the shared tables get too large to tune.

**When a company moves to enterprise.** Only for a reason we can write down: a contract that requires its own database or region, a size that slows the others, or its own backup schedule.

### Rules that hold on both tiers

1. The company comes only from the verified token. No tool, resource or prompt takes a company or user ID as input.
2. Same code and same numbered migrations everywhere. Row-level security stays on in a dedicated database too, so both guards still work if the router ever makes a mistake.
3. Only the tenant router knows the tier. Tools ask for a transaction and never learn which database it reached.
4. **Fail closed.** A company with no tenant record, or an enterprise company whose database can't be found, gets a clear error. The router never falls back to the shared database, because that would write a retailer's rows into the wrong place.

### Two choices for prompt 4

- **The `tenants` table goes in D1**, beside the companies and members. It holds only `org_id`, tier and binding name: no business data. The server already reads D1 on every request to check membership, so the same query can return the tier. An enterprise company also keeps working if the shared Neon database is down. Only the platform operator (a script) can change a tier. No tool can.
- **Each new company gets its `tenants` row when it is created**, with the tier `shared`.

## Where the server touches company data

This is the server as copied from step 6, before any change in this step. "What changes in which prompt" below says what is done. "Company from the token" means the `org_id` claim of the verified access token.

### Tools

| Tool | Data it reaches | How it gets the company today | Plan |
| --- | --- | --- | --- |
| `who_am_i` | The caller's own IDs and role | `identityFrom(ctx)` | Read the tenant context instead |
| `list_company_members` | Names and emails in **D1** | `identityFrom(ctx)`, then `WHERE organizationId = ?` | Same filter, from the tenant context. D1 has **no row-level security**, so this filter is the only guard and needs its own cross-tenant test |
| `describe_schema` | Row counts in Neon | `forTenant` | `forTenant`, which goes through the router |
| `answer_business_question` | Sales in Neon | `forTenant` | Same |
| `compare_designs` | Sales in Neon, plus `staging.flat_sales` | `forTenant` | Same. The spreadsheet is made-up demo data that belongs to no company |
| `list_orders` | Orders in Neon | `forTenant`. The page cursor holds a date, an order ID and the filters, but no company | Same, and put the company and user in the cursor and refuse a mismatch. An edited cursor can't reach another company's rows today, so this is an extra guard |
| `get_sales_summary` | Sales in Neon | `forTenant` | Same |
| `create_order` | Writes orders in Neon | `forTenant`. The order-number lock includes the company | Same. Currency and time zone are fixed in the code today; currency becomes a company setting in prompt 5 |

### Everything else

| Place | Today | Plan |
| --- | --- | --- |
| **Resources** | None | Any new one takes the tenant context, like a tool |
| **Prompts** | None | Same |
| **Workers KV** | Not used in this step yet | Prompt 5 caches settings. Every key is built by `tenantKey(ctx, ...)`, such as `org:<orgId>:settings` |
| **D1: membership and role** | Read on every request in `src/index.ts` | Moves into the tenant module, and returns the tier in the same query |
| **D1: companies, sessions, consents, tokens** | Better Auth reads and writes them | Invitations and removals go through admin-only tools that check the role themselves. Removing a member also deletes their refresh tokens for that company |
| **Sign-in: which company?** | The user's first company is always chosen. There is no picker | Add a company picker that lists only the user's own companies, and check the choice again on the server |
| **Neon connection** | `src/db.ts` always opens the one `HYPERDRIVE` binding | The router picks the binding from the tenant context |
| **Hyperdrive query cache** | Off | Off in every config. The cache can't see which company a transaction was set to |
| **Logs: sales tools** | One line for each failed call, with the company, tool and kind of failure | Add the user, request ID and which database answered. Never rows, SQL or names |
| **Logs: account tools and connection errors** | **Gap:** these lines don't name the company (`safely` in `src/tools.ts`, and `src/db.ts`) | Pass the tenant context to them |
| **Logs: successful calls** | **Gap:** nothing is written | One line per tool call, so prompt 8 can show which database each company reached |
| **Error messages** | Say "not found in your company" | Keep them the same whether the row belongs to another company or to nobody. Test it |
| **Scripts** | The migration script updates one database. The seed script takes a company ID typed by the operator | One command migrates every tenant database. These run on the operator's computer and no tool can reach them |
| **Memory between requests** | Nothing about a company is kept | Keep it that way |

## How each request gets its tenant context

```text
request with a token
  -> check the token (signature, audience, expiry)
  -> tenant module: company and user from the token,
     role and tier from D1, looked up on every request
     no membership -> 403        no tenants row -> clear error
  -> tenant context { orgId, userId, role, tier }, fixed for this request
  -> tool, resource or prompt
       -> forTenant(ctx, work)
            -> router: shared or dedicated Hyperdrive binding
            -> BEGIN, set app.tenant_id for this transaction, run, COMMIT
```

A token speaks for one company for its whole life. To work in another company, the user reconnects and picks it.

Later steps carry the same context outside the request: `tenantObjectName(ctx)` names Durable Objects, and a `TenantEnvelope` (`orgId`, `userId`, `requestId`) travels with every queue message, Workflow run, task and event.

## What changes in which prompt

| Prompt | Change | Status |
| --- | --- | --- |
| 3 | The tenant module, the context in every handler, the key and name helpers, the envelope, company in the cursor, and the log gaps | Done 2026-12-24 |
| 4 | The `tenants` table, the router, the dedicated database, and migrations across every database | Done 2026-12-24 |
| 5 | Company settings with the KV cache, members, invitations and the company picker | Done 2026-12-24 |
| 6 (optional) | Single sign-on for one company | Skipped (optional) |
| 7 | The cross-tenant tests, with the results recorded below | Done 2026-12-25 |
| 8 | Deploy, and confirm which database each company reached | Done 2026-12-27 |

### Decided while building prompt 3

- **One door for tools.** Every tool is added with `addTool` (`src/add-tool.ts`), which hands it the tenant context and writes its log line, so a new tool can't forget either.
- **Unknown input is refused, not ignored.** A model that sends `org_id` gets an error, so it can't believe it picked a company.
- **The context also carries a request ID**, which the log lines and the envelope need.
- **The envelope has no role.** Work that runs later calls `resolveTenant` again and gets today's role, or nothing if the person was removed.
- **The tier was `shared` for everyone** until prompt 4 added the `tenants` table.

### Decided while building prompt 4

- **The database checks the pairing.** `tenants` refuses an enterprise company pointed at the shared database, a shared company pointed at a dedicated one, and two companies on one dedicated database.
- **No usable database means no answer.** The router (`src/tenant-router.ts`) returns nothing and the request is refused with a clear message. It never falls back to the shared database.
- **One list of databases** (`scripts/tenant-databases.ts`). `npm run db:migrate` updates the dev copy of every database and `npm run db:migrate:all` the live copy. A test fails if a Hyperdrive binding is missing from the list.
- **Moving a company moves no rows.** `npm run tenant:move` only changes where the server looks, so it refuses if the company already has rows in another database.
- **Log lines name the binding**, so prompt 8 can confirm which database each company reached.
- **In the tests**, the retailer's database is a second database on the run's temporary Neon branch, not a second project.

### Decided while building prompt 5

- **Settings have no default.** Until an admin saves the currency, the financial year's first month and the large-sale amount, the tools say "not set" rather than guess.
- **Neon holds the settings and KV holds a copy**, under `org:<orgId>:settings`. An update clears the copy. If KV is down, the server reads Neon.
- **People are named by email in the tools**, never by a user ID. An email with no account and one that belongs to another company get the same answer.
- **Removing someone also cancels** the invitations sent to them and by them, and deletes their apps' approvals and refresh tokens for that company. The company's only admin can't be removed.
- **The company is picked on every connection** by anyone in two or more, and the approval page names it. No tool can switch it.

## Known limits

- **The server sends no email, so it can't verify an address.** An invitation is accepted only by a signed-in person whose *verified* email is the invited one. With email and password sign-in, nobody becomes verified by themselves, so two things are done by hand: the admin sends the invitation link, and the operator runs `npm run user:verify` after checking with the person that the account is theirs. A real product would send a verification email, or use the company's single sign-on (prompt 6).
- **Cached settings can be out of date for a few minutes.** Clearing KV takes up to about a minute to reach every location, and a read that overlaps an update can store the old copy again. Each copy expires after 5 minutes. Roles and membership are never cached.
- **Two admins who remove each other at the same moment** could leave a company with no admin, because the check and the removal are two steps. The operator would have to fix it.
- **Row-level security trusts the company we set.** It can't notice code that sets the wrong one. So the company is set in one place only (`src/tenant.ts`), and only from the verified token.
- **Restore on the free plan** goes back at most 6 hours, for the shared and the dedicated database alike.
- **Compliance certificates.** Neon lists SOC 2, ISO, GDPR and HIPAA under its Scale plan, not Free or Launch. A separate database alone doesn't make a customer compliant.
- **Hyperdrive allows 10 configs on Cloudflare's free plan.** From this step on, each step needs two (shared and dedicated). With step 6's one, steps 7 to 10 bring the total to 9, so step 11 would go over unless an older, graded step's config is deleted first.
- **The migrations load demo sales** under the company `demo-company`, so the dedicated database gets them too. Row-level security hides them from the retailer, but a real product would keep demo data out of a customer's database.

## Test results

Run on 2026-12-25 on this PC, against a temporary Neon branch: **every attack failed.** The cross-tenant suite passed 25 of 25 tests, and the whole test run 208 of 208. The deployed server was tested by hand on 2026-12-27: see the end of this section.

The suite is in `test/tenancy/` and runs with `npm test`. It has two companies, one on the shared tier and one on its own database. Each attacks the other, so every row below was tried both ways. A copy of each company's rows was also put in the *other* company's database, as if someone had made a mistake, so the guards behind the router were tested too.

| What the attacker tried | What happened |
| --- | --- |
| Every tool, aimed at the other company by name, email, ID and order number | Nothing of theirs shown, nothing of theirs changed |
| Guessed order numbers | The same answer as for an order that never existed |
| Naming their people when inviting or removing | The same words as for an address nobody has |
| Forged page bookmarks for `list_orders` | Theirs refused; an edited one of my own shows only my own orders |
| Resources and prompts, with guessed `note://` and other addresses | This server offers none, and none opened |
| Cache keys made to look like the other company's | Every key starts with the attacker's own company |
| Queries on every table with no `WHERE` clause | Row-level security returned only the attacker's rows |
| Every reading tool, and the settings update, with the company filter cut out of its queries | Row-level security still blocked it |
| Switching to the other company, and a token edited to name it | 403, and 401 |
| Better Auth's own web addresses for companies and members | All refused |
| A removed member: every tool, a refresh, a new connection | 403, refused, and only their own company is offered |

**Does the suite notice a leak?** With both guards switched off, the same attacks do find the other company's customers, products and orders. Four bugs were also planted, one at a time: a member list without its company filter, a cache key without the company, a member lookup without the company, and row-level security off on one table. The suite missed the member lookup at first, because a second check stopped the removal, though the wording would have revealed that the person exists. An attack was added for that, and all four are now caught.

**What it doesn't prove.** It covers the attacks we thought of. A new tool, resource or prompt fails the suite until someone adds an attack for it. Later kinds of work, such as queues and events, need their own.

### On the deployed server (2026-12-27)

Two test users, in different companies: Amna in Claude (shared tier) and Bilal in ChatGPT (enterprise tier, moved to its own database while it was empty).

| What was tried | What happened |
| --- | --- |
| Bilal created an order | Saved as `SO-10153` in the retailer's database only. The shared database has no such order. |
| Amna asked for `SO-10153` | Not found. Amna's newest order is `SO-10152`. |
| Bilal asked for the orders of Amna's company, before joining it | Not shown. ChatGPT checked the list of Bilal's companies, and Amna's wasn't on it. |
| Each admin changed their own company's settings | Saved, each in that company's own database |
| Bilal joined Amna's company as a member, picked it when reconnecting, and tried to change its currency | ChatGPT read the member role and declined without calling the settings tool, so this didn't test the server's own refusal (403). The automated tests do. The currency is still PKR. |
| Bilal picked each company in turn | The picker didn't loop |

**Which database did each company reach?** The `tool_call` log lines name it. All 6 calls for Amna's company say `HYPERDRIVE` (the shared database), including the 2 Bilal made as a member there. All 6 calls for Bilal's company say `HYPERDRIVE_RETAILER` (the retailer's own). A direct look in both databases for `SO-10153` and the settings agreed.

## Sources

- Neon, [Multitenancy with Neon](https://neon.com/docs/guides/multitenancy) and [plans](https://neon.com/docs/introduction/plans), read on 2026-12-24
- Cloudflare, [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/), read on 2026-12-24
- The AI Agent Factory: lessons [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/) and [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/), and checklists F9 (chapter 18) and F7 (chapter 19)
