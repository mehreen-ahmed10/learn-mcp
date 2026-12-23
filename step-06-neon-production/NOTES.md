Live server: https://learn-mcp-step-06.mehreen-builds.workers.dev/mcp

# Step 06 notes: Production Data Tools on Neon

Route: On my own
Hours: in class 1 · at home 6 · total 7

## What I built and how to run it

I upgraded my Step 05 Stockroom Sales MCP server to make it more production-ready using Neon and Cloudflare Hyperdrive.

I built three main tools:

1. `list_orders`: Retrieves orders using filters and cursor pagination.
2. `get_sales_summary`: Shows sales summaries by month, product and customer.
3. `create_order`: Creates new orders after validating the input. It uses a transaction to save the order and its items together.

I connected Neon to Cloudflare Workers through Hyperdrive so database connections can be reused efficiently.

I also used separate Neon branches for development and production, and two database roles: an owner role for migrations and a limited connector role for the server.

I added Row-Level Security (RLS) to protect each company's data. I used `USING` and `WITH CHECK` policies and the `forTenant` helper to make sure every request works within the correct company's transaction.

Finally, I added two security tests: the Data Matrix and Query Check. I planted three security bugs, tested which test could detect each one, and removed the bugs.

Live server: https://learn-mcp-step-06.mehreen-builds.workers.dev/mcp

## My decisions

- I chose Hyperdrive because it pools database connections and makes database access more efficient.
- I used separate Neon branches so development experiments would not affect production data.
- I used separate owner and connector roles to follow the principle of least privilege.
- I used pagination and summaries to avoid returning too much data to the AI model.
- I used transactions in `create_order` so an order and its items would be saved together or not saved at all.
- I implemented RLS as a second security layer so one company cannot access another company's records, even if a query has a mistake.
- I used both Data Matrix and Query Check because one test alone cannot detect every security problem.

## Row-level security: which check catches which bug

Two guards keep companies apart:

1. **The query.** Every tool's SQL says `WHERE org_id = $1`, with the company from the verified token.
2. **The database.** Row-level security (migration 0007) hides every row whose `org_id` isn't the company that `forTenant` set for the transaction.

Two checks watch the guards:

- **The data matrix** (`test/data-matrix.test.ts`) acts as one small company, Zebra, against every table and every tool. It must see all of its own rows and none of anyone else's. It uses the same database role as the live server.
- **The query check** (`test/query-check.test.ts`) gives two identical companies the same calls, one with row-level security and one as the owner role, which skips it. If the answers differ, a query has no company filter of its own.

I had three bugs planted, one at a time, and removed again:

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| 1. The policy on `customers` has `WITH CHECK (true)` | **Caught.** Zebra's write for another company was no longer refused by the policy. | Not caught. It runs only the tools, and they never try to write for another company. |
| 2. `list_orders` runs its query outside `forTenant` | **Caught.** No company was set, so Zebra got an empty list instead of its three orders. | **Caught.** The guarded company got an empty list and the other one got its orders. |
| 3. `create_order` looks up customers with no `org_id` filter | **Not caught.** Every matrix test passed, because row-level security still hid the other companies' customers. | **Caught.** With row-level security off, the lookup found the other company's customers too. |

**Why bug 3 matters although nothing leaked:** one of the two guards was gone and every answer still looked right. The next mistake, in a policy or a role, would then have leaked data.

**Why bug 1 says `true`:** a policy with no `WITH CHECK` at all doesn't leak, because Postgres then checks new rows with `USING`.

**Why bug 2 shows nothing, not everything:** with no company set, `org_id = NULL` is never true, so the policy fails closed.

## Practice

Practice:
1B, 2C, 3A, 4D, 5B, 6A, 7D, 8C, 9C, 10B , 11A, 12D, 13D, 14B, 15C

## Reflection

- **What I learned:** I learned how to make an MCP server more production-ready using Hyperdrive, Neon branches, database transactions and Row-Level Security. I also learned how to test database security using Data Matrix and Query Check.

- **What was hard, and how I got past it:** Understanding RLS and finding out why different security tests catch different bugs was difficult. I got through it by studying the concepts, checking the SQL policies, and testing three planted bugs one by one.

- **What I will learn next on my own:** I will learn more about multi-tenant database security, PostgreSQL security policies, transaction handling and how to monitor and debug production MCP servers.
