-- 0002: TENANTS, which database holds each company's business rows (see ../step-07-multi-tenancy/TENANCY.md)
--
-- The server reads this on every request, in the same query that checks membership. It says where
-- a company's rows are, never what they are: business data stays in Neon.
--
-- tier              'shared' (most companies) or 'enterprise' (a database of its own)
-- database_binding  the Hyperdrive binding in cloudflare.config.ts that reaches that database
--
-- The CHECK keeps the two in step, so an enterprise company can't be pointed at the shared
-- database by a typo. Two enterprise companies can't be given the same database either.
-- A company that still has a row here can't be deleted: its business data must go first.
CREATE TABLE tenants (
  org_id           TEXT NOT NULL PRIMARY KEY REFERENCES organization (id),
  tier             TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  database_binding TEXT NOT NULL,
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);
CREATE UNIQUE INDEX one_company_per_dedicated_database ON tenants (database_binding) WHERE tier = 'enterprise';

-- Companies made before this table existed are on the shared database.
INSERT INTO tenants (org_id, tier, database_binding) SELECT id, 'shared', 'HYPERDRIVE' FROM organization;
