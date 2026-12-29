import { showWidget } from "./widget";

// A starter, to prove that the build works. The real table replaces it in the next prompt.
showWidget<{ orders: unknown[] }>("orders-table", ({ orders }) => <p>{orders.length} order(s) received.</p>);
