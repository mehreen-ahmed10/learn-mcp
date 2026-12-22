-- Copies the demo company's sales data into another company, so a real signed-in account
-- has data to ask about. scripts/seed-my-company.ts sets the target company first:
--   SELECT set_config('seed.target_org', '<your org id>', true);
-- Every row keeps its IDs: they can be the same as the demo company's, because the company
-- is part of every key. Running it twice copies nothing new (ON CONFLICT DO NOTHING).

INSERT INTO categories (org_id, category_id, name)
SELECT current_setting('seed.target_org'), category_id, name
  FROM categories WHERE org_id = 'demo-company'
ON CONFLICT DO NOTHING;

INSERT INTO products (org_id, product_id, name, category_id, list_price)
SELECT current_setting('seed.target_org'), product_id, name, category_id, list_price
  FROM products WHERE org_id = 'demo-company'
ON CONFLICT DO NOTHING;

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT current_setting('seed.target_org'), customer_id, name, email, city
  FROM customers WHERE org_id = 'demo-company'
ON CONFLICT DO NOTHING;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT current_setting('seed.target_org'), order_id, customer_id, order_date
  FROM orders WHERE org_id = 'demo-company'
ON CONFLICT DO NOTHING;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT current_setting('seed.target_org'), order_id, product_id, quantity, unit_price
  FROM order_items WHERE org_id = 'demo-company'
ON CONFLICT DO NOTHING;
