-- 0009: SEARCH BY MEANING, pgvector, the sales policies, and a description for each product
--
-- An embeddings model turns a text into 1,024 numbers, placed so that texts with a similar
-- meaning get similar numbers (book lesson 19.13). Postgres keeps them beside the text they
-- stand for, under the same row-level security as every other business row.
--
-- vector(1024) must match the model (bge-m3): Postgres refuses a list of any other length.
-- embedding_model says which model made the numbers. Two models' numbers can't be compared, so
-- a search only looks at rows made by the model it uses.

CREATE EXTENSION IF NOT EXISTS vector;

-- One row for each document. document_id is a short name an answer can cite, such as "returns".
CREATE TABLE policy_documents (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title       text        NOT NULL CHECK (btrim(title) <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row for each rule. The company and the embedding share a row on purpose: in two tables,
-- a search through a vector index could pick other companies' rules first and come back short.
-- Both embedding columns are required, so no rule can be stored that a search would never find.
CREATE TABLE policy_passages (
  org_id          text         NOT NULL CHECK (org_id <> ''),
  document_id     text         NOT NULL,
  line            integer      NOT NULL CHECK (line > 0),            -- its line in the document, for the citation
  content         text         NOT NULL CHECK (btrim(content) <> ''),
  embedding       vector(1024) NOT NULL,
  embedding_model text         NOT NULL CHECK (btrim(embedding_model) <> ''),
  PRIMARY KEY (org_id, document_id, line),
  -- Deleting a document deletes its rules, so replacing one leaves no old rule behind.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- The same three statements as every business table (0007): on, for the owner too, own rows only.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON policy_documents
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON policy_passages
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_connector;

-- Comparing vectors calls pgvector's functions. 0007 stopped new functions being open to
-- everyone, so where that rule caught pgvector's too, the connector gets them here. They only
-- do arithmetic on the numbers they are given: none can read a table.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
      JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      JOIN pg_extension e ON d.refclassid = 'pg_extension'::regclass AND e.oid = d.refobjid
     WHERE e.extname = 'vector' AND p.prokind = 'f' AND NOT has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO stockroom_connector', f);
  END LOOP;
END
$$;

-- What each product is, in a sentence, to search by meaning. All three may be empty: a product
-- can have no description yet, or one that npm run embed hasn't turned into numbers yet.
ALTER TABLE products
  ADD COLUMN description                 text CHECK (btrim(description) <> ''),
  ADD COLUMN description_embedding       vector(1024),
  ADD COLUMN description_embedding_model text,
  ADD CONSTRAINT products_embedding_is_complete CHECK (
    (description_embedding IS NULL) = (description_embedding_model IS NULL)
    AND (description_embedding IS NULL OR description IS NOT NULL)
  );

-- Every company here started from the same 17 sample products, so this one update covers them
-- all. It is the owner's job: the owner may see every company (0005). With row_security off, a
-- role that may not gets an error here, instead of quietly updating nothing.
SET LOCAL row_security = off;

UPDATE products AS p
   SET description = d.description
  FROM (VALUES
    ('Atta Flour 10kg',       'Whole wheat flour in a large bag, for making roti, chapati and other flatbreads.'),
    ('Basmati Rice 5kg',      'Long-grain fragrant white rice for biryani, pulao and everyday meals.'),
    ('Black Tea 475g',        'Strong loose black tea leaves for a hot cup of chai with milk.'),
    ('Chickpeas 1kg',         'Dried white chickpeas to soak and boil for chana masala, salads and hummus.'),
    ('Cooking Oil 1L',        'Vegetable oil in a bottle for frying and everyday cooking.'),
    ('Dish Soap 500ml',       'Washing-up liquid that cuts grease on plates, pots and pans.'),
    ('Garam Masala 100g',     'A warm blend of ground spices to finish curries and meat dishes.'),
    ('Ghee 1kg',              'Rich clarified butter for cooking, sweets and spreading on flatbread.'),
    ('Green Tea 250g',        'Light green tea leaves for a hot drink without milk.'),
    ('Iodised Salt 800g',     'Fine table salt with added iodine for cooking and seasoning.'),
    ('Laundry Powder 1kg',    'Detergent powder for washing clothes by hand or in a machine.'),
    ('Mango Juice 1L',        'Sweet mango fruit drink in a carton, best served cold.'),
    ('Red Chilli Powder 200g', 'Ground dried red chillies that make food hot and spicy.'),
    ('Red Lentils 1kg',       'Split red lentils that cook quickly into a soft daal or soup.'),
    ('Saffron 1g',            'Precious saffron threads that give rice and desserts a golden colour and delicate flavour.'),
    ('Sugar 1kg',             'White granulated sugar for sweetening tea, baking and desserts.'),
    ('Turmeric 200g',         'Ground yellow turmeric that gives curries their colour and earthy taste.')
  ) AS d (name, description)
 WHERE p.name = d.name;
