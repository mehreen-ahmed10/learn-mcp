-- 0011: COMPANY PLAYBOOK, one row for each company whose admin has written one
--
-- Three lists of short lines: sales targets, product terms and sign-off steps. They are plain text
-- that people wrote. src/playbook.ts shows them to AI apps as the company-playbook skill.
-- A company with no row has an empty playbook, and the skill says so.
--
-- The limits are in the tool too, with friendlier messages. Here they also hold for a script.
-- As 0007 asks of every new business table: org_id in the key, the same three row-level
-- security statements, and its grants.
CREATE TABLE company_playbook (
  org_id         text        PRIMARY KEY CHECK (org_id <> ''),
  sales_targets  text[]      NOT NULL DEFAULT '{}',
  product_terms  text[]      NOT NULL DEFAULT '{}',
  sign_off_steps text[]      NOT NULL DEFAULT '{}',
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (cardinality(sales_targets)  <= 12 AND length(array_to_string(sales_targets, ''))  <= 12 * 160),
  CHECK (cardinality(product_terms)  <= 20 AND length(array_to_string(product_terms, ''))  <= 20 * 160),
  CHECK (cardinality(sign_off_steps) <= 10 AND length(array_to_string(sign_off_steps, '')) <= 10 * 160)
);

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON company_playbook
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON company_playbook TO stockroom_connector;
