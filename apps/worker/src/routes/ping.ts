import { jsonResponse } from "../http.ts";

/** `npm ping` only checks for 200 and a JSON body. */
export function ping(): Response {
  return jsonResponse({});
}
