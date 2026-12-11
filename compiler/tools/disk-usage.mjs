#!/usr/bin/env node
// Reports and prunes the disk this checkout's builds and runs use: the Cargo target
// directories (`CARGO_TARGET_DIR` and the repository's own `target/`) and `generated/` here
// and in the sibling LevelSpec checkout. Everything it removes can be rebuilt.
//
//   node tools/disk-usage.mjs                    report sizes
//   node tools/disk-usage.mjs --prune            remove Cargo builds and incremental
//                                                caches untouched for --days (default 3)
//   node tools/disk-usage.mjs --prune --generated --days 7
//                                                also remove generated/<run> directories
//                                                untouched for that long
//   --dry-run                                    list what --prune would remove
//   node tools/disk-usage.mjs --processes [--kill] [--hours N]
//                                                list (or stop, with their child processes)
//                                                dev servers, previews and builds launched
//                                                from the code folder beside this checkout
//                                                that have run for over --hours (default 12)
//
// Cargo keeps one directory per package and configuration hash under `<profile>/build/<pkg>/`
// and never deletes the ones a changed feature set, flag or toolchain leaves behind; each
// engine test binary is hundreds of megabytes, so they pile up quickly.
import { execFileSync } from "node:child_process";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);

if (args.includes("--processes")) {
  const hoursIndex = args.indexOf("--hours");
  const hours = hoursIndex >= 0 ? Number(args[hoursIndex + 1]) : 12;
  if (!Number.isFinite(hours) || hours < 0) throw new Error("--hours takes a number of hours.");
  if (process.platform !== "win32") throw new Error("--processes reads Windows process records.");
  // Processes whose command line names the code folder: servers, previews, bakes and test
  // runs of this checkout and its siblings, but not editors, browsers or other agents' tools.
  const codeRoot = resolve(root, "..").toLowerCase();
  const query = "Get-CimInstance Win32_Process | Where-Object { $_.Name -match " +
    "'^(node|superspec.*|cargo|rustc|chrome-headless-shell)\\.exe$' } | ForEach-Object { " +
    "[pscustomobject]@{ id = $_.ProcessId; parent = $_.ParentProcessId; name = $_.Name; " +
    "started = $_.CreationDate.ToString('o'); command = $_.CommandLine } } | ConvertTo-Json";
  const listed = JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", query],
    { encoding: "utf8", maxBuffer: 64 << 20 }) || "[]");
  const all = Array.isArray(listed) ? listed : [listed];
  // A script started by a relative path (`node prototype/serve.mjs`) names no folder; count it
  // when a project in the code folder has that script.
  const projects = entries(codeRoot).filter((e) => e.isDirectory()).map((e) => join(codeRoot, e.name));
  const relativeScript = (command) => {
    const script = command.split(/\s+/).map((a) => a.replace(/"/g, ""))
      .find((a) => /\.(mjs|cjs|js|ts)$/.test(a) && !/^[a-z]:|^[\\/]/i.test(a));
    return script !== undefined && projects.some((project) => {
      try {
        return statSync(join(project, script)).isFile();
      } catch {
        return false;
      }
    });
  };
  const ours = all.filter((p) => p.command
    && (p.command.toLowerCase().includes(codeRoot) || relativeScript(p.command)));
  const ids = new Set(ours.map((p) => p.id));
  const old = ours.filter((p) => Date.now() - Date.parse(p.started) > hours * 3_600_000
    // A launcher's child goes with its parent.
    && !ids.has(p.parent) && p.id !== process.pid);
  for (const p of old) {
    const age = ((Date.now() - Date.parse(p.started)) / 3_600_000).toFixed(0);
    console.log(`${String(p.id).padStart(6)}  ${age.padStart(4)} h  ${p.command.slice(0, 140)}`);
    if (args.includes("--kill")) {
      try {
        execFileSync("taskkill", ["/PID", String(p.id), "/T", "/F"], { stdio: "ignore" });
      } catch {
        console.log(`        could not stop ${p.id}`);
      }
    }
  }
  console.log(`${old.length} process trees older than ${hours} h` +
    (args.includes("--kill") ? " stopped." : " (add --kill to stop them)."));
  process.exit(0);
}

const prune = args.includes("--prune");
const dryRun = args.includes("--dry-run");
const generated = args.includes("--generated");
const daysIndex = args.indexOf("--days");
const days = daysIndex >= 0 ? Number(args[daysIndex + 1]) : 3;
if (!Number.isFinite(days) || days < 0) throw new Error("--days takes a number of days.");
const cutoff = Date.now() - days * 86_400_000;

function entries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Total bytes and newest modification time under `path`. */
function measure(path) {
  let bytes = 0;
  let newest = 0;
  const stack = [path];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of entries(dir)) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const stat = statSync(full);
          bytes += stat.size;
          newest = Math.max(newest, stat.mtimeMs);
        } catch {}
      }
    }
  }
  return { bytes, newest };
}

