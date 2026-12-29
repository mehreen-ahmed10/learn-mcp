import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, tenantKey, type TenantContext } from "./tenant";

// A company's settings. Neon holds the real ones, under row-level security like every business
// row. Workers KV holds a copy, because settings are read often and change rarely.
//
// The copy can be out of date, and that is a choice (see ../step-07-multi-tenancy/TENANCY.md). Clearing it reaches
// Cloudflare's other locations within about a minute, and a read that overlaps an update can put
// the old value back. So every copy also expires by itself after CACHE_SECONDS. Never decide
// what someone may do from a cached value: roles are always read fresh (src/tenant.ts).
const CACHE_SECONDS = 300;

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).describe("The currency the company reports in, as a three-letter ISO 4217 code such as PKR or USD."),
  fiscal_year_start_month: z.int().min(1).max(12).describe("The month the company's financial year starts: 1 is January, 7 is July."),
  sales_threshold: z.number().min(0).max(999_999_999).describe("An order worth this much or more counts as a large sale, in the company's currency."),
});
export type Settings = z.infer<typeof settingsSchema>;

const COLUMNS = "currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold";
const cacheKey = (tenant: TenantContext) => tenantKey(tenant, "settings");

// The cache is a helper, never a reason to fail: if KV is down, log it and use Neon.
async function tryCache<T>(tenant: TenantContext, action: string, work: () => Promise<T>): Promise<T | "failed"> {
  try {
    return await work();
  } catch {
    console.error(JSON.stringify({ event: "settings_cache_failed", action, org: cacheKey(tenant), request: tenant.requestId }));
    return "failed";
  }
}

/** The caller's company's settings, or null if its admin hasn't saved any yet. */
export async function readSettings(tenant: TenantContext): Promise<Settings | null> {
  const cached = settingsSchema.safeParse(await tryCache(tenant, "read", () => env.COMPANY_CACHE.get(cacheKey(tenant), "json")));
  if (cached.success) return cached.data; // anything else (missing, damaged, an older shape) is read again

  const settings = await forTenant(tenant, async (db, orgId) =>
    (await db.query<Settings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [orgId])).rows[0] ?? null,
  );
  if (settings) await tryCache(tenant, "write", () => env.COMPANY_CACHE.put(cacheKey(tenant), JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }));
  return settings;
}

/**
 * Saves the fields given and leaves the others as they are. The first time, all three are needed:
 * without them it saves nothing and returns null. The caller must check the role first.
 */
export async function saveSettings(tenant: TenantContext, change: Partial<Settings>): Promise<Settings | null> {
  const values = [change.currency ?? null, change.fiscal_year_start_month ?? null, change.sales_threshold ?? null];
  const saved = await forTenant(tenant, async (db, orgId) => {
    const updated = await db.query<Settings>(
      `UPDATE company_settings
          SET currency = coalesce($2, currency), fiscal_year_start_month = coalesce($3, fiscal_year_start_month),
              sales_threshold = coalesce($4, sales_threshold), updated_at = now()
        WHERE org_id = $1 RETURNING ${COLUMNS}`,
      [orgId, ...values],
    );
    if (updated.rows[0] || values.includes(null)) return updated.rows[0] ?? null;
    // ON CONFLICT: two admins may both be saving the first settings.
    const inserted = await db.query<Settings>(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id) DO UPDATE SET currency = excluded.currency, fiscal_year_start_month = excluded.fiscal_year_start_month,
                                          sales_threshold = excluded.sales_threshold, updated_at = now()
       RETURNING ${COLUMNS}`,
      [orgId, ...values],
    );
    return inserted.rows[0]!;
  });
  // After the commit, never before: a read in between would cache the old value again.
  if (saved) await tryCache(tenant, "clear", () => env.COMPANY_CACHE.delete(cacheKey(tenant)));
  return saved;
}
