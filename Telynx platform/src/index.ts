import "dotenv/config";
import { parseEnv } from "./config/env.js";
import { createDeps } from "./deps.js";
import { recoverUnanswered } from "./domain/whatsapp.js";
import { errorMessage, logger } from "./lib/logger.js";
import { createApp } from "./server.js";

const CLEANUP_MS = 6 * 60 * 60 * 1000;

const env = parseEnv();
const deps = createDeps(env);

const server = createApp(deps).listen(env.PORT, () => {
  logger.info(`Telynx platform is running on port ${env.PORT}`, { dryRun: env.DRY_RUN, allowlist: env.ALLOWLIST_ENABLED });
  if (env.NODE_ENV !== "production") logger.info(`Widget demo: http://localhost:${env.PORT}/demo`);
  recoverUnanswered(deps).catch((err: unknown) =>
    logger.error("Waiting messages could not be recovered", { error: errorMessage(err) })
  );
});

const cleanup = setInterval(() => {
  deps.store.deleteExpiredFiles(new Date().toISOString()).catch((err: unknown) =>
    logger.error("Expired files could not be deleted", { error: errorMessage(err) })
  );
}, CLEANUP_MS);
cleanup.unref();

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
