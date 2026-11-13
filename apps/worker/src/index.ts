import { handleRequest } from "./app.ts";
import { reconcileStaging } from "./reconcile.ts";

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(reconcileStaging(env));
  },
} satisfies ExportedHandler<Env>;
