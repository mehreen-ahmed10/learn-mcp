// Better Auth: the sign-in server for this MCP server.
//
// It is a factory, not a ready-made instance, so the same settings serve both the Worker
// (src/index.ts passes the D1 binding) and Better Auth's CLI (auth.cli.ts passes a local
// SQLite file so `npx auth generate` can work out the tables). Nothing here imports
// cloudflare:workers, which only exists inside the Workers runtime.
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import type { BetterAuthOptions } from "better-auth";
import { safeFetchClientMetadata } from "./safe-fetch";

export interface AuthSettings {
  /** Where Better Auth keeps its tables: the AUTH_DB D1 binding in the Worker. */
  database: BetterAuthOptions["database"];
  /** The server's public origin, e.g. https://learn-mcp-step-07.<subdomain>.workers.dev */
  baseURL: string;
  /** Signs cookies and the OAuth state. A secret, never committed. */
  secret: string;
  /** The IDs of the companies a user is in now, the one they joined first at the start. */
  companiesOf: (userId: string) => Promise<string[]>;
  /** Runs once for every company created, however it was created. */
  onNewCompany: (orgId: string) => Promise<void>;
}

// The scopes an app may ask for. These are the standard sign-in scopes; this step's tools
// don't need finer-grained scopes yet (book lesson 18.7 shows when to add them).
const SCOPES = ["openid", "profile", "email", "offline_access"];

// The placeholder in .dev.vars.example. Copying that file without changing it must fail.
const PLACEHOLDER_SECRET = "replace-with-a-random-32-byte-secret";

// Refuse to start with a missing, short or placeholder secret. Anyone who knows the secret
// can forge sign-in cookies, so a guessable one is worse than an error. A 32-byte random
// secret in base64 is 44 characters.
function assertStrongSecret(secret: string | undefined): void {
  if (!secret || secret === PLACEHOLDER_SECRET || secret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET is missing, too short or still the placeholder. Generate one (see .dev.vars.example) and set it in .dev.vars, or with cf workers secrets update for the live Worker.",
    );
  }
}

export function createAuth(settings: AuthSettings) {
  assertStrongSecret(settings.secret);

  // The MCP endpoint is the protected resource. Every token is issued for exactly this
  // URL (its audience), so a token made for another server is useless here.
  const mcpResource = new URL("/mcp", settings.baseURL).toString();

  const auth = betterAuth({
    database: settings.database,
    baseURL: settings.baseURL,
    secret: settings.secret,

    // Your choice in the plan: people sign in with an email and a password.
    emailAndPassword: { enabled: true },

    // The jwt() plugin has its own /token route for session JWTs. MCP clients must use
    // the OAuth token endpoint instead, so this one is switched off.
    disabledPaths: ["/token"],

    plugins: [
      // Signs the access tokens and publishes the public keys at /api/auth/jwks, so the
      // /mcp endpoint can check a token's signature without a database lookup.
      jwt({ disableSettingJwtHeader: true }),

      // The OAuth server for MCP (it is Better Auth's oauthProvider, set up for MCP, so we
      // don't add oauthProvider() as well).
      mcp({
        resource: mcpResource,
        // Our own pages, served by the Worker (src/auth/pages.ts).
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: SCOPES,

        // Your choice in the plan: keep Dynamic Client Registration as a fallback for
        // apps that don't publish a Client ID Metadata Document yet. The 2026-07-28 spec
        // deprecates it but still allows it. Registration is open (no sign-in needed),
        // which is how MCP clients use it; the user still signs in and consents.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: SCOPES,

        // Which company is this connection for? Someone in several companies picks one on
        // /choose-company, every time they connect. The page makes it the session's active
        // company. Better Auth then asks for a "reference" for the consent: we give it that
        // company, so the consent, and every token from it, belongs to that company only.
        postLogin: {
          page: "/choose-company",
          shouldRedirect: async ({ session, user, isContinuation }) => {
            const companies = await settings.companiesOf(user.id);
            if (companies.length < 2) return false; // nothing to choose
            // isContinuation means the page has answered. Still check that a company of theirs
            // is active, because the page's word is only a claim from a browser.
            return !isContinuation || !companies.includes(String(session.activeOrganizationId));
          },
          consentReferenceId: async ({ session, user }) => {
            const companies = await settings.companiesOf(user.id);
            const active = companies.find((id) => id === session.activeOrganizationId);
            if (active) return active;
            // Right after a sign-up the session has no active company yet: Better Auth creates
            // the personal company just after the session. With one company, that's the one.
            if (companies.length === 1) return companies[0]!;
            throw new Error("No company is chosen for this connection. Connect again.");
          },
        },

        // Puts that company into every access token as org_id. The /mcp endpoint reads
        // the company only from here, never from a tool argument.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),

      // Client ID Metadata Documents: the app's client_id is a URL to a JSON file that
      // describes it, which our server fetches (with the safe fetch) instead of keeping
      // a registration. This is what the 2026-07-28 spec prefers.
      cimd({
        fetchClientMetadataResource: safeFetchClientMetadata,
        metadataProfile: "mcp-2026-07-28",
      }),

      // Companies (tenants), members and roles. The creator of a company is its admin;
      // people added later default to member.
      organization({
        creatorRole: "admin",
        // An invitation link alone proves nothing: it may have been forwarded. The person must be
        // signed in with the invited address, and that address must be verified. This server
        // sends no email, so only the operator can verify one (npm run user:verify).
        requireEmailVerificationOnInvitation: true,
        organizationHooks: {
          afterCreateOrganization: ({ organization: company }) => settings.onNewCompany(company.id),
        },
      }),
    ],

    databaseHooks: {
      user: {
        create: {
          // First sign-up: give the new user a personal company, with them as admin.
          after: async (user) => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                // Slugs must be unique; the user id already is.
                slug: `personal-${user.id}`.toLowerCase(),
                // Server-side call with no session: Better Auth uses this user as creator.
                userId: user.id,
              },
            });
          },
        },
      },
      session: {
        create: {
          // Every sign-in starts in the user's first company. Someone with several picks one
          // on /choose-company before an app is connected.
          before: async (session) => {
            const [first = null] = await settings.companiesOf(session.userId);
            return { data: { ...session, activeOrganizationId: first } };
          },
        },
      },
    },
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
/** Better Auth's own way to read and write its tables. */
export type AuthAdapter = Awaited<Auth["$context"]>["adapter"];
