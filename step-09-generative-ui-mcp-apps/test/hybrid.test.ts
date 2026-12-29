import { describe, expect, it } from "vitest";
import { hybrid, type FoundProduct } from "../src/search";

// The merge of search by meaning and search by words (src/search.ts), on made-up lists.

const product = (name: string, similarity: number): FoundProduct => ({ name, category: "Any", description: "Any.", similarity });
const names = (list: FoundProduct[]) => list.map((p) => p.name);
const [soap, oil, tea, salt] = [product("Soap", 0.7), product("Oil", 0.6), product("Tea", 0.4), product("Salt", 0.3)];

describe("hybrid", () => {
  it("puts a product that is in both lists first", () => {
    expect(names(hybrid([soap, oil], [oil], 0.5, 5))).toEqual(["Oil", "Soap"]);
  });
  it("keeps a match by words below the threshold, and drops a match by meaning there", () => {
    expect(names(hybrid([soap, tea], [salt], 0.5, 5))).toEqual(["Soap", "Salt"]);
  });
  it("finds nothing when neither list has anything close", () => {
    expect(hybrid([tea, salt], [], 0.5, 5)).toEqual([]);
  });
  it("shows each product once, and no more than the limit", () => {
    expect(names(hybrid([soap, oil], [soap, oil, tea], 0.5, 2))).toEqual(["Soap", "Oil"]);
  });
});
