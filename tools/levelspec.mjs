#!/usr/bin/env node
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { resolveStudioPostProcessing, studioPostProcessingAsset } from "../compiler/browser/model/studio-post-processing.ts";
import { parseCameraSequence, sequenceCompanions } from "../compiler/browser/model/camera-sequence.ts";
import { worldProjectSettingsAsset } from "../compiler/browser/model/world-project-settings.ts";

const repository = fileURLToPath(new URL("../",import.meta.url));
const name = "levelspec-compiler" + (process.platform === "win32" ? ".exe" : "");

/** Select the packaged compiler or build the workspace in its configured Cargo target directory. */
async function compiler() {
  if (process.env.LEVELSPEC_CLI) return {command:resolve(process.env.LEVELSPEC_CLI),prefix:[]};
  const packaged = join(repository,"bin",name);
  try { await access(packaged); return {command:packaged,prefix:[]}; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return {command:process.env.CARGO ?? "cargo",prefix:["run","--quiet","--locked","--release",
    "--manifest-path",join(repository,"Cargo.toml"),"-p","levelspec-cli","--bin","levelspec-compiler","--"]};
}

/** Preserve native status and cancellation while allowing ordinary stdout to carry CLI results. */
async function runNative(args, reportOutput = false) {
  const {command,prefix} = await compiler();
  return await new Promise((ok,fail) => {
    const child = spawn(command,[...prefix,...args],{windowsHide:true,stdio:["inherit",reportOutput?"pipe":"inherit","inherit"]});
    let report = "";
    if (reportOutput) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data",chunk => { report += chunk; });
    }
    const interrupt = () => child.kill("SIGINT");
    process.once("SIGINT",interrupt);
    child.once("error",fail);
    child.once("close",(status,signal) => {
      process.off("SIGINT",interrupt);
      const code = status ?? (signal === "SIGINT" ? 130 : 1);
      ok(reportOutput ? {code,report} : code);
    });
  });
}

/** Compile in isolation and atomically replace the requested pack after all assets validate. */
async function exportPack(args) {
  const options = args.filter(arg => arg !== "--json");
  if (options.length !== 3 || options[1] !== "--out" || !/\.(sspack|ssproject)$/i.test(options[2])) {
    console.error("Usage: levelspec export <level.aml|project.studio.json> --out <level.ssproject|level.sspack> [--json]");
    return 2;
  }
  const {writeLevel,settingsFiles} = await import("./asset-pack/level.mjs");
  const directory = await mkdtemp(join(tmpdir(),"levelspec-export-"));
  const output = resolve(options[2]), staging = join(dirname(output),"." + randomUUID() + ".sspack");
  try {
    const cached = output.toLowerCase().endsWith(".ssproject") && basename(options[0]) === "project.studio.json";
    const entryBefore = cached && await readFile(options[0], "utf8");
    let published, executable, generation;
    if (cached && JSON.parse(entryBefore).lighting) {
      published = await import("./asset-pack/render-build.mjs");
      const native = await compiler();
      executable = native.prefix.length ? undefined : native.command;
      generation = (await published.currentRenderGeneration(options[0], executable))?.generation;
    }
    const frame = join(directory,"scene.bin");
    const {code,report} = await runNative(["pack-input",resolve(options[0]),"--out",frame,"--json"],true);
    if (code !== 0) {
      const failure = report.trim() ? JSON.parse(report) : {success:false,error:{message:"LevelSpec compiler failed."},diagnostics:[]};
      failure.command = "export";
      if (args.includes("--json")) console.log(JSON.stringify(failure));
      else console.error([failure.error?.message,...(failure.diagnostics ?? []).map(d => d.message)].filter(Boolean).join("\n"));
      return code;
    }
    const settings = await projectSettings(options[0],settingsFiles);
    const sections = await readSections(frame);
    const renderTiers = generation ? await published.readRenderTiers(options[0], executable, generation) : undefined;
    if (cached && entryBefore !== await readFile(options[0], "utf8"))
      throw Error("Saved project changed during export. Export the current revision again.");
    const {id,assetCount,blob} = await writeLevel(...sections,settings,output.toLowerCase().endsWith(".ssproject") ? "ssproject" : "sspack",renderTiers);
    await mkdir(dirname(output),{recursive:true});
    const file = await open(staging,"wx");
    try { for await (const bytes of blob.stream()) await file.writeFile(bytes); }
    finally { await file.close(); }
    await rename(staging,output);
    console.log(args.includes("--json") ? JSON.stringify({success:true,id,assetCount,output}) : output);
    return 0;
  } finally {
    await rm(staging,{force:true});
    await rm(directory,{recursive:true,force:true});
  }
}

