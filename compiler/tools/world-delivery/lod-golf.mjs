import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { copyImmutable } from "../delivery/immutable-file.mjs";
import { compareLodScreenshot } from "./lod-image-comparison.mjs";
import { cachedCoreTextureLod } from "./city-texture-lod.mjs";
import { measureAsset } from "./lod-cost.mjs";

const usage = `LOD golf tools
  npm run lod:mesh -- close.glb candidates.glb 0.5,0.15 0.01,0.03 --geometry
  npm run lod:golf -- texture source.png out-dir --role color|data|normal --divisors 2,4,8
  npm run lod:golf -- assembly set-id --host room --covers table,seat-a,seat-b --member-levels 1,2 [--distances 18,50]
  npm run lod:golf -- inspect asset.glb [candidate.glb ...] [--scene N] [--material-level 0..8] [--leaves]
  npm run lod:golf -- image reference.png candidate.png [--region x,y,width,height] [--blur-sigma pixels]

inspect and image write JSON to stdout. Geometry scene indices for lod:mesh are
level * originalSceneCount + originalSceneIndex. See docs/LOD.md#lod-golf.`;
const [command, ...args] = process.argv.slice(2);

function integer(value, name, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return;
  const n = Number(value);
  if (!value.trim() || !Number.isSafeInteger(n) || n < 0 || n > maximum) throw Error("Invalid " + name);
  return n;
}

async function run() {
  if (!command || command === "--help" || command === "help") return console.log(usage);
  if (command === "assembly") {
    const {values, positionals} = parseArgs({args, allowPositionals:true, options:{
      host:{type:"string"}, covers:{type:"string"}, "member-levels":{type:"string"}, distances:{type:"string"},
    }});
    const [id] = positionals, members = values.covers?.split(",") ?? [];
    const levels = values["member-levels"]?.split(",").map(n => integer(n, "member level", 8)) ?? [];
    const distances = values.distances?.split(",").map(Number);
    const ids = [id, values.host, ...members];
    if (positionals.length !== 1 || !members.length || new Set(ids).size !== ids.length
      || ids.some(s => !s || !/^[a-zA-Z_][a-zA-Z0-9_.:/-]*$/.test(s))
      || !levels.length || levels.length > 8 || levels.some((v,i) => i > 0 && v <= levels[i-1])
      || (distances && (distances.length !== levels.length || distances.some((v,i) => !Number.isFinite(v) || v <= (distances[i-1] ?? 0)))))
      throw Error(usage);
    const rows = levels.map((level,i) => `  <lod${distances ? ` distance="${distances[i]}"` : ""} member-level="${level}"/>`);
    return console.log([`<assembly-lod id="${id}" host="${values.host}" covers="${members.join(" ")}">`, ...rows, "</assembly-lod>"].join("\n"));
  }
  if (command === "inspect") {
    const {values, positionals} = parseArgs({args, allowPositionals:true, options:{
      scene:{type:"string"}, "material-level":{type:"string"}, leaves:{type:"boolean"},
    }});
    if (!positionals.length) throw Error(usage);
    const options = {sceneIndex:integer(values.scene, "scene index"),
      materialLevel:integer(values["material-level"], "material level", 8), leaves:values.leaves};
    const report = [];
    for (const file of positionals) report.push(await measureAsset(file, options));
    return console.log(JSON.stringify(report, null, 2));
  }
  if (command === "image") {
    const {values, positionals} = parseArgs({args, allowPositionals:true, options:{region:{type:"string"}, "blur-sigma":{type:"string"}}});
    if (positionals.length !== 2) throw Error(usage);
    const region = values.region?.split(",").map(n => integer(n, "pixel coordinate"));
    if (region && region.length !== 4) throw Error("Expected x,y,width,height.");
    const [reference, candidate] = await Promise.all(positionals.map(file => readFile(file)));
    const sigma = values["blur-sigma"] === undefined ? undefined : Number(values["blur-sigma"]);
    return console.log(JSON.stringify(await compareLodScreenshot(reference, candidate, region, sigma), null, 2));
  }
  if (command === "texture") {
    const {values, positionals} = parseArgs({args, allowPositionals:true, options:{role:{type:"string"}, divisors:{type:"string"}}});
    const [file, directory] = positionals, role = values.role;
    const divs = values.divisors?.split(",").map(n => integer(n, "texture divisor"));
    if (positionals.length !== 2 || !["color", "data", "normal"].includes(role) || !divs?.length || divs.length > 8
      || divs.some((d, i) => d <= (divs[i - 1] ?? 1))) throw Error(usage);
    const bytes = await readFile(file), metadata = await sharp(bytes).metadata();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const results = [];
    let lastSize = [metadata.width, metadata.height];
    for (const divisor of divs) {
      const size = [Math.max(1, Math.floor(metadata.width / divisor)), Math.max(1, Math.floor(metadata.height / divisor))];
      if (size.every((side, i) => side === lastSize[i])) throw Error("Two requested texture levels have identical dimensions.");
      lastSize = size;
    }
    for (const reduction of divs) {
      const image = await cachedCoreTextureLod(bytes, metadata, {reduction, profile:role, space:role === "color" ? "srgb" : "linear",
        normalizeNormals:role === "normal", sourceSha256:digest}, join(directory, ".lod-cache"));
      const path = join(directory, basename(file, extname(file)) + "-" + role + "-" + image.width + "x" + image.height + ".png");
      await copyImmutable(image.imagePath, path);
      results.push({path, width:image.width, height:image.height, encodedBytes:image.byteLength, sha256:image.artifactSha256});
    }
    return console.log(JSON.stringify(results, null, 2));
  }
  throw Error(usage);
}
try { await run(); } catch (error) { console.error(error.message); process.exitCode = 1; }
