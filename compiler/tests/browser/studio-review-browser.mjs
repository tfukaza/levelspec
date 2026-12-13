import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";
import { discardPublicationStaging } from "../../tools/delivery/immutable-file.mjs";

const run = promisify(execFile);
const root = resolve("generated/reviews");
await mkdir(root, { recursive: true });
const temporary = await mkdtemp(join(root, "workflow-test-"));
const projectPath = join(temporary, "project.studio.json");
const aml = join(temporary, "level.aml");
const cameraPath = join(temporary, ".superspec-project-settings.json");
const image = join(temporary, "view.png");
const key = "@standard/preview/sphere.geometry.json";
const camera = { id: "overview", position: [3.3, -4.2, 2.8], target: [0, 0, 0.55], fov: 50, frameAspect: 1.5 };
let internal;

try {
  // The fixture's private packaged catalog lets the same binaries observe source edits
  // without touching any checkout assets or the tests' native tool installations.
  const rust = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
  const studio = studioExecutable();
  const tools = join(temporary, "tools");
  const library = join(tools, "libraries/standard/preview");
  await mkdir(library, { recursive: true });
  await Promise.all([copyFile(rust, join(tools, basename(rust))), copyFile(studio, join(tools, basename(studio)))]);
  const catalogFile = join(library, "sphere.geometry.json");
  const item = size => JSON.stringify({ format: "studiospec-geometry", version: 1, id: "review-fixture",
    parts: [{ id: "body", generator: { kind: "box", size } }], collision: "none" });
  await writeFile(catalogFile, item([0.6, 0.55, 0.85]));
  await writeFile(aml, `<architecture version="1" id="review-fixture" validation="premap">
    <material id="floor" color="#b0c8cf" roughness="0.6"/>
    <box id="platform" position="-2 -2 -0.2" width="4" depth="4" height="0.2" material="floor"/>
    <visual-item id="reviewed-item" src="${key}" position="0 0 0.5"/>
  </architecture>`);
  const setCamera = view => writeFile(cameraPath, JSON.stringify({ version: 1, views: [view] }));
  await setCamera(camera);
  const authored = JSON.stringify({ schemaVersion: 1, kind: "world", entry: "level.aml", lighting: null,
    assets: { ".superspec-project-settings.json": ".superspec-project-settings.json" } });
  await writeFile(projectPath, authored);
  const identity = createHash("sha256").update(await realpath(projectPath)).digest("hex").slice(0, 8);
  internal = join(root, `${basename(temporary)}-${identity}`);
  const env = { ...process.env, RUST_CLI: join(tools, basename(rust)), STUDIO_CLI: join(tools, basename(studio)) };
  const reviewTo = async (out, ...args) => JSON.parse((await run(process.execPath,
    ["tools/studio-review.mjs", projectPath, "--json", "--out", out, ...args], { env, timeout: 180000 })).stdout);
  const review = (...args) => reviewTo(image, ...args);
  const first = await review();
  assert.equal(first.mode, "draft");
  assert.equal(first.view, camera.id);
  const original = await readFile(image);
  await assert.rejects(review("--view", "missing"), /Available cameras: overview/);
  assert.deepEqual(await readFile(image), original);
  await writeFile(catalogFile, item([1.8, 0.55, 0.85]));
  await review();
  const changed = await readFile(image);
  assert.notDeepEqual(changed, original, "An edited catalog item must render with the existing binaries.");
  await copyFile("crates/engine/src/studiospec/assets/preview/sphere.glb", join(library, "sphere.glb"));
  await writeFile(catalogFile, JSON.stringify({ format: "studiospec-geometry", version: 1, id: "review-fixture", collision: "none",
    parts: [{ id: "body", generator: { kind: "glb", asset: "./sphere.glb", scene: 99 } }] }));
  await assert.rejects(review(), /Selected GLB scene is missing/);
  assert.deepEqual(await readFile(image), changed);
  await writeFile(catalogFile, item([1.8, 0.55, 0.85]));
  const cold = await review("--game");
  assert.equal(cold.reusedGameBuild, false);
  const warm = await review("--game");
  assert.equal(warm.reusedGameBuild, true);
  await setCamera({ ...camera, position: [3.9, -4.2, 2.8] });
  assert.equal((await review("--game")).reusedGameBuild, true, "A different camera reuses the Game scene.");
  await writeFile(catalogFile, item([1.1, 0.55, 0.85]));
  const concurrent = await Promise.all([review("--game"), reviewTo(join(temporary, "parallel.png"), "--game")]);
  assert.deepEqual(concurrent.map(result => result.reusedGameBuild).sort(), [false, true],
    "A catalog edit invalidates the previous Game build. Concurrent reviews share one replacement.");
  const lockPath = join(temporary, "interrupted.lock");
  const holder = spawn(env.RUST_CLI, ["review-lock", lockPath], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  const stopped = once(holder, "close");
  try { assert.match(String((await once(holder.stdout, "data"))[0]), /locked/); }
  finally { holder.kill(); await stopped; }
  const next = spawn(env.RUST_CLI, ["review-lock", lockPath], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const unlocked = once(next, "close");
  const deadline = setTimeout(() => next.kill(), 5000);
  try { assert.equal((await unlocked)[0], 0, "An interrupted owner releases the review lock."); }
  finally { clearTimeout(deadline); }
  assert.equal(await readFile(projectPath, "utf8"), authored);
  console.log("Studio review captured live catalog edits, preserved a failed still, and reused the Game build after a camera move.");
} finally {
  if (internal) await discardPublicationStaging(internal);
  await discardPublicationStaging(temporary);
}
