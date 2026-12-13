#!/usr/bin/env node
/**
 * Runs the tests in tests/suites.mjs by feature and scale. See docs/TESTING.md.
 *
 *   node tools/test.mjs smoke [feature...]   fast checks; no features = the features the working tree touches
 *   node tools/test.mjs full [feature...]    smoke and full steps of the features, with their builds
 *   node tools/test.mjs all                  the whole suite: repository checks, `cargo test --workspace`,
 *                                            every feature's other steps and the coverage check
 *   node tools/test.mjs changed              which features the working tree touches
 *   node tools/test.mjs list                 features, their scales and step counts
 *   node tools/test.mjs check                every test target and file is listed in tests/suites.mjs
 *
 * Options: --since <ref> (also count files changed since a commit), --dry-run (print the plan),
 * --no-build (skip prerequisite builds; use what generated/ and the target directory hold),
 * --fail-fast (stop at the first failure).
 */
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { features, prerequisites, manual, repositoryChecks } = await import(pathToFileURL(join(root, "tests/suites.mjs")).href);
const windows = process.platform === "win32";
const exe = windows ? ".exe" : "";
const cacheDir = windows ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME;
const sharedCache = cacheDir && isAbsolute(cacheDir) ? cacheDir : join(homedir(), ".cache");
const targetDir = resolve(root, process.env.CARGO_TARGET_DIR ?? join(sharedCache, "superspec-target"));
// `adapters/three` links into SuperSpec, whose node_modules holds a second copy of three; every Node
// run resolves three from this package so the adapter and the tests share one copy.
const nodeFlags = ["--import", "./tools/one-three.mjs"];
const nodeCommand = (stepFlags = []) => ["node", ...nodeFlags, ...stepFlags];

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const sinceIndex = argv.indexOf("--since");
const since = sinceIndex >= 0 ? argv[sinceIndex + 1] : undefined;
const positional = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--since");
const [mode = "help", ...requested] = positional;
const dryRun = flags.has("--dry-run"), noBuild = flags.has("--no-build"), failFast = flags.has("--fail-fast");

for (const name of requested) {
  if (!features[name]) fail(`Unknown feature "${name}". Known: ${Object.keys(features).join(", ")}`);
}

// ---------------------------------------------------------------- paths and globs

/** A glob (`**`, `*`, `?`) as a regular expression over forward-slash paths. */
function globRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      out += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

let fileCache;
function repositoryFiles() {
  fileCache ??= execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(path => path && !path.startsWith("third_party/") && existsSync(join(root, path)));
  return fileCache;
}

function expand(pattern) {
  if (!/[*?]/.test(pattern)) return [pattern];
  const re = globRegExp(pattern);
  return repositoryFiles().filter((f) => re.test(f)).sort();
}

// ---------------------------------------------------------------- changed features

function changedPaths() {
  const paths = new Set();
  const status = execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: root, encoding: "utf8" }).split("\0");
  for (let i = 0; i < status.length && status[i]; i++) {
    const record = status[i];
    paths.add(record.slice(3));
    if (/[RC]/.test(record.slice(0, 2))) paths.add(status[++i]);
  }
  if (since) {
    const diff = execFileSync("git", ["diff", "--name-only", "-z", `${since}...HEAD`], { cwd: root, encoding: "utf8" });
    for (const path of diff.split("\0")) if (path) paths.add(path);
  }
  return [...paths];
}

function changedFeatures() {
  const owners = Object.entries(features).map(([name, f]) => [name, f.owns.map(globRegExp)]);
  const hit = new Set(), unowned = [];
  for (const path of changedPaths()) {
    const matched = owners.filter(([, res]) => res.some((re) => re.test(path))).map(([name]) => name);
    // Tests are owned by the features that list them.
    for (const [name, f] of Object.entries(features)) {
      if (stepsOf(f, "full").some((s) => stepFiles(s).includes(path) || cargoFile(s, path))) matched.push(name);
    }
    if (matched.length) matched.forEach((m) => hit.add(m));
    else unowned.push(path);
  }
  return { features: [...hit], unowned };
}

