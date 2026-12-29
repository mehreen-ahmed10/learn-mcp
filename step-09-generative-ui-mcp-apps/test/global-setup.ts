// Runs in Node.js once per test run. vitest.config.ts made a Neon branch for this run;
// the function returned here deletes it when every test has finished, pass or fail.
import { deleteTestBranch, readSettings } from "./neon-test-branch.ts";

export default function setup() {
  return async () => {
    const branchId = process.env.TEST_NEON_BRANCH_ID;
    const settings = readSettings();
    if (branchId && settings) await deleteTestBranch(settings, branchId);
  };
}
