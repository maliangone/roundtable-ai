import { randomBytes } from "node:crypto";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { recoverStaleRunningDebates } from "./db.ts";

const PORT = Number(process.env.PORT || 3847);
const HOST = "127.0.0.1";
const DATA_DIR = join(process.cwd(), "data");
const TOKEN_FILE = join(DATA_DIR, "server.token");

const shutdownToken = randomBytes(24).toString("hex");
const app = createApp({ shutdownToken });

// Claim the listening port FIRST so a second accidental launch cannot corrupt live DB state (#19)
const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  fetch: app.fetch,
  idleTimeout: 120,
});

mkdirSync(DATA_DIR, { recursive: true });
writeFileSync(TOKEN_FILE, shutdownToken, { mode: 0o600 });

const cleanupToken = () => {
  try {
    unlinkSync(TOKEN_FILE);
  } catch {
    // ignore
  }
};
process.on("exit", cleanupToken);
process.on("SIGINT", () => {
  cleanupToken();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanupToken();
  process.exit(0);
});

const recovered = recoverStaleRunningDebates();
if (recovered.debatesRecovered > 0 || recovered.turnsRecovered > 0) {
  console.log(
    `Recovered stale state: ${recovered.debatesRecovered} debate(s), ${recovered.turnsRecovered} turn(s)`
  );
}

console.log(`🚀 AI Forum server listening on http://${HOST}:${server.port}`);
