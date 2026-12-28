-- The three anomalies of the flat spreadsheet (staging.flat_sales), shown with queries.
-- Paste this whole file into the Neon SQL Editor on your dev branch and run it.
-- Everything runs inside one transaction that ends in ROLLBACK, so nothing is changed.
-- This is not a migration: the runner only reads db/migrations/.

BEGIN;

-- 1. UPDATE anomaly: a fact stored on many rows must be changed on all of them.
-- Indus Traders moved from Lahore to Islamabad in September, but one later order was
-- copied from an old row, so the spreadsheet now gives them two cities.
SELECT customer_city, count(*) AS rows, min(order_date) AS first, max(order_date) AS last
  FROM staging.flat_sales
 WHERE customer_name = 'Indus Traders'
 GROUP BY customer_city
 ORDER BY first;

-- Change their email on one order only, as a person fixing "the latest order" would...
UPDATE staging.flat_sales
   SET customer_email = 'purchasing@industraders.example'
 WHERE order_id = 'SO-10142';

-- ...and now they have two emails as well. Which one is right? The table can't say.
SELECT customer_email, count(*) AS rows
  FROM staging.flat_sales
 WHERE customer_name = 'Indus Traders'
 GROUP BY customer_email;

-- 2. INSERT anomaly: you can't record one fact without inventing another.
-- Stockroom wants to add a new product, Olive Oil 1L, before anyone has bought it.
-- A row needs an order_id and an order_date, so we have to make up a fake order...
INSERT INTO staging.flat_sales
  (row_no, order_id, order_date, product_name, product_category, unit_price, quantity)
VALUES
  (359, 'NO-ORDER', '2026-12-21', 'Olive Oil 1L', 'Cooking', '1900', '0');

-- ...and the fake order now counts as a real one (153 orders instead of 152).
SELECT count(DISTINCT order_id) AS orders,
       count(*) FILTER (WHERE customer_name IS NULL) AS rows_with_no_customer
  FROM staging.flat_sales;

-- 3. DELETE anomaly: removing one fact removes another one by accident.
-- Gwadar Fresh has placed exactly one order, and saffron has been sold exactly once.
SELECT order_id, customer_name, customer_email, customer_city, product_name, unit_price
  FROM staging.flat_sales
 WHERE customer_name = 'Gwadar Fresh' OR product_name = 'Saffron 1g';

-- Cancel Gwadar Fresh's order...
DELETE FROM staging.flat_sales WHERE order_id = 'SO-10152';

-- ...and the customer is gone too: their email and city no longer exist anywhere.
SELECT count(*) AS gwadar_fresh_rows
  FROM staging.flat_sales
 WHERE customer_name = 'Gwadar Fresh';

ROLLBACK;

-- Back to the original 358 rows.
SELECT count(*) AS rows FROM staging.flat_sales;
