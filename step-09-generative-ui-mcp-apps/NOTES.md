Live server: https://learn-mcp-step-09.mehreen-builds.workers.dev/mcp

# Step 09 notes: Generative UI with MCP Apps

Route: On my own
Hours: in class 0 · at home 6 · total 6

## What I built and how to run it

In this step, my Stockroom sales server learned to show screens inside the chat. The AI picks the screen that fits the question. The screens (widgets) are made with React and use only the standard MCP Apps tools, so the same code works in Claude and ChatGPT.

- **Orders table:** `list_orders` opens it. It shows one page of orders, and **Next** gets the next page.
- **Sales chart:** `get_sales_summary` opens it. It compares sales by month, product or customer with bars.
- **Order form:** `open_order_form` opens it. **Save order** calls `create_order` from inside the form.
- **No screen:** a question with one number as the answer, such as the revenue in October, gets a short text.

How a screen calls the server: the screen asks the app (Claude or ChatGPT), and the app calls my server with the user's own sign-in. So the server checks the user and the company again on each call, and a screen shows only the signed-in company's data. Tests check this too.

To run it, open a terminal in this folder:

- `npm install` installs the packages.
- `npm run dev` starts the server on my PC. It needs my own `.dev.vars` and `.env` files, made from the example files.
- `npm run preview:widgets` shows the screens with sample data, without an AI app.
- `npm run build:widgets` builds each screen into one file. The deploy does this by itself.
- `npm test` runs all 291 tests. It needs `.env.test` and the internet.
- `npm run deploy` builds the screens and puts the server online.

## Test results in Claude and ChatGPT

I tested the live server on 29 and 30 December 2026, as Amna in Claude and as Bilal in ChatGPT. The full list, with the expected numbers, is in [CLIENT-TESTS.md](CLIENT-TESTS.md). The pictures are in this folder.

| Test | Claude | ChatGPT |
|---|---|---|
| The table, chart and form open for the right question | ok | ok |
| One number gets a text answer and no screen | ok | ok |
| **Next** opens the next page | ok | ok |
| The AI knows which page is open after I click **Next** | ok | ok |
| **Save order** in the form saves one order | ok | ok |
| A customer that doesn't exist gives a clear message | ok | ok |
| The AI knows about the order I saved with the form | not tested: I asked in another chat | no: it named the order it had made itself |

Not tested in the apps: the products chart, light mode, a narrow window, two mistakes in the form, and Claude Desktop.

**The bug I found:** my first pictures showed each date twice in the orders table. The fix was a small change in the style file. After the deploy, both apps still showed the old table, because they had kept the old list of tools. Connecting the server again in each app solved it.

## What is different between Claude and ChatGPT

- **Filling in the form:** I asked both to fill in the form and save. Claude opened a filled-in form and left the saving to me. ChatGPT saved the order itself, without the form.
- **All our orders:** Claude opened one page and left **Next** to me. ChatGPT opened all 4 pages itself, and then it didn't know which page was on my screen.
- **Nothing found:** Claude also tried shorter names, so it showed 3 small screens. ChatGPT searched once.
- **Old text:** in both apps, the text under the form still says that the order isn't saved after I save it, because the app doesn't rewrite it.

## My decisions

- **The server looks up the prices, not the form.** A person can change what their own screen shows, so the server can't trust a price that comes from it.
- **The date moves under the customer's name in a narrow window,** so the total still fits on a phone.
- **After a save, the screen tells the AI about it,** so that the AI doesn't create the same order again.
- **If the answer to a save gets lost, the form locks.** The order may already be saved, so a second click could make a second order.
- **Each screen has a version in its address,** such as `orders-table-v2`. After a change to a live screen, I raise the version, deploy, and connect the apps again.

## Practice

Practice: 1B, 2C, 3B, 4B, 5C, 6C, 7B, 8B, 9A, 10D, 11D, 12C, 13B, 14C, 15A

## Reflection

- **What I learned:** I learned that prices should be calculated and verified by the server, not trusted from the customer's screen, because users can modify displayed values.

- **What was hard, and how I got past it:** I faced an issue where the order date appeared twice in both ChatGPT and Claude. I redeployed the app, but the issue remained. I fixed it by reconnecting the server in both apps and checking the display again.

- **What I will learn next on my own:** I will learn how to use Skills with MCP and understand how they help AI agents perform tasks more effectively.
