import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { signUpAndConnect } from "./auth-helpers";
import { callTool } from "./mcp-client";
import { seedCompany } from "./sales-helpers";

describe.skipIf(!env.TEST_OWNER_URL)("the server keeps no state between requests", () => {
  it("answers 20 overlapping calls from two companies, each from its own company's data", async () => {
    const ayesha = await signUpAndConnect("Ayesha");
    const bilal = await signUpAndConnect("Bilal");
    await seedCompany(ayesha.orgId); // Bilal's company stays empty

    // Fire all 20 at once, alternating companies, so they overlap inside the same Worker.
    // Each opens and closes its own database connection; none may see the other's answer.
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        callTool("answer_business_question", { question: "average_order_value" }, i + 1, i % 2 === 0 ? ayesha.token : bilal.token),
      ),
    );
    results.forEach((result, i) => {
      const orders = (result.structuredContent as { rows: { orders: number }[] }).rows[0]?.orders;
      expect(orders).toBe(i % 2 === 0 ? 152 : 0);
    });
  });
});
