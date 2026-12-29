-- 0008: COMPANY SETTINGS, one row for each company that has chosen its settings
--
-- There is no default row. A guessed currency or fiscal year would give wrong answers that look
-- right, so until an admin saves the settings, the tools say they aren't set yet (src/settings.ts).
--
-- As 0007 asks of every new business table: org_id in the key, the same three row-level
-- security statements, and its grants.
CREATE TABLE company_settings (
  org_id                  text          PRIMARY KEY CHECK (org_id <> ''),
  currency                text          NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint      NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12,2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at              timestamptz   NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON company_settings
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON company_settings TO stockroom_connector;
