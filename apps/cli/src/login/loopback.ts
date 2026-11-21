import { createServer } from "node:http";

/**
 * Temporary server that receives an RFC 8252 loopback redirect (ADR-06 §3). Binds only to an ephemeral port on `127.0.0.1`.
 * Finishes after one `GET /?code=…&state=…` or `GET /?error=…&state=…`.
 * A request with a different state is rejected and the server keeps waiting (stops another process on the same machine from interrupting).
 */
export interface LoopbackServer {
  /** `http://127.0.0.1:<port>/` */
  redirectUri: string;
  /** Callback query. Throws if it does not arrive in time. */
  waitForCallback(timeoutMs: number): Promise<URLSearchParams>;
  close(): void;
}

const DONE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>minpm login</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1rem">
<h1>You can close this tab</h1><p>Return to the terminal to finish <code>minpm login</code>.</p></body></html>`;

export async function startLoopback(expectedState: string): Promise<LoopbackServer> {
  let settle: ((params: URLSearchParams) => void) | undefined;
  const received = new Promise<URLSearchParams>((resolve) => {
    settle = resolve;
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
    if (req.method !== "GET" || url.pathname !== "/") {
      res.writeHead(404, headers).end();
      return;
    }
    if (url.searchParams.get("state") !== expectedState) {
      res.writeHead(400, { ...headers, "content-type": "text/plain; charset=utf-8" }).end("state mismatch");
      return;
    }
    res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" }).end(DONE_PAGE);
    settle?.(url.searchParams);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("loopback server has no port");
  }

  return {
    redirectUri: `http://127.0.0.1:${address.port}/`,
    waitForCallback(timeoutMs) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      });
      return Promise.race([received, timeout]).finally(() => clearTimeout(timer));
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