/** Whether a Cargo step names the integration test at `path` (crates/<crate>/tests/<name>.rs). */
function cargoFile(step, path) {
  const m = /^crates\/([^/]+)\/tests\/([^/]+?)(?:\.rs|\/.*)$/.exec(path);
  if (!m) return false;
  const pkg = `superspec-${m[1]}`;
  if (step.kind === "cargo") return step.pkg === pkg && step.tests.includes(m[2]);
  if (step.kind === "pkg") return step.packages.includes(pkg);
  return false;
}

// ---------------------------------------------------------------- planning

function stepsOf(feature, scale) {
  return scale === "smoke" ? feature.smoke : [...feature.smoke, ...feature.full];
}

function stepFiles(step) {
  if (step.kind === "node") return step.files.flatMap(expand);
  if (step.kind === "script") return [step.file];
  return [];
}

/** Merges steps so each package compiles once and each Node flag set runs once. */
function plan(selected, { skipPlainCargo = false } = {}) {
  const cargoTests = new Map(), cargoLibs = new Map(), packages = new Set();
  const nodeRuns = new Map(), others = [], seen = new Set();
  for (const { feature, step } of selected) {
    const key = (pkg) => `${pkg}|${(step.features ?? []).join(",")}`;
    if (step.kind === "cargo") {
      const plain = !(step.features ?? []).length;
      if (skipPlainCargo && plain) continue;
      if (step.tests.length) {
        const entry = cargoTests.get(key(step.pkg)) ?? { pkg: step.pkg, features: step.features ?? [], tests: new Set(), owners: new Set() };
        step.tests.forEach((t) => entry.tests.add(t));
        entry.owners.add(feature);
        cargoTests.set(key(step.pkg), entry);
      }
      if (step.lib) {
        const entry = cargoLibs.get(key(step.pkg)) ?? { pkg: step.pkg, features: step.features ?? [], filters: new Set(), all: false, owners: new Set() };
        if (step.lib === true) entry.all = true;
        else step.lib.forEach((f) => entry.filters.add(f));
        entry.owners.add(feature);
        cargoLibs.set(key(step.pkg), entry);
      }
    } else if (step.kind === "pkg") {
      if (!skipPlainCargo) step.packages.forEach((p) => packages.add(p));
    } else if (step.kind === "node") {
      const needs = [...(step.needs ?? [])].sort();
      const k = JSON.stringify([step.flags ?? [], needs]);
      const entry = nodeRuns.get(k) ?? { flags: step.flags ?? [], files: new Set(), needs, owners: new Set() };
      step.files.flatMap(expand).forEach((f) => entry.files.add(f));
      entry.owners.add(feature);
      nodeRuns.set(k, entry);
    } else {
      const id = step.kind === "script" ? `${step.file} ${(step.args ?? []).join(" ")}` : step.name;
      if (seen.has(id)) continue;
      seen.add(id);
      others.push({ feature, step });
    }
  }

  const runs = [];
  if (packages.size) {
    runs.push({ label: `cargo test ${[...packages].join(" ")}`, owners: ["(packages)"], cmd: ["cargo", "test", "--locked", ...[...packages].flatMap((p) => ["-p", p])] });
  }
  for (const e of cargoTests.values()) {
    const feat = e.features.length ? ["--features", e.features.join(",")] : [];
    runs.push({ label: `cargo ${e.pkg} (${e.tests.size} targets)`, owners: [...e.owners], cmd: ["cargo", "test", "--locked", "-p", e.pkg, ...feat, ...[...e.tests].flatMap((t) => ["--test", t])] });
  }
  for (const e of cargoLibs.values()) {
    const feat = e.features.length ? ["--features", e.features.join(",")] : [];
    const filters = e.all ? [] : ["--", ...e.filters];
    runs.push({ label: `cargo ${e.pkg} unit tests${e.all ? "" : ` (${[...e.filters].join(", ")})`}`, owners: [...e.owners], cmd: ["cargo", "test", "--locked", "-p", e.pkg, ...feat, "--lib", ...filters] });
  }
  for (const e of nodeRuns.values()) {
    runs.push({ label: `node --test (${e.files.size} files)`, owners: [...e.owners], needs: [...e.needs], cmd: [...nodeCommand(e.flags), "--test", ...e.files] });
  }
  for (const { feature, step } of others) {
    if (step.kind === "command") runs.push({ label: step.name, owners: [feature], needs: step.needs ?? [], cmd: step.run });
    else runs.push({ label: step.file, owners: [feature], needs: step.needs ?? [], env: step.env,
      cmd: [...nodeCommand(step.flags), step.file, ...(step.args ?? [])] });
  }
  return runs;
}

