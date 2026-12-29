// The fixed SQL behind answer_business_question. The model picks a question by name and may
// give a date range and a row limit; it never writes SQL. Every query takes the same four
// parameters, bound by pg (never pasted into the text), so there is nothing to inject into:
//   $1 the caller's company (org_id, from the verified token), $2 from date or null,
//   $3 to date or null, $4 the row limit.

const IN_PERIOD = "($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)";

export interface BusinessQuestion {
  /** Shown to the model in the tool description. */
  summary: string;
  sql: string;
}

export const BUSINESS_QUESTIONS = {
  monthly_revenue: {
    summary: "revenue and number of orders for each month, oldest first",
    sql: `
      SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
        FROM orders o JOIN order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY 1 ORDER BY 1 LIMIT $4`,
  },
  top_products: {
    summary: "the products that brought in the most revenue, with units sold",
    sql: `
      SELECT p.name AS product, c.name AS category,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
        FROM orders o
        JOIN order_items i USING (org_id, order_id)
        JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
        JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  best_customers: {
    summary: "the customers who spent the most, with their city and number of orders",
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
        FROM orders o
        JOIN order_items i USING (org_id, order_id)
        JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    summary: "revenue, units and share of total revenue for each product category",
    sql: `
      SELECT c.name AS category,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue,
             round(100 * sum(i.quantity * i.unit_price) / sum(sum(i.quantity * i.unit_price)) OVER (), 1)::float8 AS percent_of_revenue
        FROM orders o
        JOIN order_items i USING (org_id, order_id)
        JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
        JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY c.name ORDER BY revenue DESC LIMIT $4`,
  },
  revenue_by_city: {
    summary: "revenue, customers and orders for each customer city",
    sql: `
      SELECT cu.city,
             count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
        FROM orders o
        JOIN order_items i USING (org_id, order_id)
        JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY cu.city ORDER BY revenue DESC LIMIT $4`,
  },
  average_order_value: {
    summary: "one row: number of orders, total revenue, average order value and largest order",
    sql: `
      WITH order_totals AS (
        SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
          FROM orders o JOIN order_items i USING (org_id, order_id)
         WHERE o.org_id = $1 AND ${IN_PERIOD}
         GROUP BY o.order_id)
      SELECT count(*)::int AS orders,
             round(coalesce(sum(total), 0), 2)::float8 AS revenue,
             round(coalesce(avg(total), 0), 2)::float8 AS average_order_value,
             round(coalesce(max(total), 0), 2)::float8 AS largest_order
        FROM order_totals LIMIT $4`,
  },
  repeat_customers: {
    summary: "customers by how often they ordered, with their first and last order dates",
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(*)::int AS orders,
             min(o.order_date)::text AS first_order,
             max(o.order_date)::text AS last_order
        FROM orders o
        JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY cu.name, cu.city ORDER BY orders DESC, customer LIMIT $4`,
  },
  inactive_customers: {
    summary:
      "customers who have gone quiet: their last order (up to the end of the period) and how many days before the period's end it was, longest gap first",
    sql: `
      WITH period_end AS (
        SELECT coalesce($3::date, (SELECT max(order_date) FROM orders WHERE org_id = $1)) AS day)
      SELECT cu.name AS customer, cu.city,
             max(o.order_date)::text AS last_order,
             ((SELECT day FROM period_end) - max(o.order_date))::int AS days_since_last_order
        FROM customers cu
        JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
       WHERE cu.org_id = $1 AND ${IN_PERIOD}
       GROUP BY cu.name, cu.city ORDER BY days_since_last_order DESC, customer LIMIT $4`,
  },
  slow_products: {
    summary: "the products that sold the fewest units, including products with no sales in the period",
    sql: `
      SELECT p.name AS product, c.name AS category,
             coalesce(sum(s.quantity), 0)::int AS units,
             round(coalesce(sum(s.quantity * s.unit_price), 0), 2)::float8 AS revenue
        FROM products p
        JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
        LEFT JOIN (
          SELECT i.org_id, i.product_id, i.quantity, i.unit_price
            FROM orders o JOIN order_items i USING (org_id, order_id)
           WHERE o.org_id = $1 AND ${IN_PERIOD}
        ) s ON s.org_id = p.org_id AND s.product_id = p.product_id
       WHERE p.org_id = $1
       GROUP BY p.name, c.name ORDER BY units, product LIMIT $4`,
  },
  price_changes: {
    summary: "products that were sold at more than one price, with today's list price and the lowest and highest sale prices",
    sql: `
      SELECT p.name AS product,
             p.list_price::float8 AS list_price,
             min(i.unit_price)::float8 AS lowest_sale_price,
             max(i.unit_price)::float8 AS highest_sale_price,
             count(DISTINCT i.unit_price)::int AS different_prices
        FROM orders o
        JOIN order_items i USING (org_id, order_id)
        JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE o.org_id = $1 AND ${IN_PERIOD}
       GROUP BY p.name, p.list_price HAVING count(DISTINCT i.unit_price) > 1
       ORDER BY product LIMIT $4`,
  },
} as const satisfies Record<string, BusinessQuestion>;

export type BusinessQuestionName = keyof typeof BUSINESS_QUESTIONS;
export const QUESTION_NAMES = Object.keys(BUSINESS_QUESTIONS) as [BusinessQuestionName, ...BusinessQuestionName[]];
