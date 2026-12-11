import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { discardPublicationStaging, renameForPublication } from "./delivery/immutable-file.mjs";
import { matchesLightingFiles, projectInputs } from "./lighting/project.mjs";
import { matchesCatalogInputs, nativeTargetDirectory, recoverLinkedReviewPair, reviewNativePair } from "./native-executable.mjs";
import { captureStill } from "./still-capture.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const reviewRoot = join(repository, "generated/reviews");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const exists = path => access(path).then(() => true, error => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
  throw error;
});
const safeName = name => name.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);
const log = message => console.error(`Review: ${message}`);

async function child(command, args, { cwd = repository, env = process.env, signal, file, processTree = false, onStderr } = {}) {
  signal?.throwIfAborted();
  const handle = file && await open(file, "wx");
  try {
    const runner = spawn(command, args, { cwd, env, windowsHide: true, detached: processTree && process.platform !== "win32",
      stdio: ["ignore", handle ? handle.fd : "pipe", onStderr ? "pipe" : "inherit"] });
    runner.stderr?.on("data", chunk => { process.stderr.write(chunk); onStderr(chunk.toString()); });
    const output = [];
    let failure;
    let size = 0;
    runner.stdout?.on("data", chunk => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) {
        failure = Error("Native review output exceeded 8 MiB.");
        runner.kill();
      } else output.push(chunk);
    });
    runner.on("error", error => { failure = error; });
    let killFinished;
    const cancel = () => {
      if (!processTree || !runner.pid) { runner.kill(); return; }
      if (process.platform === "win32") {
        const stop = spawn("taskkill", ["/pid", String(runner.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
        killFinished = new Promise(resolve => {
          stop.once("error", () => { runner.kill(); resolve(); });
          stop.once("close", code => { if (code) runner.kill(); resolve(); });
        });
      } else {
        try { process.kill(-runner.pid, "SIGTERM"); }
        catch (error) { if (error.code !== "ESRCH") runner.kill(); }
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const complete = new Promise(resolve => runner.once("close", resolve));
    const code = await complete;
    await killFinished;
    signal?.removeEventListener("abort", cancel);
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0) throw Error(`${basename(command)} ${args[0]} exited with status ${code}. See the diagnostic above.`);
    return Buffer.concat(output).toString("utf8");
  } finally {
    await handle?.close();
  }
}

async function snapshotTool(path, folder) {
  // An installed tool needs its adjacent libraries and viewer. Workspace tools
  // are copied so Cargo can replace the original files during the review.
  if (await exists(join(dirname(path), "libraries"))) return path;
  const copy = join(folder, basename(path));
  await copyFile(path, copy, constants.COPYFILE_EXCL);
  return copy;
}

async function reviewTools(rebuild, signal) {
  const cache = join(reviewRoot, ".native");
  const pointer = join(cache, "latest.json");
  if (!rebuild) {
    const saved = await readJson(pointer).catch(error => { if (error.code !== "ENOENT") throw error; });
    return reviewNativePair({ signal, preferred: /^[a-f0-9-]{36}$/.test(saved?.generation) ? join(cache, saved.generation) : undefined });
  }
  log("Building the native compiler and Studio together");
  const since = Date.now();
  let diagnostics = "";
  let pair;
  try {
    await child(process.env.CARGO || "cargo", ["build", "--locked", "--release", "-p", "levelspec-cli", "--bin", "levelspec-compiler", "--bin", "superspec-studio"],
      { signal, processTree: true, onStderr: chunk => { diagnostics = (diagnostics + chunk).slice(-8192); },
        env: { ...process.env, CARGO_TARGET_DIR: nativeTargetDirectory() } });
    pair = await reviewNativePair({ signal, rebuilt: true });
  } catch (error) {
    signal.throwIfAborted();
    if (process.platform !== "win32" || !/failed to remove file[^\n]+superspec[^\n]+\.exe[\s\S]+(?:Access is denied|being used by another process)/i.test(diagnostics)) throw error;
    pair = await recoverLinkedReviewPair(since, signal);
    log("Using the newly linked tools while another process holds Cargo’s output open");
  }
  const generation = randomUUID();
  const directory = join(cache, generation);
  await mkdir(directory, { recursive: true });
  const rust = join(directory, process.platform === "win32" ? "levelspec-compiler.exe" : "levelspec-compiler");
  const studio = join(directory, process.platform === "win32" ? "superspec-studio.exe" : "superspec-studio");
  try {
    await Promise.all([copyFile(pair.rust, rust), copyFile(pair.studio, studio)]);
    for (const tool of [rust, studio]) {
      if (JSON.parse(await child(tool, ["--build-info"], { signal })).build !== pair.build) throw Error("The native tools changed during build staging.");
    }
    await atomicJson(pointer, { generation });
    return { ...pair, rust, studio };
  } catch (error) {
    await discardPublicationStaging(directory);
    throw error;
  }
}

async function projectView(input, id) {
  const project = await projectInputs(input);
  if (!project.record) throw Error("Choose a saved World Studio project (.studio.json).");
  const settingsFile = project.assets[worldProjectSettingsAsset];
  const settings = settingsFile && readWorldProjectSettings(await readFile(settingsFile));
  const view = id === undefined ? settings?.views?.[0] : settings?.views?.find(view => view.id === id);
  if (!view) throw Error(id === undefined ? `No saved cameras in ${input}. Save a camera in Studio first.`
    : `No saved camera '${id}' in ${input}. Available cameras: ${settings?.views?.map(view => view.id).join(", ") || "none"}.`);
  const height = Math.round(1320 / (view.frameAspect ?? 16 / 9));
  if (!Number.isSafeInteger(height) || height < 1 || height > 8192 || (view.fov !== undefined && (!Number.isFinite(view.fov) || view.fov <= 0 || view.fov >= 180))) {
    throw Error(`Saved camera '${view.id}' has an invalid aspect ratio or field of view.`);
  }
  return { project, view, height, presentation: { reflectionFloor: settings.planarReflectionFloor, postProcessing: project.postProcessing } };
}

async function matchesInputs(rust, project, inputs, signal) {
  if (!inputs?.companions || !inputs.catalog) return false;
  if (!await matchesLightingFiles(project, inputs)) return false;
  return matchesCatalogInputs(rust, inputs.catalog, signal)
    .catch(error => { signal.throwIfAborted(); log(error.stderr?.trim() || error.message); return false; });
}

function gameSettings(project) {
  const high = project.graphicsDelivery?.tiers?.high;
  return { resolution: high?.lightmapPageSize ?? null, budget: high?.lighting ?? null };
}

async function completeBundle(folder, files) {
  if (!files || !["scene.glb", "manifest.json", "collision.glb", "game.json"].every(name => Object.hasOwn(files, name))) return false;
  for (const [name, size] of Object.entries(files)) {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(name) || !Number.isSafeInteger(size) || size <= 0) return false;
    const item = await stat(join(folder, name)).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (!item?.isFile() || item.size !== size) return false;
  }
  return true;
}

async function atomicJson(path, value) {
  const staged = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(staged, JSON.stringify(value) + "\n", { flag: "wx" });
    await renameForPublication(staged, path);
  } finally { await rm(staged, { force: true }); }
}

