-- 0010: A VECTOR INDEX for the policy rules
--
-- Without it, a search measures every rule of the company: exact, and fast while they are few.
-- HNSW is a map of near neighbours. A search follows it and looks at a small part of the rules, so
-- it stays fast in a very large company, but it is approximate and can miss one.
--
-- Postgres picks the cheaper way for each search. In our test it still read every rule for a
-- company with 300, and used the index for one with 1,000. vector_cosine_ops must match the <=>
-- in src/search.ts, or the index is never used. The cost: it takes more space than the table
-- itself, about 8 MB for 1,000 rules, and makes each saved rule a little slower.
--
-- An index holds every company's rules, and the company filter comes after it. src/search.ts says
-- how a search still gets its full three.

CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
