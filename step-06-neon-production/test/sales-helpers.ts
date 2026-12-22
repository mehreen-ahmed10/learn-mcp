import { asOwner } from "./owner-db";
// The same SQL npm run db:seed runs (?raw imports a file as text).
import copyDemoCompanySql from "../db/seed/copy-demo-company.sql?raw";

/** Copies the demo company's sales into a test user's company, exactly as the seed script does. */
export function seedCompany(orgId: string): Promise<void> {
  return asOwner(async (db) => {
    await db.query("BEGIN");
    await db.query("SELECT set_config('seed.target_org', $1, true)", [orgId]);
    await db.query(copyDemoCompanySql);
    await db.query("COMMIT");
  });
}
