import "./orders-table.css";
import { useState } from "react";
import type { Order, OrdersPage } from "../../src/results";
import { Problem, showWidget, textOf, type WidgetContext } from "./widget";

// The orders table: shows a page of list_orders, and gets the next page when the user asks.
// Everything from the database is drawn as {text}, which React never runs as code, so a customer
// called "<script>…" is only a strange name (never use dangerouslySetInnerHTML here).

const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2, trailingZeroDisplay: "stripIfInteger" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** More items than this are folded away, so that one long order doesn't fill the screen. */
const ITEMS_SHOWN = 3;

function OrdersTable({ first, context: { app, input } }: { first: OrdersPage; context: WidgetContext }) {
  const [pages, setPages] = useState([first]);
  const [shown, setShown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const { orders, nextCursor } = pages[shown]!;

  async function next() {
    if (pages[shown + 1]) return setShown(shown + 1); // already here: no need to ask again
    setLoading(true);
    setProblem("");
    try {
      // The app passes this call on to our server with the user's own sign-in, so the server checks
      // the user and the company again, as it does when the model calls the tool.
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor: nextCursor } });
      if (result.isError || !result.structuredContent) return setProblem(textOf(result) || "The next page didn't arrive. Try again.");
      setPages([...pages, result.structuredContent as OrdersPage]);
      setShown(shown + 1);
      // The model saw page 1 only. Tell it what the user is looking at now, so that "what is in the
      // third one?" still works. It is a help, not a must: an app without it still has the table.
      if (app.getHostCapabilities()?.updateModelContext) {
        await app.updateModelContext({ content: [{ type: "text", text: `The user opened page ${shown + 2} of the orders table:\n${textOf(result)}` }] }).catch(() => {});
      }
    } catch {
      setProblem("The next page didn't arrive. Try again, or ask for it in the chat.");
    } finally {
      setLoading(false);
    }
  }

  if (orders.length === 0) return <p className="note">No orders match. Ask for a wider date range or a shorter part of the name.</p>;

  const canAsk = Boolean(app.getHostCapabilities()?.serverTools); // may this app call our tools from a widget?
  return (
    <>
      <div className="scroll">
        <table>
          <caption>Orders, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Customer</th>
              <th scope="col" className="date">Date</th>
              <th scope="col">Items</th>
              <th scope="col" className="number">Total (PKR)</th>
            </tr>
          </thead>
          <tbody aria-busy={loading}>
            {orders.map((order) => (
              <tr key={order.orderId}>
                <th scope="row">
                  {order.customer}
                  <span className="below">{order.orderId}</span>
                  <span className="below narrow">{day.format(new Date(order.date))}</span>
                </th>
                <td className="date">{day.format(new Date(order.date))}</td>
                <td><Items items={order.items} /></td>
                <td className="number">{money.format(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem && <Problem>{problem}</Problem>}
      {(shown > 0 || nextCursor) && (
        <nav aria-label="Pages of orders">
          <button type="button" disabled={shown === 0 || loading} onClick={() => setShown(shown - 1)}>Previous</button>
          <span role="status">{loading ? "Loading…" : `Page ${shown + 1}`}</span>
          {canAsk
            ? <button type="button" disabled={!nextCursor || loading} onClick={next}>Next</button>
            : <span>Ask in the chat for the next page.</span>}
        </nav>
      )}
    </>
  );
}

function Items({ items }: Pick<Order, "items">) {
  const list = (some: string[]) => <ul>{some.map((item, i) => <li key={i}>{item}</li>)}</ul>;
  const more = items.slice(ITEMS_SHOWN);
  return (
    <>
      {list(items.slice(0, ITEMS_SHOWN))}
      {more.length > 0 && <details><summary>{more.length} more</summary>{list(more)}</details>}
    </>
  );
}

showWidget<OrdersPage>("orders-table", (page, context) => <OrdersTable first={page} context={context} />);