/** Read independent LSA1 sections without allocating one contiguous native file or using readFile's 2 GiB limit. */
async function readSections(path) {
  const file=await open(path,"r");
  try {
    let position=0;
    async function read(length) {
      const bytes=Buffer.allocUnsafe(length);
      for(let offset=0;offset<length;) {
        const {bytesRead}=await file.read(bytes,offset,Math.min(length-offset,64*1024*1024),position);
        if(!bytesRead) throw Error("Incomplete LevelSpec compiler interchange");
        position+=bytesRead;offset+=bytesRead;
      }
      return bytes;
    }
    const header=await read(16);
    if(header.toString("ascii",0,4)!=="LSA1") throw Error("Invalid LevelSpec compiler interchange");
    const lengths=[4,8,12].map(i=>header.readUInt32LE(i));
    if(lengths.reduce((n,l)=>n+l,16)!==(await file.stat()).size) throw Error("Incomplete LevelSpec compiler interchange");
    const sections=[];
    for(const length of lengths) sections.push(await read(length));
    return sections;
  } finally {await file.close();}
}

/** Read local graphics and view companions from the same names used by the saved editor project. */
async function projectSettings(input, names) {
  const base = await realpath(dirname(resolve(input)));
  const record = input.endsWith(".studio.json") ? JSON.parse(await readFile(input,"utf8")) : null;
  const result = Object.create(null);
  async function load(name, required) {
    const entry = record ? record.assets[name] : name;
    if (!entry) {
      if (required) throw Error("Missing camera sequence companion " + name);
      return;
    }
    let file;
    try { file = await realpath(resolve(base,entry)); }
    catch (error) { if (!required && !record && error.code === "ENOENT") return; throw error; }
    const local = relative(base,file);
    if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) throw Error("Project companion escapes source directory: " + name);
    result[name] = await readFile(file);
  }
  for (const name of names) await load(name, false);
  const presentation = result[worldProjectSettingsAsset] && JSON.parse(new TextDecoder().decode(result[worldProjectSettingsAsset]));
  if (presentation?.cameraSequence) {
    for (const name of sequenceCompanions(parseCameraSequence(presentation.cameraSequence))) await load(name, true);
  }
  if (!result[studioPostProcessingAsset]) {
    const sourceFile = await realpath(record ? resolve(base, record.entry) : resolve(input));
    const local = relative(base, sourceFile);
    if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) throw Error("Project entry escapes source directory.");
    const profile = resolveStudioPostProcessing(await readFile(sourceFile, "utf8"));
    if (profile) result[studioPostProcessingAsset] = new TextEncoder().encode(JSON.stringify(profile));
  }
  return result;
}

/** Dispatch the editor's asset handoff and the rest of the LevelSpec authoring CLI. */
export async function main([command,...args]) {
  if (command === "export") return await exportPack(args);
  if (!command || command === "--help" || command === "-h") {
    console.log("LevelSpec level authoring\n  levelspec export <level.aml|project.studio.json> --out <level.ssproject|level.sspack> [--json]");
    return await runNative(["--help"]);
  }
  return await runNative([command,...args]);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) {
    if (process.argv[2] === "export" && process.argv.includes("--json")) {
      console.log(JSON.stringify({command:"export",success:false,error:{message:error.message},diagnostics:[]}));
    } else console.error(error.message);
    process.exitCode = 1;
  }
}
