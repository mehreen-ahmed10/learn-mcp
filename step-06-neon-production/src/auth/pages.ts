// The two pages a person sees while connecting this server to Claude or ChatGPT.
// They are plain HTML with a little JavaScript, served by the Worker itself: no framework.
//
// How they fit in the OAuth flow (book lesson 18.2):
//   1. The app sends the browser to /api/auth/oauth2/authorize. Better Auth signs the
//      request's details and redirects to /sign-in?<those details>&sig=...
//   2. /sign-in posts the email and password to Better Auth together with that signed
//      query (oauth_query). Better Auth checks the signature, signs the person in, and
//      answers with the next URL in the flow, usually /consent.
//   3. /consent shows which app is asking. Allow or Deny posts to /api/auth/oauth2/consent,
//      and Better Auth answers with the app's redirect URL, carrying the code or an error.
//
// Everything shown from the URL is set with textContent, never as HTML, so a crafted link
// can't inject markup into the page.

// The browser code both pages share: keep only the signed part of the page's query
// (sig, ba_param and the parameters ba_param lists), as Better Auth's own client does.
const SHARED_SCRIPT = `
function signedOAuthQuery() {
  const params = new URLSearchParams(location.search);
  if (!params.has("sig")) return undefined;
  const signed = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
  }
  return out.toString();
}
async function postToAuth(path, body) {
  const response = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ ...body, oauth_query: signedOAuthQuery() }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || "Something went wrong (" + response.status + ")");
  return data;
}
function showError(error) {
  const box = document.getElementById("error");
  box.textContent = error instanceof Error ? error.message : String(error);
  box.hidden = false;
}
`;

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  label { display: block; margin: .75rem 0 .25rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; font-size: 1rem; }
  button { margin-top: 1rem; padding: .6rem 1rem; font-size: 1rem; cursor: pointer; }
  #error { color: #b42318; background: #fef3f2; padding: .6rem; border-radius: .3rem; }
  .muted { color: #59636e; font-size: .9rem; } code { word-break: break-all; }
  @media (prefers-color-scheme: dark) { body { background: #0d1117; color: #e6edf3; } .muted { color: #9198a1; } }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
${body}
<p id="error" hidden></p>
<script>${SHARED_SCRIPT}${script}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Only our own inline script and style may run, and no other site may frame the page.
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom sales",
    `<h1>Sign in to Stockroom sales</h1>
<p class="muted">An AI app wants to connect to your company's sales data. Sign in first.</p>
<form id="sign-in">
  <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
  <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required minlength="8">
  <button type="submit">Sign in</button>
</form>
<h2>New here? Create an account</h2>
<form id="sign-up">
  <label for="new-name">Name</label><input id="new-name" autocomplete="name" required maxlength="100">
  <label for="new-email">Email</label><input id="new-email" type="email" autocomplete="email" required>
  <label for="new-password">Password (at least 8 characters)</label><input id="new-password" type="password" autocomplete="new-password" required minlength="8">
  <button type="submit">Create account</button>
</form>`,
    `
function continueFlow(data) {
  // Better Auth sends back the next step of the OAuth flow (usually the consent page).
  if (data.url) location.href = data.url;
  else document.body.innerHTML = "<h1>You're signed in.</h1><p>You can close this tab.</p>";
}
document.getElementById("sign-in").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    continueFlow(await postToAuth("/sign-in/email", {
      email: document.getElementById("email").value,
      password: document.getElementById("password").value,
    }));
  } catch (error) { showError(error); }
});
document.getElementById("sign-up").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    continueFlow(await postToAuth("/sign-up/email", {
      name: document.getElementById("new-name").value,
      email: document.getElementById("new-email").value,
      password: document.getElementById("new-password").value,
    }));
  } catch (error) { showError(error); }
});
`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access to your sales data?",
    `<h1>Allow access to your sales data?</h1>
<p>This app wants to read your Stockroom sales data:</p>
<p><code id="client"></code></p>
<p class="muted">It is asking for: <span id="scopes"></span></p>
<p class="muted">It will act as you, in your company, and see only your own company's sales.</p>
<button id="allow">Allow</button> <button id="deny">Deny</button>`,
    `
const params = new URLSearchParams(location.search);
document.getElementById("client").textContent = params.get("client_id") || "an unknown app";
document.getElementById("scopes").textContent = params.get("scope") || "(no scopes)";
async function answer(accept) {
  try {
    const data = await postToAuth("/oauth2/consent", { accept });
    if (data.url) location.href = data.url;
  } catch (error) { showError(error); }
}
document.getElementById("allow").addEventListener("click", () => answer(true));
document.getElementById("deny").addEventListener("click", () => answer(false));
`,
  );
}