/** Prerequisites the runs need, in dependency order. */
function prerequisiteOrder(runs) {
  const order = [];
  const visit = (name) => {
    if (order.includes(name)) return;
    const p = prerequisites[name];
    if (!p) fail(`Unknown prerequisite "${name}"`);
    (p.needs ?? []).forEach(visit);
    order.push(name);
  };
  runs.forEach((r) => (r.needs ?? []).forEach(visit));
  return order;
}

function prerequisiteRuns(name) {
  const p = prerequisites[name];
  if (p.exists) return [{ label: `prerequisite ${name}`, check: p.exists, hint: p.hint }];
  if (p.wasm) {
    const wasm = join(targetDir, "wasm32-unknown-unknown", "release", `${p.wasm.artifact}.wasm`);
    return [
      { label: `prerequisite ${name}: cargo build`, cmd: ["cargo", "build", "-p", p.wasm.pkg, "--target", "wasm32-unknown-unknown", "--release", "--locked"] },
      { label: `prerequisite ${name}: wasm-bindgen`, cmd: [process.env.WASM_BINDGEN ?? "wasm-bindgen", "--target", "web", "--out-dir", p.wasm.out, wasm] },
    ];
  }
  return [{ label: `prerequisite ${name}`, cmd: p.run, env: p.env }];
}

// ---------------------------------------------------------------- execution

const results = [];

function execute(run) {
  const started = performance.now();
  console.log(`\n\x1b[1m▶ ${run.label}\x1b[0m${run.owners ? `  [${run.owners.join(", ")}]` : ""}`);
  if (run.check) {
    if (dryRun) {
      console.log(`  require ${run.check}; setup: ${run.hint}`);
      return true;
    }
    const ok = existsSync(join(root, run.check));
    if (!ok) console.log(`  missing ${run.check}; run: ${run.hint}`);
    results.push({ label: run.label, ok, seconds: 0 });
    return ok;
  }
  console.log(`  ${run.cmd.join(" ")}`);
  if (dryRun) return true;
  const env = { ...process.env, ...absoluteEnv(run.env) };
  const [command, ...args] = run.cmd;
  const spawned = command === "node" ? [process.execPath, args] : [command, args];
  // npm is a .cmd shim on Windows, which only a shell can start.
  const result = spawnSync(spawned[0], spawned[1], { cwd: root, env, stdio: "inherit", shell: windows && command === "npm" });
  const seconds = (performance.now() - started) / 1000;
  const ok = result.status === 0;
  if (result.error) console.log(`  ${result.error.message}`);
  results.push({ label: run.label, owners: run.owners, ok, seconds });
  console.log(`  ${ok ? "\x1b[32mpassed\x1b[0m" : "\x1b[31mFAILED\x1b[0m"} in ${seconds.toFixed(1)} s`);
  return ok;
}

/** Fixture paths in env are relative to the repository; Cargo runs tests from the crate directory. */
function absoluteEnv(env = {}) {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, /^generated\//.test(v) ? resolve(root, v) : v]));
}

