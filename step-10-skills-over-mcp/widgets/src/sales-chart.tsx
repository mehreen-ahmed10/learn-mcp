import "./sales-chart.css";
import type { SalesSummary } from "../../src/results";
import { money, showDay, showMonth } from "./format";
import { showWidget } from "./widget";

// The sales chart: one bar for each month, product or customer of get_sales_summary.
// The bars lie on their side, so that a long product name still fits on a phone. It is a real
// table with a bar in each row, so a screen reader can read it, and every bar has its number.

const TITLES = { month: "Sales by month", product: "Best-selling products", customer: "Biggest customers" };

function SalesChart({ groupBy, from, to, totals, groups, moreGroups }: SalesSummary) {
  if (groups.length === 0) return <p className="note">No sales in this period. Ask for a wider date range.</p>;

  const longest = Math.max(...groups.map((group, i) => group.revenue));
  const period = from || to ? `${from ? showDay(from) : "First order"} to ${to ? showDay(to) : "latest order"}` : "All orders";
  return (
    <>
      <h1>{TITLES[groupBy]}</h1>
      <p className="note">{period}</p>
      <dl>
        <div><dt>Revenue (PKR)</dt><dd>{money(totals.revenue)}</dd></div>
        <div><dt>Orders</dt><dd>{money(totals.orders)}</dd></div>
        <div><dt>Average order (PKR)</dt><dd>{money(totals.averageOrderValue)}</dd></div>
      </dl>
      <table>
        <thead>
          <tr>
            <th scope="col">{groupBy === "month" ? "Month" : groupBy === "product" ? "Product" : "Customer"}</th>
            <th scope="col" className="wide"><span className="hidden">Bar</span></th>
            <th scope="col" className="number">Revenue (PKR)</th>
            <th scope="col" className="number">Share</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group, i) => {
            const bar = <span className="bar" style={{ width: `${(100 * group.revenue) / longest}%` }} />;
            return (
              <tr key={i}>
                <th scope="row">
                  {groupBy === "month" ? showMonth(group.name) : group.name}
                  <span className="below">{group.orders === undefined ? `${money(group.units ?? 0)} units` : `${money(group.orders)} orders`}</span>
                  <span className="narrow">{bar}</span>
                </th>
                <td className="wide">{bar}</td>
                <td className="number">{money(group.revenue)}</td>
                <td className="number">{group.percentOfRevenue}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {moreGroups && <p className="note">Only the first {groups.length} are shown. The totals at the top count every order.</p>}
    </>
  );
}

showWidget<SalesSummary>("sales-chart", (summary) => <SalesChart {...summary} />);
