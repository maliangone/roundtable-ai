import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

if (process.platform !== "win32") {
  console.log("Desktop shortcut creation script is for Windows.");
  process.exit(0);
}

const targetVbs = join(ROOT, "start-roundtable.vbs");

if (!existsSync(targetVbs)) {
  console.error(`Launcher not found: ${targetVbs}`);
  process.exit(1);
}

// Pass paths via environment variables so apostrophes/special chars in paths never break PowerShell (#20)
const ps = `
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = $ws.CreateShortcut((Join-Path $desktop 'Roundtable AI.lnk'))
$lnk.TargetPath = "$env:SystemRoot\\System32\\wscript.exe"
$lnk.Arguments = '"' + $env:AI_FORUM_TARGET_VBS + '"'
$lnk.WorkingDirectory = $env:AI_FORUM_WORK_DIR
$lnk.Description = 'Roundtable AI - Multi-Model Debate Studio'
$lnk.Save()
if (-not (Test-Path -LiteralPath $lnk.FullName)) { throw "Shortcut file was not created" }
Write-Output ("Created shortcut: " + $lnk.FullName)
`;

const proc = Bun.spawn(["powershell", "-NoProfile", "-Command", ps], {
  env: {
    ...process.env,
    AI_FORUM_TARGET_VBS: targetVbs,
    AI_FORUM_WORK_DIR: ROOT,
  },
  stdio: ["ignore", "inherit", "inherit"],
});
const code = await proc.exited;
if (code !== 0) process.exit(code);

export {};
