-- Copies the demo company's sales data into another company, so a real signed-in account
-- has data to ask about. scripts/seed-my-company.ts sets the target company first:
--   SELECT set_config('seed.target_org', '<your org id>', true);
-- Every row keeps its IDs: they can be the same as the demo company's, because the company
-- is part of every key. Running it twice copies nothing new (ON CONFLICT DO NOTHING).
--
-- Row-level security (0007) lets a transaction see one company at a time, and that goes for
-- this script too. So it works in two halves: as the demo company, read the rows into
-- temporary tables; then as the target company, write them.

SELECT set_config('app.tenant_id', 'demo-company', true);

CREATE TEMP TABLE seed_categories  ON COMMIT DROP AS SELECT category_id, name FROM categories WHERE org_id = 'demo-company';
CREATE TEMP TABLE seed_products    ON COMMIT DROP AS SELECT product_id, name, category_id, list_price, description FROM products WHERE org_id = 'demo-company';
CREATE TEMP TABLE seed_customers   ON COMMIT DROP AS SELECT customer_id, name, email, city FROM customers WHERE org_id = 'demo-company';
CREATE TEMP TABLE seed_orders      ON COMMIT DROP AS SELECT order_id, customer_id, order_date FROM orders WHERE org_id = 'demo-company';
CREATE TEMP TABLE seed_order_items ON COMMIT DROP AS SELECT order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-company';

SELECT set_config('app.tenant_id', current_setting('seed.target_org'), true);

INSERT INTO categories (org_id, category_id, name)
SELECT current_setting('seed.target_org'), category_id, name FROM seed_categories
ON CONFLICT DO NOTHING;

-- The descriptions are copied, their embeddings are not: npm run embed makes them for each company.
INSERT INTO products (org_id, product_id, name, category_id, list_price, description)
SELECT current_setting('seed.target_org'), product_id, name, category_id, list_price, description FROM seed_products
ON CONFLICT DO NOTHING;

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT current_setting('seed.target_org'), customer_id, name, email, city FROM seed_customers
ON CONFLICT DO NOTHING;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT current_setting('seed.target_org'), order_id, customer_id, order_date FROM seed_orders
ON CONFLICT DO NOTHING;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT current_setting('seed.target_org'), order_id, product_id, quantity, unit_price FROM seed_order_items
ON CONFLICT DO NOTHING;
