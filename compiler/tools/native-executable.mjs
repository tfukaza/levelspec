import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const invoke = promisify(execFile);
const installedName = name => name + (process.platform === "win32" ? ".exe" : "");
export function nativeTargetDirectory() {
  return process.env.CARGO_TARGET_DIR || (process.platform === "win32"
    ? resolve(process.env.LOCALAPPDATA || resolve(homedir(), "AppData/Local"), "superspec-target")
    : resolve(process.env.XDG_CACHE_HOME || resolve(homedir(), ".cache"), "superspec-target"));
}

/** Read command names from usage rows that may share one argument signature. */
export function nativeHelpCommands(help) {
  return new Set(help.split(/\r?\n/).flatMap(line =>
    line.trim().split(/\s+\|\s+/).map(part => part.split(/\s+/, 1)[0])));
}

export function nativeExecutableCandidates(name, host = process.env.RUST_CLI) {
  const filename = installedName(name);
  return [
    host && resolve(dirname(host), filename),
    resolve(nativeTargetDirectory(), "release", filename),
    ...((process.env.PATH ?? "").split(delimiter).filter(Boolean).map(path => resolve(path, filename))),
    fileURLToPath(new URL(`../target/release/${filename}`, import.meta.url)),
  ].filter(Boolean);
}

/** Find a command-capable executable before any request is sent to its pipe. */
export async function nativeExecutableWithCommand(name, command, configured) {
  const build = process.env.CARGO_TARGET_DIR;
  const candidates = configured ? [configured] : [
    ...nativeExecutableCandidates(name),
    ...(build ? [resolve(build, "debug", installedName(name))] : []),
  ];
  for (const candidate of new Set(candidates)) {
    const local = resolve(candidate);
    const executable = statSync(local, { throwIfNoEntry: false })?.isFile() ? local : candidate;
    try {
      const { stdout } = await invoke(executable, ["--help"], { windowsHide: true });
      if (nativeHelpCommands(stdout).has(command)) return executable;
    } catch (error) {
      if (error.code !== "ENOENT" && !Number.isInteger(error.code)) throw error;
    }
  }
}

export function nativeExecutable(name, configured) {
  if (configured) return resolve(configured);
  const candidates = nativeExecutableCandidates(name);
  return candidates.find(path => statSync(path, { throwIfNoEntry: false })?.isFile()) ?? candidates.at(-1);
}

export function studioExecutable() {
  return nativeExecutable("superspec-studio", process.env.STUDIO_CLI);
}

export async function readCatalogDigests(executable, keys, signal) {
  if (!keys.length) return {};
  const request = invoke(executable, ["catalog-digests"], { signal, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  request.child.stdin.on("error", () => {});
  request.child.stdin.end(JSON.stringify(keys));
  return JSON.parse((await request).stdout);
}

export async function matchesCatalogInputs(executable, inputs, signal) {
  if (!inputs) return true;
  const actual = await readCatalogDigests(executable, Object.keys(inputs), signal);
  return Object.entries(inputs).every(([key, value]) => actual[key] === value);
}

export async function reviewBuild(executable, signal) {
  const result = await invoke(executable, ["--build-info"], { signal, windowsHide: true });
  const { build, review } = JSON.parse(result.stdout);
  return review === 1 && /^[a-f0-9]{64}$/.test(build) ? build : undefined;
}

export async function reviewNativePair({ signal, rebuilt = false, preferred } = {}) {
  const target = nativeTargetDirectory();
  const explicit = !rebuilt && (process.env.RUST_CLI || process.env.STUDIO_CLI);
  const compiler = installedName("levelspec-compiler"), studio = installedName("superspec-studio");
  const directories = rebuilt ? [resolve(target, "release")] : [...new Set([
    preferred, resolve(target, "release"), resolve(target, "debug"), ...nativeExecutableCandidates("levelspec-compiler").map(dirname),
  ].filter(Boolean))];
  const candidates = explicit ? [[
    resolve(process.env.RUST_CLI || resolve(dirname(process.env.STUDIO_CLI), compiler)),
    resolve(process.env.STUDIO_CLI || resolve(dirname(process.env.RUST_CLI), studio)),
  ]] : directories.map(path => [resolve(path, compiler), resolve(path, studio)]);
  for (const [rust, studio] of candidates) {
    try {
      const [build, viewerBuild] = await Promise.all([reviewBuild(rust, signal), reviewBuild(studio, signal)]);
      if (build && build === viewerBuild) return { rust, studio, build };
    } catch { signal?.throwIfAborted(); }
  }
  throw Error(`Cannot find a compatible levelspec-compiler and superspec-studio pair${explicit ? ` at ${candidates[0].join(" and ")}` : ""}. Run studio:review with --rebuild-native.`);
}

/** Cargo has already linked the binaries when Windows prevents its final copy. */
export async function recoverLinkedReviewPair(since, signal, profile = "release") {
  const output = resolve(nativeTargetDirectory(), profile);
  const entries = directory => readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const rust = [resolve(output, "levelspec-compiler.exe")], studio = [resolve(output, "superspec-studio.exe")];
  for (const entry of await entries(resolve(output, "build/levelspec-cli"))) {
    if (!entry.isDirectory() || !/^[a-f0-9]+$/.test(entry.name)) continue;
    rust.push(resolve(output, "build/levelspec-cli", entry.name, "out/levelspec_compiler.exe"));
    studio.push(resolve(output, "build/levelspec-cli", entry.name, "out/superspec_studio.exe"));
  }
  for (const entry of await entries(resolve(output, "deps"))) {
    if (/^levelspec_compiler-[a-f0-9]+\.exe$/.test(entry.name)) rust.push(resolve(output, "deps", entry.name));
    if (/^superspec_studio-[a-f0-9]+\.exe$/.test(entry.name)) studio.push(resolve(output, "deps", entry.name));
  }
  async function inspect(paths) {
    const candidates = await Promise.all(paths.map(async path => {
      const info = await stat(path).catch(error => { if (error.code !== "ENOENT") throw error; });
      return info?.isFile() ? { path, time: info.mtimeMs } : undefined;
    }));
    const ready = [];
    for (const candidate of candidates.filter(Boolean).sort((a, b) => b.time - a.time)) {
      try {
        const build = await reviewBuild(candidate.path, signal);
        if (build) ready.push({ ...candidate, build });
      } catch { signal?.throwIfAborted(); }
    }
    return ready;
  }
  const [compilers, viewers] = await Promise.all([inspect(rust), inspect(studio)]);
  for (const compiler of compilers) {
    const viewer = viewers.find(viewer => viewer.build === compiler.build && Math.max(viewer.time, compiler.time) >= since - 1000);
    if (viewer) return { rust: compiler.path, studio: viewer.path, build: compiler.build };
  }
  throw Error("Cargo could not publish the native tools, and no current matched pair was linked. Close the process holding Cargo's output open and retry.");
}
