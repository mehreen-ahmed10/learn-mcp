-- 0007: ROW-LEVEL SECURITY, the database's own guard between companies
--
-- Until now, one forgotten "WHERE org_id = ..." in the server's code would have shown a
-- company someone else's rows. From here on Postgres checks every row itself (book lesson 19.8).
--
-- How it knows the company: forTenant (src/tenant.ts) sets app.tenant_id at the start of each
-- transaction, from the verified token, and only for that transaction (book lesson 19.9).
--   USING       which rows a query may see, change or delete
--   WITH CHECK  which rows it may write
-- With no company set, current_setting(..., true) gives NULL (or '' on a reused connection).
-- No org_id equals either (0004 forbids an empty one), so the query sees and writes nothing.
--
-- ENABLE applies the policies to other roles; FORCE applies them to the table's owner too.
-- The policies name no role, so they cover every role, including ones created later. The
-- exception is a role with BYPASSRLS. On Neon that includes the owner, neondb_owner, which is
-- why the server connects as stockroom_connector (0005).
--
-- FOR LATER MIGRATIONS: a new business table needs org_id, these same three statements and
-- its grants (test/data-matrix.test.ts fails without them). A migration that reads or writes
-- business rows must first run SELECT set_config('app.tenant_id', '<company>', true).

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON categories
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON products
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON customers
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON orders
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON order_items
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- TRUNCATE empties a whole table and ignores every policy, so nobody keeps the right to it:
-- not the connector (0005 never gave it) and not the owner, here or on tables made later.
-- (An owner can always grant itself a right again. This stops an accident, not an attacker.)
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, CURRENT_USER, stockroom_connector;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;

-- A SECURITY DEFINER function runs with its owner's rights, and so skips the policies. Postgres
-- lets everyone call a new function unless told otherwise. From now on, each must be granted.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