const gb = (bytes) => `${(bytes / 2 ** 30).toFixed(1).padStart(7)} GB`;

const targets = [...new Set([process.env.CARGO_TARGET_DIR, join(root, "target"),
  join(root, "..", "levelspec", "target")].filter(Boolean).map((p) => resolve(p)))];
const outputs = [join(root, "generated"), join(root, "..", "levelspec", "generated")];

/** Directories --prune may remove: stale configuration builds and incremental caches. */
function stale(target) {
  const found = [];
  for (const profile of entries(target).filter((e) => e.isDirectory())) {
    const profileDir = join(target, profile.name);
    // A cross-compiled profile (wasm32-…) nests debug/release one level deeper.
    const profiles = entries(profileDir).some((e) => e.name === "build" || e.name === "incremental")
      ? [profileDir]
      : entries(profileDir).filter((e) => e.isDirectory()).map((e) => join(profileDir, e.name));
    for (const dir of profiles) {
      for (const pkg of entries(join(dir, "build")).filter((e) => e.isDirectory())) {
        for (const hash of entries(join(dir, "build", pkg.name)).filter((e) => e.isDirectory())) {
          // Since Cargo 1.100 a unit's whole build lives here beside its fingerprint, and a unit that
          // every build reuses keeps the file times of its first build: only Cargo can tell it is stale.
          if (entries(join(dir, "build", pkg.name, hash.name)).some((e) => e.name === "fingerprint")) continue;
          found.push(join(dir, "build", pkg.name, hash.name));
        }
      }
      for (const cache of entries(join(dir, "incremental")).filter((e) => e.isDirectory())) {
        found.push(join(dir, "incremental", cache.name));
      }
    }
  }
  return found;
}

let freed = 0;
function consider(path) {
  const { bytes, newest } = measure(path);
  if (newest >= cutoff) return;
  if (dryRun) {
    freed += bytes;
    console.log(`${gb(bytes)}  ${path}`);
    return;
  }
  try {
    rmSync(path, { recursive: true, force: true });
    freed += bytes;
  } catch (error) {
    // A running process's executable, or a link the system cannot follow: report and go on.
    console.log(`kept ${path}: ${error.code || error.message}`);
  }
}

if (prune) {
  for (const target of targets) stale(target).forEach(consider);
  if (generated) {
    for (const output of outputs) {
      for (const run of entries(output).filter((e) => e.isDirectory())) consider(join(output, run.name));
    }
  }
  console.log(`${dryRun ? "Would free" : "Freed"} ${gb(freed).trim()} (untouched for ${days} days).`);
} else {
  for (const path of [...targets, ...outputs]) {
    console.log(`${gb(measure(path).bytes)}  ${path}`);
  }
  if (!process.env.CARGO_TARGET_DIR) {
    console.log("CARGO_TARGET_DIR is not set: builds go to the repository's target/.");
  }
}
