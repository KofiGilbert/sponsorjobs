// Tests run inside the real Workers runtime (workerd via Miniflare) against a local D1, with the
// same migrations the deploy applies. No Cloudflare account and no network are involved.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(fileURLToPath(new URL("./migrations", import.meta.url)));
  const searchMigrations = await readD1Migrations(fileURLToPath(new URL("./migrations-search", import.meta.url)));
  // The career-site lane's allowlist, so test/botauth.test.ts can check src/applysites.ts keeps in step.
  const careerSites = Object.keys(JSON.parse(readFileSync(new URL("../config/careersites.json", import.meta.url), "utf8")).sites);
  // The resume chat's tool names, so test/broker.test.ts can check src/tools.ts RESUME_CHAT_TOOLS keeps in step.
  const chatAgent = readFileSync(new URL("../agent/resume_chat.py", import.meta.url), "utf8");
  const chatTools = [...chatAgent.matchAll(/^ {4}Tool\("([a-z_]+)"/gm)].map((m) => m[1]);
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // A dummy key so the Worker believes a model is configured; every call to Anthropic
          // is stubbed in the tests, so this value never leaves the test runtime.
          // INVITE_ONLY "0": wrangler.jsonc ships it on, but most tests make new accounts freely; the
          // invite tests (test/testers.test.ts) turn it on per call.
          bindings: { TEST_MIGRATIONS: migrations, TEST_SEARCH_MIGRATIONS: searchMigrations, TEST_CAREER_SITES: careerSites, TEST_CHAT_TOOLS: chatTools, ANTHROPIC_API_KEY: "sk-test-not-real",
                      INVITE_ONLY: "0" },
          // The search database and its rate limits are not in wrangler.jsonc until go-live
          // (docs/server-search-plan.md); the tests bind their own. The feed bucket comes from
          // wrangler.jsonc (a local, empty test bucket); its rate limits are repeated here.
          d1Databases: { SEARCH_DB: "sponsorjobs-search-test" },
          // The private crash-dump bucket (src/crashes.ts) is not in wrangler.jsonc until it is made;
          // the tests bind a local one.
          r2Buckets: { CRASH_BUCKET: "sponsorjobs-crash-test" },
          ratelimits: {
            SEARCH_ACCOUNT_LIMITER: { namespace_id: "7101", simple: { limit: 60, period: 60 } },
            SEARCH_IP_LIMITER: { namespace_id: "7102", simple: { limit: 300, period: 60 } },
            FEED_ACCOUNT_LIMITER: { namespace_id: "7103", simple: { limit: 120, period: 60 } },
            FEED_IP_LIMITER: { namespace_id: "7104", simple: { limit: 600, period: 60 } },
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
