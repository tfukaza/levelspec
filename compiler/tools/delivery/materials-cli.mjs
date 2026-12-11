import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { nativeExecutableCandidates, nativeHelpCommands } from "../native-executable.mjs";

export const MAX_MATERIALS_OUTPUT = 64 * 1024 * 1024;
const execute = promisify(execFile);

export const pngFilterCommands = ["delivery-texture-profiles", "filter-delivery-textures"];
export const ktx2ReadCommand = "read-delivery-ktx2";
export const gpuDeliveryCommands = [...pngFilterCommands, "encode-delivery-texture", "fill-delivery-atlas", ktx2ReadCommand];
export const mobileAtlasCommands = [...pngFilterCommands, "layout-delivery-atlas", "resample-delivery-charts", "fill-delivery-atlas"];

export function materialsCliCandidates(host = process.env.RUST_CLI) {
  return [process.env.SUPERSPEC_MATERIALS, ...nativeExecutableCandidates("superspec-materials", host)];
}

/** Select an installed native executable that can perform all of the requested delivery steps. */
export async function findMaterialsCli(override, commands, candidates = materialsCliCandidates()) {
  if (override !== undefined) return override === "js" ? undefined : resolve(override);
  for (const path of new Set(candidates.filter(Boolean).map(candidate => resolve(candidate)))) {
    const help = await runMaterials(path, ["--help"]).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (help === undefined) continue;
    const available = nativeHelpCommands(help.toString("utf8"));
    if (commands.every(command => available.has(command))) return path;
  }
}

export async function requireGpuMaterialsCli(override, candidates, additionalCommands = []) {
  if (override === "js") throw Error("KTX2 city delivery requires the native superspec-materials encoder. --cli js is for mobile delivery without --gpu-textures.");
  const executable = await findMaterialsCli(undefined, [...gpuDeliveryCommands, ...additionalCommands], override === undefined ? candidates : [override]);
  if (!executable) {
    const source = override === undefined ? "" : ` (${resolve(override)})`;
    throw Error(`KTX2 city delivery requires a compatible native superspec-materials executable${source}. Set --cli PATH or SUPERSPEC_MATERIALS to its executable.`);
  }
  return executable;
}

/** Read native recipe output for an older caller that supplies its own destination. */
export async function readMaterialRecipe(recipe, names) {
  const executable = await findMaterialsCli(undefined, [recipe]);
  if (!executable) throw Error(`${recipe} requires a compatible superspec-materials executable. Set SUPERSPEC_MATERIALS to its path.`);
  const staging = await mkdtemp(join(tmpdir(), "superspec-materials-"));
  try {
    const output = join(staging, "maps");
    await execute(executable, [recipe, output], { windowsHide: true });
    return await Promise.all(names.map(name => readFile(join(output, name))));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Transfer one prepared material job through the native CLI's pipes. */
export function runMaterials(command, args, input, active, limit = 20 * 60_000) {
  return new Promise((done, reject) => {
    const child = spawn(resolve(command), args, { windowsHide: true });
    active?.add(child);
    const chunks = [];
    let bytes = 0, error = "", exceeded = false;
    child.stdout.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > MAX_MATERIALS_OUTPUT) {
        if (!exceeded) child.kill();
        exceeded = true;
      }
      else chunks.push(chunk);
    });
    child.stderr.on("data", chunk => { if (error.length < 16 * 1024) error += chunk.toString("utf8"); });
    child.stdin.on("error", failure => {
      // A child which rejects the header can close the input before reading the payload.
      if (failure.code !== "EPIPE" && failure.code !== "EOF") reject(failure);
    });
    child.once("error", reject);
    let expired = false;
    const timer = setTimeout(() => { expired = true; child.kill(); }, limit);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      active?.delete(child);
      const status = signal ? `signal ${signal}` : `exit code ${code}`;
      if (exceeded) reject(Error("Native materials output exceeds its byte budget."));
      else if (expired) reject(Error(`Native materials ${args.join(" ")} was stopped after ${limit / 1000} s.`));
      else if (code === 0 && bytes > 0) done(Buffer.concat(chunks, bytes));
      else reject(Error(`Native materials ${args.join(" ")} failed (${status}): ${error.trim() || "No native diagnostic."}`));
    });
    if (Array.isArray(input)) {
      for (const part of input) child.stdin.write(part);
      child.stdin.end();
    } else {
      child.stdin.end(input);
    }
  });
}
