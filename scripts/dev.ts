// Spawns both backend (Hono + Bun) and frontend (Vite) cleanly on Windows/macOS/Linux.
const server = Bun.spawn(["bun", "--watch", "server/index.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

const web = Bun.spawn(["bun", "x", "vite"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

let exiting = false;
function shutdown() {
  if (exiting) return;
  exiting = true;
  try {
    server.kill();
  } catch {}
  try {
    web.kill();
  } catch {}
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await Promise.race([server.exited, web.exited]);
shutdown();

export {};
