import { jsonResponse } from "../http.ts";

/** `npm ping`은 200과 JSON 본문만 확인한다. */
export function ping(): Response {
  return jsonResponse({});
}
