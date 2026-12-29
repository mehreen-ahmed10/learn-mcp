import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Made by npm run build:widgets. If this import fails, run that first.
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";

// The widgets: web pages that Claude, ChatGPT and other apps show inside the chat (MCP Apps).
// A page is the same for every company and holds no data. The data comes only with a tool's
// result, and that tool has checked who is asking.

// The address ends in a version because an app may keep its copy of a page. When you change a
// widget that is already live, raise its version, so that the apps fetch the new one.
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table-v1.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart-v1.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form-v1.html";

const WIDGETS = [
  { name: "Orders table", uri: ORDERS_TABLE_URI, description: "A table of individual orders, one page at a time. list_orders opens it.", html: ordersTableHtml },
  { name: "Sales chart", uri: SALES_CHART_URI, description: "A bar chart that compares sales by month, product or customer. get_sales_summary opens it.", html: salesChartHtml },
  { name: "Order form", uri: ORDER_FORM_URI, description: "A form where the user fills in a new order and saves it. open_order_form opens it.", html: orderFormHtml },
];

export function registerWidgets(server: McpServer): void {
  for (const { name, uri, description, html } of WIDGETS) {
    // No _meta.ui.csp: the page loads nothing from the internet, and the strict default is right.
    registerAppResource(server, name, uri, { description }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
    }));
  }
}
