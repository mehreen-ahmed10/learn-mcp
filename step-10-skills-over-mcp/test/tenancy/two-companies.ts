import { env } from "cloudflare:workers";
import { connect, signUp, type Browser, type Connection } from "../auth-helpers";
import { asOwner } from "../owner-db";
import { embedProducts, savePolicy } from "../policy-helpers";

// Two companies for the cross-tenant suite: Falcon, on the shared database, and Heron, on its
// own. Every name in one appears nowhere else, so a leaked word shows whose it is. Their order
// numbers and customer and product IDs are the same, except for one order number each.
//
// THE WORST CASE. Normally the router alone keeps these two apart, because their rows are in
// different databases. So a copy of each company's rows is also put in the other's database, as
// if someone had made a mistake. Now every guard behind the router has something to hide.

export interface Company extends Connection {
  browser: Browser;
  email: string;
  tier: "shared" | "enterprise";
  /** The Hyperdrive binding, and the owner's connection string, of the company's own database. */
  binding: "HYPERDRIVE" | "HYPERDRIVE_RETAILER";
  ownerUrl: string;
  data: Data;
  /** Words and numbers that must never reach anyone outside the company. */
  secrets: string[];
}

interface Data { customer: string; customerEmail: string; city: string; product: string; category: string; order: string; price: number; threshold: number; rule: string; description: string; target: string }

const FALCON: Data = { customer: "Falconcrest Stores", customerEmail: "buyer@falconcrest.example", city: "Falconabad", product: "Falcon Feather Lamp", category: "Falconry", order: "SO-71717", price: 7171, threshold: 717171, rule: "Falcon feathers may be returned within 71 days.", description: "A bedside lamp shaped like a falcon.", target: "April 2026: sell 737373 PKR of falconware" };
const HERON: Data = { customer: "Heronbay Mart", customerEmail: "buyer@heronbay.example", city: "Heronpur", product: "Heron Reed Basket", category: "Heronware", order: "SO-82828", price: 8282, threshold: 828282, rule: "Heron reeds may be returned within 82 days.", description: "A woven basket shaped like a heron.", target: "April 2026: sell 848484 PKR of heronware" };

async function load(url: string, orgId: string, d: Data): Promise<void> {
  await asOwner(async (db) => {
    await db.query("BEGIN");
    await db.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)", [orgId, d.category]);
    await db.query("INSERT INTO products (org_id, product_id, name, category_id, list_price, description) VALUES ($1, 1, $2, 1, $3, $4)", [orgId, d.product, d.price, d.description]);
    await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, $3, $4)", [orgId, d.customer, d.customerEmail, d.city]);
    await db.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'SO-10001', 1, '2026-03-05'), ($1, $2, 1, '2026-04-02')", [orgId, d.order]);
    await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-10001', 1, 1, $3), ($1, $2, 1, 2, $3)", [orgId, d.order, d.price]);
    await db.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'PKR', 7, $2)", [orgId, d.threshold]);
    await db.query("INSERT INTO company_playbook (org_id, sales_targets) VALUES ($1, $2)", [orgId, [d.target]]);
    await savePolicy(db, orgId, "returns", `# Returns\n1. ${d.rule}`);
    await embedProducts(db, orgId);
    await db.query("COMMIT");
  }, url);
}

async function company(name: string, tier: Company["tier"], data: Data): Promise<Company> {
  const { browser, email } = await signUp(name);
  const who = await connect(browser);
  const binding = tier === "shared" ? "HYPERDRIVE" : "HYPERDRIVE_RETAILER";
  await env.AUTH_DB.prepare("UPDATE tenants SET tier = ?, database_binding = ? WHERE org_id = ?").bind(tier, binding, who.orgId).run();
  const { customer, customerEmail, city, product, category, order, price, threshold, rule, description, target } = data;
  return {
    ...who, browser, email, tier, binding, data,
    ownerUrl: tier === "shared" ? env.TEST_OWNER_URL : env.TEST_RETAILER_OWNER_URL,
    secrets: [name, email, who.orgId, who.userId, customer, customerEmail, city, product, category, order, String(price), String(threshold), rule, description, target],
  };
}

export async function twoCompanies(): Promise<{ falcon: Company; heron: Company }> {
  const [falcon, heron] = await Promise.all([company("Farah Falcon", "shared", FALCON), company("Hamid Heron", "enterprise", HERON)]);
  await Promise.all([env.TEST_OWNER_URL, env.TEST_RETAILER_OWNER_URL].map(async (url) => {
    await load(url, falcon.orgId, FALCON);
    await load(url, heron.orgId, HERON);
  }));
  return { falcon, heron };
}

/** Which of the victim's secrets are in a reply. What the attacker typed doesn't count: it may be repeated back. */
export function leaked(victim: Company, reply: unknown, typed: unknown = ""): string[] {
  const plain = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value) ?? "").replace(/(?<=\d),(?=\d)/g, ""); // 7,171 and 7171 are the same
  const [shown, said] = [plain(reply), plain(typed)];
  return victim.secrets.filter((secret) => shown.includes(secret) && !said.includes(secret));
}

/** Everything a company has, in both databases and in the sign-in database, to prove an attack changed nothing. */
export async function everythingOf({ orgId }: Company): Promise<unknown> {
  const rows = (url: string) =>
    asOwner(async (db) => {
      const found: Record<string, unknown> = {};
      for (const table of ["categories", "products", "customers", "orders", "order_items", "company_settings", "company_playbook", "policy_documents", "policy_passages"]) {
        found[table] = (await db.query(`SELECT to_jsonb(t)::text AS row FROM ${table} t WHERE org_id = $1 ORDER BY 1`, [orgId])).rows;
      }
      return found;
    }, url);
  const signIn = (sql: string) => env.AUTH_DB.prepare(sql).bind(orgId).all().then((r) => r.results);
  return Promise.all([
    rows(env.TEST_OWNER_URL),
    rows(env.TEST_RETAILER_OWNER_URL),
    signIn("SELECT * FROM organization WHERE id = ?"),
    signIn("SELECT * FROM member WHERE organizationId = ? ORDER BY id"),
    signIn("SELECT * FROM invitation WHERE organizationId = ? ORDER BY id"),
    signIn("SELECT * FROM tenants WHERE org_id = ?"),
  ]);
}