function runAll(runs) {
  const localTarget = relative(root, targetDir);
  if (!localTarget || (!isAbsolute(localTarget) && localTarget !== ".." && !localTarget.startsWith(`..${sep}`))) {
    fail("Set CARGO_TARGET_DIR to a shared directory outside this checkout.");
  }
  process.env.CARGO_TARGET_DIR = targetDir;
  console.log(`Cargo target: ${targetDir}`);
  const release = name => join(targetDir, "release", name + exe);
  process.env.RUST_CLI ||= release("levelspec-compiler");
  process.env.STUDIO_CLI ||= release("superspec-studio");
  if (runs.some(run => run.needs?.includes("world-delivery-deps"))) {
    process.env.SUPERSPEC_TEXTURE_TEST_CLI ||= release("superspec-materials");
    process.env.SUPERSPEC_CITY_LOD_CLI ||= process.env.RUST_CLI;
  }
  const failedPrereqs = new Set();
  for (const name of noBuild ? [] : prerequisiteOrder(runs)) {
    if ((prerequisites[name].needs ?? []).some((n) => failedPrereqs.has(n))) {
      failedPrereqs.add(name);
      continue;
    }
    for (const run of prerequisiteRuns(name)) {
      if (execute(run)) continue;
      failedPrereqs.add(name);
      if (failFast) return finish();
      break;
    }
  }
  for (const run of runs) {
    const blocked = (run.needs ?? []).filter((n) => failedPrereqs.has(n) || (prerequisites[n].needs ?? []).some((m) => failedPrereqs.has(m)));
    if (blocked.length) {
      console.log(`\n▶ ${run.label}\n  skipped: prerequisite ${blocked.join(", ")} failed`);
      results.push({ label: run.label, owners: run.owners, ok: false, skipped: true, seconds: 0 });
      continue;
    }
    if (!execute(run) && failFast) break;
  }
  return finish();
}

