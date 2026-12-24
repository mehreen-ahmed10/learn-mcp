// Only for Better Auth's CLI (`npx auth generate`), never deployed.
// The CLI runs in Node.js, where the D1 binding doesn't exist, so it gets the same
// settings as the Worker with an in-memory SQLite database (D1 is SQLite too).
// The CLI only reads the plugins and writes SQL; it never touches your D1 database.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth/auth";

export const auth = createAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:8787",
  secret: "only-used-by-the-schema-generator-not-a-real-secret",
  firstCompanyOf: async () => null,
  onNewCompany: async () => {},
});
