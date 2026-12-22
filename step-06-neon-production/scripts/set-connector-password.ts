// Gives the connector role a new random password on one Neon branch, and saves it in a
// git-ignored file. It never prints the password.
//
//   npm run db:connector-password            your dev branch    -> .env (npm run dev reads it)
//   npm run db:connector-password:step-06    the step-06 branch -> .env.hyperdrive (for hyperdrive.json)
//
// Running it again replaces the password. For step-06, the deployed server then loses its
// database until the Hyperdrive config is updated with the new one.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";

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
  const ownerUrl = process.env.DATABASE_URL;
  const target = process.argv[2];
  if (!ownerUrl?.startsWith("postgres") || (target !== "dev" && target !== "production")) {
    console.error("Run this with npm run db:connector-password or npm run db:connector-password:step-06.");
    process.exit(1);
  }
  try {
    const url = await setConnectorPassword(ownerUrl);
    if (target === "dev") {
      // cf dev reads this variable from .env (not .dev.vars) and uses it for the HYPERDRIVE binding.
      writeFileSync(".env", `# The connector role on the dev branch, for npm run dev. Git-ignored: never commit.\nCLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=${url}\n`);
      console.log(`New ${CONNECTOR_ROLE} password set on the dev branch and saved in .env.`);
    } else {
      writeFileSync(".env.hyperdrive", `# ${CONNECTOR_ROLE} on the step-06 branch, for hyperdrive.json. Git-ignored: never commit.\nCONNECTOR_PASSWORD=${new URL(url).password}\n`);
      console.log(`New ${CONNECTOR_ROLE} password set on the step-06 branch and saved in .env.hyperdrive.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