function finish() {
  if (dryRun) return 0;
  const total = results.reduce((s, r) => s + r.seconds, 0);
  console.log("\n\x1b[1mSummary\x1b[0m");
  for (const r of results) {
    const state = r.skipped ? "skipped" : r.ok ? "ok     " : "FAILED ";
    console.log(`  ${state} ${r.seconds.toFixed(1).padStart(7)} s  ${r.label}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`  ${failed.length ? `${failed.length} failed` : "all passed"} in ${(total / 60).toFixed(1)} min`);
  try {
    mkdirSync(join(root, "generated/test-runs"), { recursive: true });
    writeFileSync(join(root, "generated/test-runs/last.json"), JSON.stringify({ mode, features: requested, finished: new Date().toISOString(), results }, null, 2));
  } catch {}
  return failed.length ? 1 : 0;
}

// ---------------------------------------------------------------- coverage check

function coverage() {
  const problems = [];
  const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 }));
  const listed = Object.values(features).flatMap((f) => [...f.smoke, ...f.full]);
  const wholePackages = new Set(listed.filter((s) => s.kind === "pkg").flatMap((s) => s.packages));
  const namedTargets = new Set(listed.filter((s) => s.kind === "cargo").flatMap((s) => s.tests.map((t) => `${s.pkg}/${t}`)));
  const libPackages = new Set(listed.filter((s) => s.kind === "cargo" && s.lib === true).map((s) => s.pkg));
  const known = new Set();
  for (const p of metadata.packages) {
    for (const t of p.targets) {
      if (t.kind.includes("test")) {
        known.add(`${p.name}/${t.name}`);
        if (!wholePackages.has(p.name) && !namedTargets.has(`${p.name}/${t.name}`)) problems.push(`Cargo test target ${p.name} --test ${t.name} is in no feature`);
      }
      if (t.kind.includes("lib") && !wholePackages.has(p.name) && !libPackages.has(p.name) && hasUnitTests(p, t)) {
        problems.push(`Unit tests of ${p.name} are in no feature (add lib: true to one of its steps)`);
      }
    }
  }
  for (const name of namedTargets) if (!known.has(name)) problems.push(`tests/suites.mjs names a Cargo target that does not exist: ${name}`);

  const listedFiles = new Set([...listed.flatMap(stepFiles), ...Object.keys(manual)]);
  for (const step of listed) {
    for (const pattern of step.kind === "node" ? step.files : step.kind === "script" ? [step.file] : []) {
      if (!expand(pattern).some((f) => existsSync(join(root, f)))) problems.push(`tests/suites.mjs names a file that does not exist: ${pattern}`);
    }
  }
  const candidates = repositoryFiles().filter((f) => !f.startsWith("archive/") && !f.startsWith("generated/") && (
    (/^tests\/[^/]+\.(mjs|mts)$/.test(f) && f !== "tests/suites.mjs") ||/^tests\/browser\/[^/]+\.mjs$/.test(f) || /\.test\.(mjs|ts|mts)$/.test(f)));
  for (const f of candidates) if (!listedFiles.has(f)) problems.push(`Test file ${f} is in no feature and not in manual`);
  return problems;
}

/** Whether a library target holds any #[test] (skips packages whose sources hold none). */
function hasUnitTests(pkg, target) {
  const dir = relative(root, dirname(target.src_path)).split(sep).join("/");
  return repositoryFiles().some((f) => f.startsWith(`${dir}/`) && f.endsWith(".rs") && /#\[test\]/.test(readText(f)));
}
const textCache = new Map();
function readText(f) {
  if (!textCache.has(f)) textCache.set(f, readFileSync(join(root, f), "utf8"));
  return textCache.get(f);
}

// ---------------------------------------------------------------- modes

function fail(message) {
  console.error(message);
  process.exit(2);
}

function selectedFeatures() {
  if (requested.length) return requested;
  const { features: changed, unowned } = changedFeatures();
  if (unowned.length) console.log(`Changed paths no feature owns (nothing runs for them):\n  ${unowned.slice(0, 20).join("\n  ")}${unowned.length > 20 ? `\n  … ${unowned.length - 20} more` : ""}`);
  if (!changed.length) {
    console.log("No changed files belong to a feature. Name features (node tools/test.mjs list) or pass --since <ref>.");
    process.exit(0);
  }
  console.log(`Features touched by the working tree${since ? ` and ${since}...HEAD` : ""}: ${changed.join(", ")}`);
  return changed;
}

switch (mode) {
  case "smoke":
  case "full": {
    const names = selectedFeatures();
    const runs = plan(names.flatMap((n) => stepsOf(features[n], mode).map((step) => ({ feature: n, step }))));
    process.exit(runAll(runs));
  }
  case "all": {
    const runs = [
      ...repositoryChecks.map((c) => ({ label: c.name, owners: ["repository"], cmd: c.run })),
      { label: "cargo test --workspace", owners: ["all"], cmd: ["cargo", "test", "--workspace", "--locked", "--no-fail-fast"] },
      ...plan(Object.entries(features).flatMap(([n, f]) => stepsOf(f, "full").map((step) => ({ feature: n, step }))), { skipPlainCargo: true }),
    ];
    const code = runAll(runs);
    const problems = dryRun ? [] : coverage();
    if (problems.length) console.log(`\nCoverage problems:\n  ${problems.join("\n  ")}`);
    process.exit(code || (problems.length ? 1 : 0));
  }
  case "changed": {
    const { features: changed, unowned } = changedFeatures();
    console.log(`Features: ${changed.join(", ") || "(none)"}`);
    if (unowned.length) console.log(`Unowned paths:\n  ${unowned.join("\n  ")}`);
    break;
  }
  case "list": {
    for (const [name, f] of Object.entries(features)) {
      const count = (steps) => steps.reduce((n, s) => n + (s.tests?.length ?? 0) + (s.lib ? 1 : 0) + (s.packages?.length ?? 0) + stepFiles(s).length + (s.kind === "command" ? 1 : 0), 0);
      console.log(`${name.padEnd(18)} smoke ${String(count(f.smoke)).padStart(3)}  full +${String(count(f.full)).padStart(3)}  ${f.summary}`);
    }
    console.log(`\nmanual: ${Object.keys(manual).length} entries (benchmarks, picture reviews and hand-driven checks)`);
    break;
  }
  case "check": {
    const problems = coverage();
    if (problems.length) {
      console.log(problems.join("\n"));
      process.exit(1);
    }
    console.log("Every Cargo test target and test file belongs to a feature or to manual.");
    break;
  }
  default:
    console.log(readFileHeader());
}

function readFileHeader() {
  return readText("tools/test.mjs").split("*/")[0].replace(/^#!.*\n\/\*\*\n?/, "").replace(/^ \* ?/gm, "");
}
