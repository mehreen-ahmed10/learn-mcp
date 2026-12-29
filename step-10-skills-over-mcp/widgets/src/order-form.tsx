import "./order-form.css";
import { useRef, useState } from "react";
import { NOT_SAVED } from "../../src/order-outcome";
import type { OrderFormData, SavedOrder } from "../../src/results";
import { money, showDay } from "./format";
import { Problem, showWidget, tellModel, textOf, type WidgetContext } from "./widget";

// The order form. Pressing Save calls the create_order tool from inside the widget:
//
//   1. The widget can't reach our server itself, because it sits in a locked box with no internet.
//      It asks the app around it (the host: Claude, ChatGPT or another one) with app.callServerTool.
//   2. The host sends the call to our server, with the sign-in of the user. The widget never sees it.
//   3. The server checks the user, the company, the names and the prices, as it does for the model.
//   4. The answer comes back the same way, and the widget shows it.
//
// So the widget sends only names, quantities and a date. The prices here are for the user's eyes:
// the server takes its own from the catalog.

type Step =
  | { at: "editing"; problem?: string }
  | { at: "saving" }
  | { at: "saved"; order: SavedOrder }
  | { at: "unknown" }; // no clear answer, so the order may be there

interface Line {
  key: number;
  product: string;
  quantity: string; // what was typed; it may still be empty
}

function OrderForm({ form, context: { app } }: { form: OrderFormData; context: WidgetContext }) {
  const nextKey = useRef(form.draft.items.length + 1);
  const element = useRef<HTMLFormElement>(null);
  const [step, setStep] = useState<Step>({ at: "editing" });
  const [customer, setCustomer] = useState(form.draft.customer);
  const [date, setDate] = useState(form.draft.date);
  const [lines, setLines] = useState<Line[]>(
    form.draft.items.length
      ? form.draft.items.map(({ product, quantity }, key) => ({ key, product, quantity: quantity === null ? "" : String(quantity) }))
      : [{ key: 0, product: "", quantity: "" }],
  );

  const change = (key: number, fields: Partial<Line>) => setLines(lines.map((line) => (line.key === key ? { ...line, ...fields } : line)));
  const priceOf = (product: string) => form.products.find((p) => p.name.toLowerCase() === product.trim().toLowerCase())?.price;
  const amounts = lines.map((line) => (priceOf(line.product) ?? NaN) * Number(line.quantity || NaN));
  const total = amounts.reduce((sum, amount) => sum + amount, 0); // NaN until every line is complete

  async function save() {
    // The browser checks the empty and impossible fields, and points at the first one.
    if (!element.current?.reportValidity()) return;
    setStep({ at: "saving" }); // this locks the button, so a second click can't save a second order
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer, order_date: date, items: lines.map(({ product, quantity }) => ({ product, quantity: Number(quantity) })) },
      });
      if (!result.isError && result.structuredContent) {
        const order = result.structuredContent as SavedOrder;
        setStep({ at: "saved", order });
        // The model didn't make this call, so it doesn't know about it. Without this it might save the order again.
        await tellModel(app, `The user saved this order with the form. Don't create it again.\n${textOf(result)}`);
        return;
      }
      if (textOf(result).startsWith(NOT_SAVED)) return setStep({ at: "editing", problem: textOf(result) });
    } catch {
      // The connection broke. The order may have been saved before that.
    }
    setStep({ at: "unknown" });
    await tellModel(app, "The user pressed Save in the order form, but no clear answer came back. Look for the order with list_orders before creating it again.");
  }

  if (step.at === "saved") return <Receipt order={step.order} />;

  const canSave = Boolean(app.getHostCapabilities()?.serverTools); // may this app call our tools from a widget?
  const locked = step.at !== "editing";
  return (
    // A real submit is blocked inside the locked box, so Save is an ordinary button.
    <form ref={element} onSubmit={(event) => event.preventDefault()}>
      <h1>New order</h1>
      <fieldset disabled={locked}>
        <div className="top">
          <label>
            Customer
            <input list="customers" value={customer} required maxLength={200} pattern=".*\S.*" autoComplete="off" onChange={(e) => setCustomer(e.target.value)} />
          </label>
          <label>
            Date
            <input type="date" value={date} required min="2000-01-01" max={form.today} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        {lines.map((line, i) => (
          <div className="line" key={line.key}>
            <label>
              Product
              <input list="products" value={line.product} required maxLength={200} pattern=".*\S.*" autoComplete="off" onChange={(e) => change(line.key, { product: e.target.value })} />
            </label>
            <label>
              Quantity
              <input type="number" value={line.quantity} required min={1} max={10_000} step={1} onChange={(e) => change(line.key, { quantity: e.target.value })} />
            </label>
            <output aria-label="Amount in PKR">{Number.isNaN(amounts[i]) ? "" : money(amounts[i]!)}</output>
            <button type="button" aria-label={`Remove ${line.product || "this product"}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((l) => l !== line))}>×</button>
          </div>
        ))}
        <button type="button" disabled={lines.length >= 50} onClick={() => setLines([...lines, { key: nextKey.current++, product: "", quantity: "" }])}>Add a product</button>
      </fieldset>
      <datalist id="customers">
        {/* When two customers share a name, the email is what tells the server which one. */}
        {form.customers.map(({ name, email }) => <option key={email ?? name} value={email ?? name}>{email ? name : undefined}</option>)}
      </datalist>
      <datalist id="products">
        {form.products.map(({ name, price }) => <option key={name} value={name}>{`PKR ${money(price)}`}</option>)}
      </datalist>
      {form.moreChoices && <p className="note">The lists show only the first names. You can type any other name.</p>}
      <p className="total">Total (PKR) <strong>{Number.isNaN(total) ? "–" : money(total)}</strong></p>
      {step.at === "editing" && step.problem && <Problem>{step.problem}</Problem>}
      {step.at === "unknown" && <Problem>No clear answer came back, so the order may or may not be saved. Ask for your newest orders in the chat before you try again.</Problem>}
      {canSave
        ? <button type="button" className="main" disabled={locked} onClick={save}>{step.at === "saving" ? "Saving…" : "Save order"}</button>
        : <p className="note">This app can't save from here. Tell the chat what to order instead.</p>}
    </form>
  );
}

function Receipt({ order }: { order: SavedOrder }) {
  return (
    <section role="status">
      <h1>Order {order.orderId} is saved</h1>
      <p className="note">{order.customer}, {showDay(order.date)}</p>
      <ul>
        {order.items.map((item) => (
          <li key={item.product}><span>{item.quantity} x {item.product}</span><span>{money(item.lineTotal)}</span></li>
        ))}
      </ul>
      <p className="total">Total (PKR) <strong>{money(order.total)}</strong></p>
    </section>
  );
}

showWidget<OrderFormData>("order-form", (form, context) => <OrderForm form={form} context={context} />);
