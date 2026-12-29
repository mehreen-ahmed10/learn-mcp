// Marks a person's email address as verified, so they can accept an invitation. Only you, the
// platform operator, can do this. No tool can.
//
//   npm run user:verify -- <email>      the live server
//
// This server sends no email, so it can't check by itself that an account's address belongs to
// the person using it. Anyone can sign up with anyone's address. So before you run this, ask the
// person, in a way you trust (in person or by phone), whether this account is theirs. If it
// isn't, whoever made it could accept their invitations.

import { signInDatabase } from "./sign-in-database.ts";

try {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email?.includes("@")) throw new Error("Usage: npm run user:verify -- <email>");
  const { results } = signInDatabase('UPDATE "user" SET emailVerified = 1 WHERE email = ? RETURNING email', [email]);
  if (results.length !== 1) throw new Error(`Nobody has signed up with ${email} on the live server yet. They must create their account first.`);
  console.log(`${email} is verified. They can accept an invitation now.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
