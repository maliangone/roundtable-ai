import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const PORT = Number(process.env.PORT || 3847);
const URL = `http://127.0.0.1:${PORT}`;
const HEALTH_URL = `${URL}/api/health`;
const ROOT = resolve(import.meta.dir, "..");
const NO_OPEN = process.argv.includes("--no-open");
const DATA_DIR = join(ROOT, "data");
const LAUNCH_LOG = join(DATA_DIR, "launch.log");
const SERVER_LOG = join(DATA_DIR, "server.log");
const SERVER_ERR_LOG = join(DATA_DIR, "server.err.log");

mkdirSync(DATA_DIR, { recursive: true });
writeFileSync(LAUNCH_LOG, `[${new Date().toISOString()}] AI Forum launcher starting (port=${PORT}, noOpen=${NO_OPEN})\n`, "utf8");

function log(message: string, isError = false) {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    appendFileSync(LAUNCH_LOG, `${line}\n`, "utf8");
  } catch {
    // ignore log write errors
  }
  if (isError) {
    console.error(message);
  } else {
    console.log(message);
  }
}

function readTail(filePath: string, maxChars = 1200): string {
  try {
    if (!existsSync(filePath)) return "";
    const content = readFileSync(filePath, "utf8").trim();
    if (!content) return "";
    return content.length > maxChars ? content.slice(-maxChars) : content;
  } catch {
    return "";
  }
}

async function isHealthy(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await fetch(HEALTH_URL, { signal: controller.signal });
    if (!res.ok) return false;
    const json = (await res.json()) as { ok?: boolean };
    return json?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function openBrowser(target: string): Promise<boolean> {
  try {
    if (process.platform === "win32") {
      const sp = Bun.spawn(
        ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", "Start-Process -FilePath $env:AI_FORUM_URL"],
        {
          env: { ...process.env, AI_FORUM_URL: target },
          stdio: ["ignore", "ignore", "ignore"],
          windowsHide: true,
        }
      );
      const code = await sp.exited;
      if (code === 0) {
        log(`Opened browser via Start-Process: ${target}`);
        return true;
      }
      log(`Start-Process failed to open browser (exit ${code})`, true);

      const fallback = Bun.spawn(["rundll32.exe", "url.dll,FileProtocolHandler", target], {
        stdio: ["ignore", "ignore", "ignore"],
      });
      const fallbackCode = await fallback.exited;
      if (fallbackCode === 0) {
        log(`Opened browser via rundll32 fallback: ${target}`);
        return true;
      }
      log(`rundll32 fallback failed (exit ${fallbackCode})`, true);
      return false;
    }

    const cmd = process.platform === "darwin" ? ["open", target] : ["xdg-open", target];
    const proc = Bun.spawn(cmd, { stdio: ["ignore", "ignore", "pipe"] });
    const stderrPromise = new Response(proc.stderr).text();
    const code = await proc.exited;
    if (code === 0) {
      log(`Opened browser via ${cmd[0]}: ${target}`);
      return true;
    }
    const stderr = (await stderrPromise).trim();
    log(`${cmd[0]} failed (exit ${code})${stderr ? `: ${stderr}` : ""}`, true);
    return false;
  } catch (err) {
    log(`Browser launch error: ${err instanceof Error ? err.message : String(err)}`, true);
    return false;
  }
}

async function ensureBuilt() {
  const distIndex = join(ROOT, "dist", "index.html");
  if (existsSync(distIndex)) return;
  log("First run: building AI Forum UI...");
  const buildProc = Bun.spawn([process.execPath, "run", "build"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(buildProc.stdout).text(),
    new Response(buildProc.stderr).text(),
    buildProc.exited,
  ]);
  if (code !== 0) {
    const outTail = stdout.trim().slice(-1000);
    const errTail = stderr.trim().slice(-1000);
    if (outTail) log(`Build stdout:\n${outTail}`, true);
    if (errTail) log(`Build stderr:\n${errTail}`, true);
    throw new Error(`Build failed with exit code ${code}`);
  }
  log("Build completed successfully.");
}

async function main() {
  if (!(await isHealthy())) {
    await ensureBuilt();
    log(`Starting server via ${process.execPath} server/index.ts`);

    if (process.platform === "win32") {
      // Avoid piped stdio on Windows: Start-Process grandchildren can inherit pipe handles and block EOF.
      const spawnErrLog = join(DATA_DIR, "spawn.err.log");
      try {
        writeFileSync(spawnErrLog, "", "utf8");
      } catch {
        // ignore
      }
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "try { Start-Process -FilePath $env:AI_FORUM_BUN -ArgumentList @('server/index.ts') -WorkingDirectory $env:AI_FORUM_ROOT -WindowStyle Hidden -RedirectStandardOutput $env:AI_FORUM_OUT_LOG -RedirectStandardError $env:AI_FORUM_ERR_LOG | Out-Null } catch { $_ | Out-String | Set-Content -LiteralPath $env:AI_FORUM_SPAWN_ERR -Encoding UTF8; exit 1 }",
      ].join("; ");
      const sp = Bun.spawn(["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], {
        cwd: ROOT,
        env: {
          ...process.env,
          AI_FORUM_BUN: process.execPath,
          AI_FORUM_ROOT: ROOT,
          AI_FORUM_OUT_LOG: SERVER_LOG,
          AI_FORUM_ERR_LOG: SERVER_ERR_LOG,
          AI_FORUM_SPAWN_ERR: spawnErrLog,
        },
        stdio: ["ignore", "ignore", "ignore"],
        windowsHide: true,
      });
      const code = await sp.exited;
      if (code !== 0) {
        const stderr = readTail(spawnErrLog);
        log(`Failed to spawn server process (exit ${code})${stderr ? `: ${stderr}` : ""}`, true);
        process.exit(1);
      }
    } else {
      const logFd = openSync(SERVER_LOG, "a");
      const child = Bun.spawn([process.execPath, "server/index.ts"], {
        cwd: ROOT,
        stdio: ["ignore", logFd, logFd],
        detached: true,
      });
      child.unref();
    }

    let ready = false;
    for (let i = 0; i < 40; i++) {
      await Bun.sleep(350);
      if (await isHealthy()) {
        ready = true;
        break;
      }
    }
    if (!ready) {
      log(`AI Forum failed to start on ${URL} within timeout. Check ${SERVER_LOG} and ${SERVER_ERR_LOG}.`, true);
      const errTail = readTail(SERVER_ERR_LOG);
      if (errTail) log(`server.err.log tail:\n${errTail}`, true);
      process.exit(1);
    }
    log(`AI Forum started at ${URL}`);
  } else {
    log(`AI Forum is already running at ${URL}`);
  }

  if (!NO_OPEN) {
    await openBrowser(URL);
  }
}

try {
  await main();
} catch (err) {
  log(`Unexpected launcher error: ${err instanceof Error ? err.stack || err.message : String(err)}`, true);
  process.exit(1);
}

export {};
