-- 0006: an index for list_orders, which pages through a company's orders newest first.
-- With it, Postgres can start at the cursor and stop after one page, instead of reading and
-- sorting every order the company ever placed. The columns match the tool's ORDER BY.
CREATE INDEX orders_newest_first ON orders (org_id, order_date DESC, order_id DESC);
