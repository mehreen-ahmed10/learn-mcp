-- 0002: FIRST NORMAL FORM (1NF)
--
-- The rule: every cell holds one value, there are no repeating groups, and every row can be
-- told apart by a key.
--
-- What breaks it in staging.flat_sales:
--   * product_name, product_category, unit_price and quantity: four rows hold two values in one
--     cell ("Sugar 1kg, Black Tea 475g", "160, 1250", "16, 1"). You can't add up "16, 1".
--   * unit_price and quantity are text, because of those cells, so prices can't be summed.
--   * The table has no key: nothing stops the same order line appearing twice.
--
-- The fix: split each crammed row into one row per product, store prices and quantities as
-- numbers, and give every row a key. An order line is identified by its order and its product,
-- so the key is (order_id, product_name), a composite key.

CREATE TABLE staging.sales_1nf (
  order_id         text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL,
  quantity         integer       NOT NULL,
  PRIMARY KEY (order_id, product_name)
);

-- unnest() with several arrays walks them side by side, so the first product is paired with
-- the first category, price and quantity, and the second with the second. A cell with one
-- value becomes an array of one, so ordinary rows pass through unchanged.
INSERT INTO staging.sales_1nf
SELECT f.order_id, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       split.product_name, split.product_category, split.unit_price::numeric(10,2), split.quantity::integer
  FROM staging.flat_sales AS f,
       unnest(string_to_array(f.product_name, ', '),
              string_to_array(f.product_category, ', '),
              string_to_array(f.unit_price, ', '),
              string_to_array(f.quantity, ', '))
         AS split(product_name, product_category, unit_price, quantity);
