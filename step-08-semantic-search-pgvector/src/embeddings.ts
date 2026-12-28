// EMBEDDINGS: turning a text into 1,024 numbers, placed so that texts with a similar meaning get
// similar numbers (book lesson 19.13).
//
// THE ONE RULE: a question and the passages it searches must be embedded by the same model. Each
// model puts meanings in places of its own, like two maps with different grids: "C4" on one says
// nothing about "C4" on the other. Comparing two models' numbers gives no error, only nonsense
// that looks like an answer. So every stored embedding keeps its model's name, and a search
// looks only at rows made by the model it is using.
//
// This file needs neither the Worker nor Node, so both use it: the server through src/embed.ts,
// and npm run embed through scripts/embed.ts.

import { z } from "zod";

/** Must match vector(1024) in migration 0009. */
export const DIMENSIONS = 1024;

export interface Embedder {
  /** Stored beside every embedding it makes. */
  model: string;
  /**
   * The lowest similarity a search accepts, from 0 to 1. Below it, the search says it found nothing.
   * It belongs to the model, because each model has a scale of its own.
   */
  minSimilarity: number;
  /** One embedding for each text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

// Workers AI takes a list of texts at a time. Small lists keep each call quick.
const BATCH = 50;

const reply = z.object({ data: z.array(z.array(z.number())) });

/**
 * Checks what a model sent back, and stops if anything is off. A wrong embedding is worse than
 * none: it would be stored, and every search after it would be quietly wrong.
 */
export function checkVectors(vectors: number[][], expected: number, model: string): number[][] {
  if (vectors.length !== expected) throw new Error(`${model} returned ${vectors.length} embeddings for ${expected} texts.`);
  for (const vector of vectors) {
    if (vector.length !== DIMENSIONS) throw new Error(`${model} returned an embedding of ${vector.length} numbers, not ${DIMENSIONS}.`);
    if (!vector.every(Number.isFinite)) throw new Error(`${model} returned an embedding with something that isn't a number.`);
    // All zeros points nowhere, so it has no distance to anything.
    if (vector.every((n) => n === 0)) throw new Error(`${model} returned an embedding of only zeros.`);
  }
  return vectors;
}

export const WORKERS_AI_MODEL = "@cf/baai/bge-m3";

/** The real model. `run` is how to reach it: the AI binding in the Worker, the REST API on your computer. */
export function workersAiEmbedder(run: (model: typeof WORKERS_AI_MODEL, input: { text: string[] }) => Promise<unknown>): Embedder {
  return {
    model: WORKERS_AI_MODEL,
    // Chosen with npm run eval:retrieval: 0.5 let "Do we deliver on Sundays?" through (0.54), and 0.56
    // loses the rule about returning drinks (0.558). Measure again before you change it.
    minSimilarity: 0.55,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        const answer = reply.safeParse(await run(WORKERS_AI_MODEL, { text: batch }));
        if (!answer.success) throw new Error(`${WORKERS_AI_MODEL} returned something that isn't a list of embeddings.`);
        vectors.push(...checkVectors(answer.data.data, batch.length, WORKERS_AI_MODEL));
      }
      return vectors;
    },
  };
}

// ---------- the test embedder ----------
//
// It is not a model. It counts words, and a short list says which words mean the same. The same
// text always gets the same numbers, with no network and no cost, so tests can rely on it. It
// shows that the search is wired up correctly: the right company, the citation, the threshold.
// It can't show how good a real model is: npm run eval:retrieval without EMBEDDER=test does. Some of the
// words below are there so that it can answer that question set, which lets CI notice a change.

const SAME_MEANING: Record<string, string[]> = {
  discount: ["discount", "discounts", "rebate", "cheaper", "off", "reduction"],
  return: ["return", "returns", "returned", "refund", "refunds", "refunded", "back"],
  open: ["open", "opened", "unsealed"],
  damaged: ["damaged", "broken", "spoiled", "faulty", "torn"],
  pay: ["pay", "pays", "paid", "payment", "payments", "invoice", "invoices", "bill", "bills", "settle"],
  credit: ["credit", "owe", "owes", "owed", "unpaid"],
  late: ["late", "overdue"],
  new: ["new", "first"],
  approve: ["approve", "approves", "approval", "approved", "permission", "yes"],
  customer: ["customer", "customers", "buyer", "buyers", "client", "clients", "shop", "shops"],
  order: ["order", "orders", "ordered", "purchase"],
  wash: ["wash", "washing", "clean", "cleaning", "soap", "detergent", "dishes", "plates"],
  drink: ["drink", "drinks", "tea", "juice", "carton", "beverage"],
};
const meaningOf = new Map(Object.entries(SAME_MEANING).flatMap(([meaning, words]) => words.map((word) => [word, meaning] as const)));

// Words in almost every sentence, which would make any two texts look alike.
const COMMON = new Set("a an and any anything are as at be before by can do does for from get gets give given has have how i if in is it its may me must my no not of on or our say someone something than that the their them then there they this to up us was we what when which who will with without you your".split(" "));

/** A place from 0 to 1,023 for a word: always the same one (the FNV-1a hash). */
function placeOf(word: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 0x01000193) >>> 0;
  return hash % DIMENSIONS;
}

const TEST_MODEL = "test-words-v1";

export const testEmbedder: Embedder = {
  model: TEST_MODEL,
  minSimilarity: 0.3,
  async embed(texts) {
    const vectors = texts.map((text) => {
      const vector = new Array<number>(DIMENSIONS).fill(0);
      const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !COMMON.has(word));
      // A text with no word left still needs a direction: one that no word is likely to share.
      for (const word of words.length ? words : ["(nothing)"]) vector[placeOf(meaningOf.get(word) ?? word)]! += 1;
      return vector;
    });
    return checkVectors(vectors, texts.length, TEST_MODEL);
  },
};

/** Picks the embedder by the value of EMBEDDER. An unknown name is an error, never a guess. */
export function chooseEmbedder(name: string | undefined, real: () => Embedder): Embedder {
  if (name === "workers-ai") return real();
  if (name === "test") return testEmbedder;
  throw new Error(`EMBEDDER must be workers-ai or test, not ${name ?? "empty"}.`);
}

/** An embedding as pgvector reads it, for a $1::vector parameter: [0.12,-0.03,...]. */
export const toVector = (embedding: number[]): string => JSON.stringify(embedding);
