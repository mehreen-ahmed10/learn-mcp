# Step 06 notes: Production Data Tools on Neon

Live server: (add the /mcp URL after the deploy)
Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

(in my own words)

## My decisions

(in my own words)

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

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
