-- 0005: THE CONNECTOR ROLE, the only role the deployed server uses
--
-- Two roles, two jobs:
--   * the owner (neondb_owner) runs migrations and the seed. It can change the schema, and on
--     Neon it has BYPASSRLS, so it skips row-level security. The server must never use it.
--   * stockroom_connector is what the Worker connects as, through Hyperdrive. It reads and
--     writes business rows, and nothing else.
--
-- It is created here, in SQL, and not in the Neon console: a role made in the console or API
-- joins neon_superuser and gets BYPASSRLS.
--
-- There is no password in this file, because the file is public. Until one is set, nobody can
-- log in as this role. scripts/set-connector-password.ts sets it, separately for each branch.

DO $$
BEGIN
  -- A Neon branch copies its parent's roles, so the role may already be here.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector;
  END IF;
END
$$;

-- Said on every run, whether the role is new or copied.
ALTER ROLE stockroom_connector LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- Nobody but the owner may create tables here.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_connector;

-- Rows only. Not TRUNCATE (row-level security doesn't apply to it), REFERENCES or TRIGGER.
-- schema_migrations is left out on purpose: the server has no business reading it. A table
-- added by a later migration is out of reach until that migration grants it.
GRANT SELECT, INSERT, UPDATE, DELETE
   ON categories, products, customers, orders, order_items
   TO stockroom_connector;

-- compare_designs reads the original spreadsheet. It is demo data that belongs to no company,
-- so the server may read this one staging table, and may not write to it.
GRANT USAGE ON SCHEMA staging TO stockroom_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_connector;