async function holdGameLock(rust, path, signal) {
  signal.throwIfAborted();
  const process = spawn(rust, ["review-lock", path], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const cancel = () => process.kill();
  signal.addEventListener("abort", cancel, { once: true });
  let error;
  process.on("error", issue => { error = issue; });
  process.stdin.on("error", () => {});
  const closed = new Promise(resolve => process.once("close", resolve));
  const acquired = new Promise(resolve => {
    let reply = "";
    process.stdout.on("data", chunk => { reply += chunk; if (reply.includes("locked\n") || reply.includes("locked\r\n")) resolve(true); });
  });
  const timer = setTimeout(() => log("Waiting for the current Game review of this project"), 500);
  try {
    if (!await Promise.race([acquired, closed.then(() => false)])) {
      signal.throwIfAborted();
      throw error ?? Error(`Could not acquire the Game review lock at ${path}.`);
    }
    signal.throwIfAborted();
  } catch (error) {
    process.stdin.end();
    await closed;
    signal.removeEventListener("abort", cancel);
    throw error;
  } finally { clearTimeout(timer); }
  return async () => {
    process.stdin.end();
    await closed;
    signal.removeEventListener("abort", cancel);
  };
}

async function executableDigest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function gameReview({ selected, input, directory, rust, build, signal }) {
  const pointer = join(directory, "latest.json");
  const settings = gameSettings(selected.project);
  await mkdir(directory, { recursive: true });
  const release = await holdGameLock(rust, join(directory, "game.lock"), signal);
  try {
    const previous = await readJson(pointer).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (previous?.build === build && JSON.stringify(previous.settings) === JSON.stringify(settings)
      && /^[a-f0-9-]{36}$/.test(previous.generation)) {
      const bundle = join(directory, previous.generation);
      const entry = join(bundle, "scene.glb");
      if (await completeBundle(bundle, previous.files) && await matchesInputs(rust, selected.project, previous.inputs, signal)) {
        log("Reusing the matching Game build");
        return { ...previous, entry, reused: true };
      }
    }
    const staging = await mkdtemp(join(directory, ".bake-"));
    try {
      const bundle = join(staging, "scene"), receiptFile = join(staging, "bake.json");
      const args = ["bake", input, "--game", "--out", bundle, "--cache", join(reviewRoot, ".lighting-cache"), "--json"];
      if (settings.resolution) args.push("--resolution", String(settings.resolution));
      if (settings.budget) args.push("--bake-budget", JSON.stringify(settings.budget));
      log("Building Game lighting for the current project");
      await child(rust, args, { signal, file: receiptFile }).catch(async error => {
        signal.throwIfAborted();
        const receipt = await readJson(receiptFile).catch(() => undefined);
        throw Error(receipt?.error?.message ?? error.message, { cause: error });
      });
      const receipt = await readJson(receiptFile);
      const inputs = receipt.report?.inputs;
      if (!receipt.success || !await matchesInputs(rust, selected.project, inputs, signal)) {
        throw Error("The Game build did not resolve the current project assets. Run review again.");
      }
      const generation = randomUUID();
      const files = Object.fromEntries(await Promise.all((await readdir(bundle, { withFileTypes: true }))
        .filter(file => file.isFile()).map(async file => [file.name, (await stat(join(bundle, file.name))).size])));
      if (!await completeBundle(bundle, files)) throw Error("The Game bake returned an incomplete review bundle.");
      const record = { build, settings, inputs, generation, files, timings: receipt.report.seconds, materialCache: {
        hits: receipt.report.materialBake?.diskHits ?? 0, misses: receipt.report.materialBake?.diskMisses ?? 0,
      } };
      const destination = join(directory, generation);
      await renameForPublication(bundle, destination);
      await atomicJson(pointer, record);
      return { ...record, entry: join(destination, "scene.glb"), reused: false };
    } finally { await discardPublicationStaging(staging); }
  } finally { await release(); }
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  help: { type: "boolean", short: "h" }, view: { type: "string" }, out: { type: "string" },
  game: { type: "boolean" }, "rebuild-native": { type: "boolean" }, ui: { type: "string" }, json: { type: "boolean" },
} });
const usage = "Usage: npm run studio:review -- <project.studio.json> [--view ID] [--game] [--out image.png] [--rebuild-native] [--json]";
if (values.help) console.log(usage);
else if (positionals.length !== 1) { console.error(usage); process.exitCode = 2; }
else {
  const controller = new AbortController(), { signal } = controller;
  const cancel = () => controller.abort(Error("Scene review cancelled."));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const started = performance.now();
    const input = await realpath(resolve(positionals[0]));
    const selected = await projectView(input, values.view);
    const projectName = `${safeName(basename(dirname(input)))}-${digest(input).slice(0, 8)}`;
    const outDir = join(reviewRoot, projectName);
    const mode = values.game ? "game" : "draft";
    const name = safeName(selected.view.id);
    const viewName = name === selected.view.id ? name : `${name}-${digest(selected.view.id).slice(0, 8)}`;
    const output = values.out ? resolve(values.out) : join(outDir, `${viewName}-${mode}.png`);
    if (!/\.png$/i.test(output)) throw Error("The review output must be a PNG file.");
    const workspaceUI = join(repository, "generated/native-viewer");
    const requestedUI = values.ui ? resolve(values.ui) : values["rebuild-native"] ? workspaceUI : undefined;
    if (requestedUI && !await exists(join(requestedUI, "native.html"))) {
      throw Error(`Native viewer is missing at ${requestedUI}. Run npm run build:native-viewer.`);
    }
    const pair = await reviewTools(values["rebuild-native"], signal);
    const packagedUI = join(dirname(pair.studio), "native-viewer");
    const ui = requestedUI ?? (await exists(join(packagedUI, "native.html")) ? packagedUI : workspaceUI);
    if (!await exists(join(ui, "native.html"))) throw Error(`Native viewer is missing at ${ui}. Run npm run build:native-viewer.`);
    await mkdir(outDir, { recursive: true });
    const work = await mkdtemp(join(outDir, ".review-"));
    try {
      const [rust, studio] = await Promise.all([snapshotTool(pair.rust, work), snapshotTool(pair.studio, work)]);
      for (const tool of [rust, studio]) {
        if (JSON.parse(await child(tool, ["--build-info"], { signal })).build !== pair.build) {
          throw Error("The native tools changed during setup. Run review again.");
        }
      }
      let entry, inputs, game, draftSeconds;
      if (values.game) {
        game = await gameReview({ selected, input, directory: join(outDir, ".game"), rust, build: await executableDigest(rust), signal });
        ({ entry, inputs } = game);
      } else {
        const compiling = performance.now();
        entry = join(work, "draft.packet");
        const receipt = join(work, "draft.json");
        log("Compiling the current Studio draft");
        await child(rust, ["draft", input, "--receipt", receipt], { signal, file: entry });
        inputs = await readJson(receipt);
        draftSeconds = (performance.now() - compiling) / 1000;
      }
      log(`Capturing ${selected.view.id} (${mode})`);
      const { view, presentation } = selected;
      const capturing = performance.now();
      const still = await captureStill({ executable: studio, ui, entry, output, view, draft: !values.game, delivery: values.game ? "high" : undefined,
        renderer: !values.game || presentation.reflectionFloor ? "webgl" : "webgpu",
        width: 1320, height: selected.height,
        postProcessing: presentation.postProcessing, reflectionFloor: values.game && presentation.reflectionFloor,
        signal, beforePublish: async () => {
          const current = await projectView(input, view.id);
          if (JSON.stringify(current.view) !== JSON.stringify(view)
            || JSON.stringify(current.presentation) !== JSON.stringify(presentation)
            || (game && JSON.stringify(gameSettings(current.project)) !== JSON.stringify(game.settings))
            || !await matchesInputs(rust, current.project, inputs, signal)) {
            throw Error("The project changed during capture. Run review again.");
          }
        } });
      const seconds = Math.round((performance.now() - started) / 100) / 10;
      const result = { ...still, mode, seconds, captureSeconds: (performance.now() - capturing) / 1000, source: input, ...(game ? {
        reusedGameBuild: game.reused, bakeTimings: game.timings, materialCache: game.materialCache,
      } : { draftSeconds }) };
      console.log(values.json ? JSON.stringify(result) : `${output} (${mode}, ${seconds}s)`);
    } finally { await discardPublicationStaging(work); }
  } catch (error) {
    console.error(signal.aborted ? signal.reason.message : error.message);
    process.exitCode = signal.aborted ? 130 : 1;
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
