-- 0003: SECOND NORMAL FORM (2NF)
--
-- The rule: the table is in 1NF, and every non-key column depends on the WHOLE key, not
-- just part of it. It only matters when the key has more than one column.
--
-- What breaks it in staging.sales_1nf, whose key is (order_id, product_name):
--   * order_date, customer_name, customer_email, customer_city depend on order_id alone.
--     That's why an order's date and customer are repeated on every one of its lines.
--   * product_category depends on product_name alone. That's why "Spices" is repeated on
--     every line that sells turmeric.
--   * unit_price and quantity depend on the whole key: how many of THIS product were sold on
--     THIS order, and at what price on that day. They stay with the order line.
--
-- The fix: split by what each column depends on. Facts about an order go to orders_2nf,
-- facts about a product to products_2nf, and facts about one line to order_items_2nf.

CREATE TABLE staging.orders_2nf (
  order_id       text NOT NULL PRIMARY KEY,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL
);

-- Every line of an order carries the same date and customer, so any one line will do.
INSERT INTO staging.orders_2nf
SELECT DISTINCT order_id, order_date, customer_name, customer_email, customer_city
  FROM staging.sales_1nf;

CREATE TABLE staging.products_2nf (
  product_name     text          NOT NULL PRIMARY KEY,
  product_category text          NOT NULL,
  -- The price in today's catalog: the price on the product's most recent sale.
  list_price       numeric(10,2) NOT NULL
);

INSERT INTO staging.products_2nf
SELECT DISTINCT ON (product_name) product_name, product_category, unit_price
  FROM staging.sales_1nf
 ORDER BY product_name, order_date DESC;

CREATE TABLE staging.order_items_2nf (
  order_id     text          NOT NULL REFERENCES staging.orders_2nf (order_id),
  product_name text          NOT NULL REFERENCES staging.products_2nf (product_name),
  unit_price   numeric(10,2) NOT NULL,
  quantity     integer       NOT NULL,
  PRIMARY KEY (order_id, product_name)
);

INSERT INTO staging.order_items_2nf
SELECT order_id, product_name, unit_price, quantity
  FROM staging.sales_1nf;
