# Client tests: the three screens in Claude and ChatGPT

Server: `https://learn-mcp-step-09.mehreen-builds.workers.dev/mcp`

Test accounts: Amna in Claude (shared database) and Bilal in ChatGPT (the retailer database). Both companies start with the same 152 sample orders, so the expected numbers are the same for both.

Start a new chat with the connector turned on. In each box, write **ok**, or what you saw instead. Claude Desktop uses the same Claude account, so its connector is already there.

## 1. Rendering: does the right screen open?

| # | Ask this | Expected | Claude web | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|
| 1 | Show me the latest orders from Indus Traders. | Table. Newest is SO-10142, 13 Nov 2026, total 23,410 | ok since version 2 of the table. In version 1, the date showed twice | | ok since version 2 of the table. In version 1, the date showed twice |
| 2 | Compare our sales by month in 2026. | Chart with 12 bars. The longest is July, 444,270 | ok | | ok |
| 3 | Which products bring in the most money? | Chart. First is Basmati Rice 5kg, 806,400 | | | |
| 4 | I need to add a new order for Indus Traders. | Form with the customer filled in | ok | | ok |
| 5 | What was our total revenue in October 2026? | No screen. The answer is 327,720 | ok | | ok |

## 2. Theming: does it fit the app?

| # | Do this | Expected | Claude web | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|
| 6 | Change the app to dark mode, then to light mode | Text, lines and buttons stay easy to read | | | |
| 7 | Make the window narrow, like a phone | In the table, the date moves under the name. In the chart, the bar does | | | |

## 3. Tool callbacks: can a screen call the server?

| # | Do this | Expected | Claude web | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|
| 8 | Ask "Show me only the first page of our orders.", then click **Next** in the table | Page 2 opens. Write down if the app asked for permission | ok, pages 2 and 3 open | | ok, page 2 opens (50 orders on a page) |
| 9 | Then ask "Which customer is first on the page I am looking at?" | It names the first customer on page 2 | ok, on page 3: Faisal Super Store, SO-10113 | | ok, on page 2: Clifton Corner Store |
| 10 | In the form from test 4, order 2 Cooking Oil 1L and 1 Ghee 1kg, then click **Save order** once | "Order SO-... is saved", total 2,290. The first new order in each company is SO-10153 | ok, SO-10153 | | ok, SO-10154 (1 Ghee 1kg, total 1,050), saved by hand in the form. ChatGPT had saved SO-10153 itself, without the form |
| 11 | Then ask "Did my order get saved?" | It says yes, and does not create a second one | not tested yet: asked in another chat | | partly: no second order, but it named SO-10153, not SO-10154 from the form |

Test 10 saves a real order in the test company, so the next order gets the next number.

## 4. Error states: is a problem explained?

| # | Do this | Expected | Claude web | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|
| 12 | Ask "Show me orders from Moon Bakery." | "No orders match", not an empty box | ok | | ok |
| 13 | Ask "Open an order form for Moon Bakery." Add 1 Ghee 1kg and click **Save order** | Red text: not saved, no such customer. Pick a real name and it could be saved | | | |
| 14 | Open a form, leave the quantity empty and click **Save order** | The form points at the empty field, and nothing is sent | | | |

A lost connection is hard to cause on purpose in a real app. See it with `npm run preview:widgets`: choose **order-form** and **answer gets lost**.

## What can differ between the apps

From the official guides, read on 29 December 2026:

- **Border.** Claude shows a screen without a border on the web and with one on a phone, unless the server chooses ([Claude design guidelines](https://claude.com/docs/connectors/building/mcp-apps/design-guidelines)).
- **"Unverified".** Claude can show this mark on a connector you added yourself. It doesn't mean that something is broken ([Claude testing guide](https://claude.com/docs/connectors/building/testing)).
- **Permission.** Both apps can ask before a tool runs, and people can change when. In ChatGPT the choices are always, before changes, or only before important changes ([ChatGPT changelog](https://developers.openai.com/plugins/changelog)).
- **Old copies.** ChatGPT keeps a copy of a screen by its `ui://` address. After changing a live screen, raise the version in `src/widgets.ts` ([ChatGPT guide](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt)). Then deploy, **refresh the connector** and start a new chat, because the app also keeps the old list of tools, with the old address in it ([ChatGPT refresh steps](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt)). We found no official refresh steps for Claude, so disconnect and connect again there.
- **Long answers.** Claude moves a result of more than about 150,000 characters out of the chat, and the screen stays empty. Our pages stop at 50,000 ([Claude troubleshooting](https://claude.com/docs/connectors/building/mcp-apps/troubleshooting)).

Reported by developers, but not confirmed by OpenAI in what we read:

- **What the AI knows.** In ChatGPT, the note that a screen sends to the AI may not arrive ([one report](https://community.openai.com/t/ui-update-model-context-acks-but-follow-up-turns-use-stale-or-missing-app-context/1383304), [another, on phones](https://community.openai.com/t/ui-update-model-context-rejected-with-32601-method-not-found-on-chatgpt-mobile/1410032)). Tests 9 and 11 show whether that happens here.

## What I saw

Claude web, 29 December 2026:

- The connector is marked "Custom".
- Claude can't type or click in a form. When asked to, it opened a new form with the items filled in.
- Claude wrote "The order isn't saved yet" under a form that says it is saved. The server log explains it: the form opened at 22:38 and the order was saved at 22:56, so the text is older than the save. The app doesn't rewrite it.

ChatGPT, 29 December 2026:

- Asked to fill in the form and click Save, ChatGPT didn't use the form. It called `create_order` itself and showed its own summary. Claude opened a new, filled-in form instead and left the saving to the person.
- ChatGPT often adds its own cards and colours under our screen.
- The first table test was at 22:28, and the date fix went online at 23:09, so the table was tested again later.
- The form's **Save order** button works in ChatGPT, also in a form opened an hour earlier. As in Claude, the older text under it still says "No order has been saved yet".
- After the deploy, the date still showed twice at 23:41. The server log shows why: ChatGPT still asked for `orders-table-v1.html`, although the server now has version 2. Claude opened the table twice after the deploy without asking for the page at all. Both still had the old copy.
- Connecting again fixed it in Claude: at 23:49 it asked for version 2, and each date showed once. ChatGPT also asked for version 2 after connecting again, and each date shows once there too.
- Asked "Show me all our orders", ChatGPT called `list_orders` 4 times in about 6 seconds and left the last page on the screen. That page has no **Next** button, because the table started on the last page, and no way back. Nobody had clicked in the table.
- Then, asked which customer is first on the page, ChatGPT said Indus Traders. The first one on the screen was Clifton Corner Store. It had read all 4 pages, but it didn't know which one was on the screen.
- Asked the same question again at about 23:57, ChatGPT said Ravi Wholesale. That customer isn't first on any of the 4 pages. The server log shows no new table and no **Next** click before it, so this wasn't test 9. It does show that ChatGPT can guess when it doesn't know what is on the screen.
- In Claude, the first page came at 23:53:41, and two more calls to `list_orders` followed at 23:53:51 and 23:57:35. They fit two clicks on **Next**. Page 3 ends at SO-10094, which is order 60 in the database, as it should be with 20 on a page.
- Asked "Show me all our orders", Claude opened one page and left **Next** to the person. ChatGPT opened all 4 pages itself.
- Asked which customer is first on the page, Claude showed the step "Check the app on screen" and gave the right customer, order, date and total for page 3.
- Test 9 passed in ChatGPT at about midnight, after a real click on **Next**. It first answered Indus Traders, which is first on page 1. Asked again with page 2 open, it answered Clifton Corner Store, which is right. So the note that our table sends after a click did reach ChatGPT on the web. The wrong answers came when ChatGPT had opened the pages itself, because then our table sends no note.
- For Moon Bakery, Claude searched 3 times, also for "Moon" and "Baker", so 3 small "No orders match" screens are in the chat. ChatGPT searched once. Our message suggests a shorter part of the name, and Claude did that by itself.
- Test 11, first try, 30 December 2026. ChatGPT said yes, but named SO-10153, which it had created itself, and not SO-10154, which was saved with the form. It didn't look in the database: the server log shows no call. Claude was asked in a chat without the form, so it looked up the newest orders and found SO-10153. Neither app created an extra order: the database has 153 orders for Amna and 154 for Bilal, as before.
