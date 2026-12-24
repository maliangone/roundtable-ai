import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const PORT = Number(process.env.PORT || 3847);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const ROOT = resolve(import.meta.dir, "..");
const TOKEN_FILE = join(ROOT, "data", "server.token");

async function isAlive(): Promise<boolean> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 800);
  try {
    const res = await fetch(`${BASE_URL}/api/health`, { signal: c.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

if (!(await isAlive())) {
  console.log("AI Forum is not running.");
  process.exit(0);
}

const headers: Record<string, string> = {};
if (existsSync(TOKEN_FILE)) {
  const tok = readFileSync(TOKEN_FILE, "utf8").trim();
  if (tok) headers["X-AI-Forum-Token"] = tok;
}

try {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  const res = await fetch(`${BASE_URL}/api/system/shutdown`, {
    method: "POST",
    headers,
    signal: controller.signal,
  });
  clearTimeout(timer);
  if (!res.ok) {
    console.error(`Failed to stop AI Forum: HTTP ${res.status}`);
    process.exit(1);
  }
} catch (err) {
  console.error("Failed to send shutdown request:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}

for (let i = 0; i < 15; i++) {
  await Bun.sleep(200);
  if (!(await isAlive())) {
    console.log("AI Forum stopped cleanly.");
    process.exit(0);
  }
}

console.error("AI Forum is still running after shutdown request.");
process.exit(1);

export {};
