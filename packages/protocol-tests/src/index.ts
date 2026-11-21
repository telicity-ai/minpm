import { readFile } from "node:fs/promises";

/**
 * Fixture directory of requests and responses captured from a real npm client.
 * Filled in during the M0 protocol spike (§4.1: path, Accept, and body are fixed in integration tests).
 */
export const FIXTURES_DIR = new URL("../fixtures/", import.meta.url);

export async function readJsonFixture<T = unknown>(relativePath: string): Promise<T> {
  const text = await readFile(new URL(relativePath, FIXTURES_DIR), "utf8");
  return JSON.parse(text) as T;
}
