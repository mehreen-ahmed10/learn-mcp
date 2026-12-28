Live server: https://learn-mcp-step-08.mehreen-builds.workers.dev/mcp

# Step 08 notes: Search by Meaning with pgvector

Route: On my own
Hours: in class 0 · at home 3 · total 3
Defence video: https://youtu.be/eR7XHUquZmE

## What I built and how to run it

In this step, my Stockroom sales server learned to search by meaning. A person can ask a question in their own words, and the server finds the right rule even when the words are different.

- **`search_sales_policy`** finds up to three rules from the company's own policies. Each one comes with its document and line, so a person can check it. If nothing is close enough, it returns no rule and says the policies don't cover it.
- **`find_products`** finds products by what they are for, such as "something for washing dishes". It also finds them by name or pack size.
- **`add_policy_document`** lets an admin add or replace a policy. A member gets a clear error.
- **The search stays inside one company.** The rules and their embeddings are in the same Neon database, under row-level security. Tests check that one company never gets another company's rule.

An embedding is a list of 1,024 numbers that stands for the meaning of a text. The question and the rules must use the same model (`bge-m3`), because numbers from two models can't be compared.

To run it, open a terminal in this folder:

- `npm install` installs the packages.
- `npm run dev` starts the server on my PC. It needs my own `.dev.vars` and `.env` files, made from the example files.
- `npm test` runs all 280 tests. It needs `.env.test` and the internet.
- `npm run embed` loads the policies and makes the embeddings. It needs my token in `.env.workers-ai`.
- `npm run eval:retrieval` measures the search with the real model.
- `npm run deploy` puts the server online.

I tested the live server as two users. I asked both, "How much can I take off the price without asking anyone?" Amna, in Claude, got 15%. Bilal, in ChatGPT, got 10%. Both answers named Discounts, line 3. When I asked about Sunday deliveries, both said the policies don't cover it.

## Retrieval results

Measured with the real model on 12 questions, 6 for each company:

| Threshold | Found in the top three | Abstained rightly |
|---|---|---|
| 0.50 | 10 of 10 | 1 of 2 |
| **0.55 (my choice)** | **10 of 10** | **2 of 2** |
| 0.60 | 9 of 10 | 2 of 2 |

The same questions run on GitHub after each push that changes this step, with a test embedder and no secrets. The check fails if the search gets worse.

## My decisions

- **The threshold is 0.55.** It finds the right rule for every question. 0.50 does too, but it also gave a wrong rule for "Do we deliver on Sundays?". The margin is small, so I would measure again after changing the policies or the model.
- **Products use search by meaning and by words together.** Search by meaning missed all three pack-size questions, such as "475g", and search by words found all three. Policies use search by meaning only.
- **A vector index is added, but it isn't needed yet.** With 15 rules, Postgres reads them all, which is exact and fast. In our test, 300 rules were still read one by one, and 1,000 rules used the index.
- **The cost is very small.** 1,000 rules need about 14 MB of storage, and embedding them fits inside the free daily allowance.

## Practice

Practice: 1C, 2B, 3A, 4D, 5C, 6A, 7C, 8B, 9A, 10D, 11C, 12D, 13C, 14C, 15A

## Reflection

- **What I learned:** I learned that semantic search always returns the closest matching rule, even when none of the rules actually answers the question. This is why setting a similarity threshold is important. If no relevant rule is found, the server should clearly say that the policies do not cover the question rather than guessing.

- **What was hard, and how I got past it:** Creating the Cloudflare token was challenging because the webpage looked different from the instructions I was following. I shared a screenshot, received updated guidance based on the new interface, and successfully loaded the embeddings myself.

- **What I will learn next on my own:** I will learn generative-ui-mcp-apps