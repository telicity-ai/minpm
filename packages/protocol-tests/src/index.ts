import { readFile } from "node:fs/promises";

/**
 * 실제 npm 클라이언트가 보낸 요청/응답을 캡처한 fixture 디렉터리.
 * M0 protocol spike에서 채운다 (§4.1: 경로·Accept·본문은 통합 테스트에서 고정).
 */
export const FIXTURES_DIR = new URL("../fixtures/", import.meta.url);

export async function readJsonFixture<T = unknown>(relativePath: string): Promise<T> {
  const text = await readFile(new URL(relativePath, FIXTURES_DIR), "utf8");
  return JSON.parse(text) as T;
}
