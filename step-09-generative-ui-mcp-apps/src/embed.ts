import { env } from "cloudflare:workers";
import { chooseEmbedder, workersAiEmbedder, type Embedder } from "./embeddings";

/** The server's embedder: Workers AI through the AI binding, or the test embedder in tests. */
export const embedder = (): Embedder => chooseEmbedder(env.EMBEDDER, () => workersAiEmbedder((model, input) => env.AI.run(model, input)));

/**
 * One embedding for each text, each of exactly 1,024 numbers, or an error. It calls the model over
 * the network, so call it BEFORE forTenant: a transaction left open while we wait would keep a
 * database connection from everyone else.
 */
export const embed = (texts: string[]): Promise<number[][]> => embedder().embed(texts);
