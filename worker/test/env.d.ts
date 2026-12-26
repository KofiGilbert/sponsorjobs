// Types for the bindings the tests see through `cloudflare:workers`.
import type { D1Migration } from "cloudflare:test";
import type { Env as WorkerEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_SEARCH_MIGRATIONS: D1Migration[];
      TEST_CAREER_SITES: string[];
      TEST_CHAT_TOOLS: string[];
    }
  }
}
