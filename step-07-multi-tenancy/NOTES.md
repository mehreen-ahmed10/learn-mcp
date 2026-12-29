Live server: https://learn-mcp-step-07.mehreen-builds.workers.dev/mcp

# Step 07 notes: Multi-Tenant Architecture

Route: On my own
Hours: in class 3 · at home 6 · total 9

## What I built and how to run it

In this step, my Stockroom sales server learned to serve many companies at once and keep them apart. A company like this is called a tenant.

- **One place decides the company.** For every request, the server reads the company and the user from the sign-in token, then checks the person's role in the database. No tool accepts a company ID or a user ID.
- **Two kinds of database.** Small companies share one Neon database. A large company can have its own. A router picks the right one, and the tools don't know which one they are using.
- **Company settings.** An admin can set the currency, the first month of the financial year and the amount that counts as a large sale. A member can only read them.
- **Members.** An admin can invite and remove people. Someone in two companies picks one each time they connect.
- **Cross-tenant tests.** Two test companies attack each other through every tool. All 208 tests pass, and 25 of them are these attacks.

To run it, open a terminal in this folder:

- `npm install` installs the packages.
- `npm run dev` starts the server on my PC. It needs my own `.dev.vars` and `.env` files, made from the example files.
- `npm test` runs all the tests. It needs `.env.test` and the internet.
- `npm run deploy` puts the server online.

I tested the live server as two users: Amna in Claude, on the shared database, and Bilal in ChatGPT, on the separate one. Bilal's new order was saved only in the separate database, and Amna couldn't see it. The full results are in `TENANCY.md`.

## My decisions

- **Shared tables for most companies.** This costs the least and needs only one database to look after. Row-level security keeps the companies apart, even if a query forgets its company filter.
- **A separate database for the large retailer.** Its contract asks for one. It also gets its own computing power and its own backups.
- **Not a separate schema for each company.** That means extra work for every migration, without the full separation of a separate database.
- **Stop if the database can't be found.** The server shows an error. It never uses the shared database instead, because that could save a company's data in the wrong place.
- **The company is picked when connecting.** No tool can switch company, so the AI can't move to another company by mistake.
- **I skipped single sign-on.** It was optional.
- **The server sends no email.** For this test, I shared the invitation link by hand, and Bilal's email was marked as verified with a script. A real product would send a verification email.
- **One bug the tests missed at first.** Claude planted four bugs to check the tests. One was missed: it would have shown that a person exists in another company. Claude added a test for it, and now all four are caught.

## Practice

Practice: 
1C, 2B, 3D, 4C, 5D, 6D, 7D, 8B, 9C, 10B, 11D, 12C, 13B, 14A, 15A

## Reflection

- **What I learned:** I learned how one server can serve many companies and keep their data apart. The company comes from the sign-in, never from what the user types, and the database checks it again.

- **What was hard, and how I got past it:** Testing as two different users was confusing. ChatGPT first connected as Amna, because my browser was still signed in. I used an incognito window to connect as Bilal, and then I did the company picker test one small step at a time.

- **What I will learn next on my own:** I will learn how search by meaning works with pgvector, and how to keep each company's search results separate.
