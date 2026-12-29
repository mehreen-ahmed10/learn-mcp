// The pages a person sees while connecting this server to Claude or ChatGPT, and the one an
// invitation link opens.
// They are plain HTML with a little JavaScript, served by the Worker itself: no framework.
//
// How they fit in the OAuth flow (book lesson 18.2):
//   1. The app sends the browser to /api/auth/oauth2/authorize. Better Auth signs the
//      request's details and redirects to /sign-in?<those details>&sig=...
//   2. /sign-in posts the email and password to Better Auth together with that signed
//      query (oauth_query). Better Auth checks the signature, signs the person in, and
//      answers with the next URL in the flow, usually /consent.
//      Someone in several companies goes to /choose-company first.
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
async function getFromAuth(path) {
  const response = await fetch("/api/auth" + path, { headers: { Accept: "application/json" }, credentials: "same-origin" });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data && data.message) || "Something went wrong (" + response.status + ")");
  return data;
}
// The signed query tells Better Auth to go on with the OAuth flow. inFlow = false leaves it out.
async function postToAuth(path, body, inFlow = true) {
  const response = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(inFlow ? { ...body, oauth_query: signedOAuthQuery() } : body),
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

// The two forms on /sign-in, and on /accept-invitation for someone who isn't signed in yet.
const SIGN_IN_FORMS = `<form id="sign-in">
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
</form>`;
// Calls signedIn(data) once Better Auth has accepted the email and password.
const SIGN_IN_SCRIPT = `
document.getElementById("sign-in").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    signedIn(await postToAuth("/sign-in/email", {
      email: document.getElementById("email").value,
      password: document.getElementById("password").value,
    }));
  } catch (error) { showError(error); }
});
document.getElementById("sign-up").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    signedIn(await postToAuth("/sign-up/email", {
      name: document.getElementById("new-name").value,
      email: document.getElementById("new-email").value,
      password: document.getElementById("new-password").value,
    }));
  } catch (error) { showError(error); }
});`;

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom sales",
    `<h1>Sign in to Stockroom sales</h1>
<p class="muted">An AI app wants to connect to your company's sales data. Sign in first.</p>
${SIGN_IN_FORMS}`,
    `
function signedIn(data) {
  // Better Auth sends back the next step of the OAuth flow (usually the consent page).
  if (data.url) location.href = data.url;
  else document.body.innerHTML = "<h1>You're signed in.</h1><p>You can close this tab.</p>";
}
${SIGN_IN_SCRIPT}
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
<p>Company: <strong id="company">your company</strong></p>
<p class="muted">It will act as you, in this company only. It can't reach any other company you belong to.</p>
<button id="allow">Allow</button> <button id="deny">Deny</button>`,
    `
const params = new URLSearchParams(location.search);
document.getElementById("client").textContent = params.get("client_id") || "an unknown app";
document.getElementById("scopes").textContent = params.get("scope") || "(no scopes)";
// Show which company the app will get, so a wrong choice is noticed before Allow.
(async () => {
  const [session, companies] = await Promise.all([getFromAuth("/get-session"), getFromAuth("/organization/list")]);
  const active = companies.find((company) => company.id === session.session.activeOrganizationId) || (companies.length === 1 && companies[0]);
  if (active) document.getElementById("company").textContent = active.name;
})().catch(showError);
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

export function chooseCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Which company is this for?</h1>
<p class="muted">You belong to more than one. The app will work in the one you choose, and only there. To use another one later, connect the app again.</p>
<div id="companies"></div>`,
    `
async function choose(company) {
  try {
    // Two calls, on purpose. Setting the company also renews the session cookie, and Better Auth
    // takes a new cookie plus the signed query as a fresh sign-in, which would send the person
    // back to this page, for ever. So the first call leaves the signed query out.
    await postToAuth("/organization/set-active", { organizationId: company.id }, false);
    const data = await postToAuth("/oauth2/continue", { postLogin: true });
    if (!data.url) throw new Error("The connection couldn't continue. Go back to your AI app and connect again.");
    location.href = data.url;
  } catch (error) { showError(error); }
}
getFromAuth("/organization/list").then((companies) => {
  for (const company of companies) {
    const button = document.createElement("button");
    button.textContent = company.name;
    button.style.display = "block";
    button.addEventListener("click", () => choose(company));
    document.getElementById("companies").append(button);
  }
}).catch(showError);
`,
  );
}

export function acceptInvitationPage(): Response {
  return page(
    "Join a company",
    `<h1>You're invited</h1>
<section id="signed-out" hidden>
<p class="muted">Sign in, or create an account, with the email address that was invited.</p>
${SIGN_IN_FORMS}
</section>
<section id="signed-in" hidden>
<p class="muted">You are signed in as <span id="me"></span>. <button id="sign-out">Use another account</button></p>
<div id="offer" hidden>
<p>Join <strong id="company"></strong> as <span id="role"></span>? <span id="inviter"></span> invited you.</p>
<button id="accept">Join</button>
</div>
</section>
<p id="joined" hidden></p>`,
    `
const show = (id, visible = true) => { document.getElementById(id).hidden = !visible; };
const id = new URLSearchParams(location.search).get("id") || "";
function signedIn() { location.reload(); }
${SIGN_IN_SCRIPT}
async function start() {
  const session = await getFromAuth("/get-session");
  if (!session) return show("signed-out");
  document.getElementById("me").textContent = session.user.email;
  show("signed-in");
  if (!session.user.emailVerified) {
    throw new Error("This email address isn't verified yet, and this server can't send you an email to do it. Ask Stockroom's operator to verify it, then open this link again.");
  }
  // Better Auth answers only if this account's email address is the invited one.
  const invitation = await getFromAuth("/organization/get-invitation?id=" + encodeURIComponent(id));
  document.getElementById("company").textContent = invitation.organizationName;
  document.getElementById("role").textContent = invitation.role === "admin" ? "an admin" : "a member";
  document.getElementById("inviter").textContent = invitation.inviterEmail;
  show("offer");
}
document.getElementById("accept").addEventListener("click", async () => {
  try {
    await postToAuth("/organization/accept-invitation", { invitationId: id }, false);
    show("signed-in", false);
    document.getElementById("joined").textContent = "You've joined " + document.getElementById("company").textContent + ". In your AI app, connect this server (or disconnect it and connect again) and choose this company.";
    show("joined");
  } catch (error) { showError(error); }
});
document.getElementById("sign-out").addEventListener("click", async () => {
  try { await postToAuth("/sign-out", {}, false); location.reload(); } catch (error) { showError(error); }
});
start().catch(showError);
`,
  );
}
