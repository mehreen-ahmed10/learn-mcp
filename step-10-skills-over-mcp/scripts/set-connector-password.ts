// Gives the connector role a new random password on one database, and saves it in a
// git-ignored file. It never prints the password.
//
//   npm run db:connector-password -- <database>         the dev copy   -> .env (npm run dev reads it)
//   npm run db:connector-password:live -- <database>    the live copy  -> .env.hyperdrive (for hyperdrive.json)
//
// <database> is a name from scripts/tenant-databases.ts: shared, or a dedicated one such as
// retailer. Each has its own password, so one that leaks opens one database only.
//
// Running it again replaces the password. For a live copy, the deployed server then loses that
// database until its Hyperdrive config is updated with the new one.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";
import { copyNamed, databaseNamed, ownerUrl } from "./tenant-databases.ts";

export const CONNECTOR_ROLE = "stockroom_connector";

/** Sets a new password as the owner, and returns the connector's own connection string. */
export async function setConnectorPassword(ownerUrl: string): Promise<string> {
  const password = randomBytes(32).toString("hex");
  const client = new pg.Client({ connectionString: ownerUrl });
  client.on("error", (error) => console.error(`Connection error: ${error.message}`));
  await client.connect();
  try {
    // ALTER ROLE can't take $1 parameters, so pg quotes the value for us.
    await client.query(`ALTER ROLE ${CONNECTOR_ROLE} PASSWORD ${client.escapeLiteral(password)}`);
  } finally {
    await client.end().catch(() => {});
  }
  const url = new URL(ownerUrl);
  url.username = CONNECTOR_ROLE;
  url.password = password;
  return url.href;
}

if (import.meta.main) {
  try {
    const copy = copyNamed(process.argv[2]);
    const database = databaseNamed(process.argv[3]);
    const url = await setConnectorPassword(ownerUrl(database, copy));
    if (copy === "dev") {
      // cf dev reads these variables from .env (not .dev.vars), one for each Hyperdrive binding.
      const others = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
      const all = { ...others, [`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${database.binding}`]: url };
      const lines = Object.entries(all).map(([name, value]) => `${name}=${value}\n`);
      writeFileSync(".env", `# The connector role on the dev copies, for npm run dev. Git-ignored: never commit.\n${lines.join("")}`);
    } else {
      writeFileSync(".env.hyperdrive", `# ${CONNECTOR_ROLE} on the live ${database.name} database, for hyperdrive.json. Git-ignored: never commit.\nCONNECTOR_PASSWORD=${new URL(url).password}\n`);
    }
    console.log(`New ${CONNECTOR_ROLE} password set on the ${database.name} database (${copy}) and saved in ${copy === "dev" ? ".env" : ".env.hyperdrive"}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
