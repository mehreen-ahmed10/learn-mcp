Live server: https://learn-mcp-step-05.mehreen-builds.workers.dev/mcp   (live after the deploy in instruction 7)

# Step 05 notes: Relational Databases and Normal Forms with Neon

Route: On my own
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

<in your own words: what this step added to the server, and the commands to run it>

Commands so far:

- `npm run db:migrate`: apply the migrations in `db/migrations/` to my Neon dev branch (`npm run db:migrate:step-05` for the step-05 branch)
- `npm run db:seed -- <my-org-id>`: copy the demo company's sales into my own company
- `npm test`: every test, against a throwaway Neon branch made for the run
- `npm run dev`: the server locally on http://localhost:8787/mcp

## My decisions

<the choices you made, including anything Claude proposed that you changed, refused or fixed, and why>

## Normalizing the flat spreadsheet

The starting point is `staging.flat_sales` (migration `0001`): a year of Stockroom sales as one spreadsheet, 358 rows in 152 orders. Every row repeats the customer's name, email and city and the product's name, category and price, and four rows cram two products into one cell (`Sugar 1kg, Black Tea 475g`, price `160, 1250`). The queries in `db/examples/anomalies.sql` show its three anomalies:

- **Update anomaly:** Indus Traders moved from Lahore to Islamabad, but one later order was copied from an old row, so the table gives them two cities (29 rows Lahore, 5 rows Islamabad).
- **Insert anomaly:** a new product can't be added until someone buys it, unless you invent a fake order, which then counts as a real one (152 orders become 153).
- **Delete anomaly:** deleting Gwadar Fresh's only order deletes the customer's email and city too, because they were stored nowhere else.

### First normal form (migration `0002`, table `staging.sales_1nf`)

**The rule:** each cell holds one value, there are no repeating groups, and every row has a key.

**What broke it:** `product_name`, `product_category`, `unit_price` and `quantity` in the four crammed rows held two values each, so those columns had to be text and couldn't be added up. The table had no key, so nothing stopped a line being entered twice.

**The fix:** each crammed row is split into one row per product (`unnest` walks the lists side by side), prices and quantities become numbers, and the key is `(order_id, product_name)`. 358 rows become 362 order lines.

### Second normal form (migration `0003`, tables `staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf`)

**The rule:** in 1NF, and every non-key column depends on the whole key, not part of it.

**What broke it:** the key is `(order_id, product_name)`, but:

- `order_date`, `customer_name`, `customer_email` and `customer_city` depend on `order_id` alone;
- `product_category` depends on `product_name` alone.

Only `unit_price` and `quantity` depend on the whole key (how many of this product on this order, at what price that day).

**The fix:** split by what each column depends on: 152 orders, 17 products (with today's `list_price`, the price on each product's latest sale) and 362 order lines.

### Third normal form (migration `0004`, the final tables)

**The rule:** in 2NF, and no non-key column depends on another non-key column: every fact depends on the key, the whole key, and nothing but the key.

**What broke it:** in `orders_2nf`, `customer_email` and `customer_city` depend on `customer_name`, not on the order (`order_id → customer_name → customer_city`, a transitive dependency). That chain is exactly how Indus Traders got two cities. In `products_2nf`, the category was a name retyped on every product, though a category is a thing of its own that can be renamed once or exist before it has products.

**The fix:** `customers` and `categories` get their own tables, and `orders` and `products` point at them by foreign key. Making each customer one row forced two cleaning decisions: the city is the one on the customer's most recent order (Indus Traders: Islamabad), and the email is the one used most often (Margalla Mart's one-off typo, `hello@margalla-mart.example`, is dropped).

### The copy we keep on purpose

`order_items.unit_price` repeats a price that `products.list_price` also holds, which looks like a 3NF break. It isn't the same fact: `unit_price` is the price **at the moment of sale**, and `list_price` is today's catalog price. Cooking Oil went from 560 to 620 on 1 July. January's orders must still total at 560, or every old invoice and every past month's revenue would change on each price rise. So the copy stays, deliberately.

### Owned by a company

Every final row has an `org_id`, the company (Better Auth organization) from step 4. It is the first column of every primary key, and every foreign key includes it. So an order line in company A can only point at a product of company A: a key like `(org_id, product_id)` simply has no match in another company. The sample data lives in the company `demo-company`, and `npm run db:seed -- <my-org-id>` copies it into my own company.

Constraints that enforce the rules:

- **NOT NULL** on every column;
- **CHECK**: non-empty names, an email shape, `quantity > 0`, prices `> 0`;
- **UNIQUE** `(org_id, name)` for categories and products, `(org_id, email)` for customers;
- **FOREIGN KEY**s that include `org_id`.

The year's revenue is the same before and after normalizing: PKR 3,169,960.00 (checked by `test/normalized.test.ts`).

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "has"
    products ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        int category_id PK
        text name "UNIQUE per company"
    }
    products {
        text org_id PK, FK
        int product_id PK
        text name "UNIQUE per company"
        int category_id FK
        numeric list_price "today's price, > 0"
    }
    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    orders {
        text org_id PK, FK
        text order_id PK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        text order_id PK, FK
        int product_id PK, FK
        int quantity "> 0"
        numeric unit_price "copy on purpose: price at sale"
    }
```

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
