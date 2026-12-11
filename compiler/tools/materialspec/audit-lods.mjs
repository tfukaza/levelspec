import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { libraryAssets } from "../libraries.mjs";
import { studioExecutable } from "../native-executable.mjs";

// Bind each finish by catalog identity on a receiver. Measure the material chains
// on the exported primitives and count distinct bound images at each level.
const out = resolve(process.argv[2] ?? "generated/catalog-lod-review/material-export");
const resolution = Number(process.argv[3] ?? 256);
if (!Number.isSafeInteger(resolution) || resolution < 16) throw Error("Expected a swatch resolution of at least 16.");
await mkdir(out, { recursive: true });
const receiver = join(out, "receiver.geometry.json");
// Older catalog recipes use project-relative texture names, as in the extended Test Scene.
const assets = libraryAssets();
await mkdir(join(out, "textures"), { recursive: true });
for (const { key, path } of assets.filter(asset => asset.key.startsWith("@standard/textures/")))
  await copyFile(path, join(out, "textures", basename(key)));
const cli = studioExecutable();
const rows = [];

function imageCosts(doc, bin, material) {
  const pbr = material.pbrMetallicRoughness ?? {};
  const textures = [pbr.baseColorTexture, pbr.metallicRoughnessTexture, material.normalTexture,
    material.emissiveTexture, material.occlusionTexture].filter(Boolean);
  const images = new Set(textures.map(slot => doc.textures[slot.index].source));
  let pixels = 0;
  for (const index of images) {
    const image = doc.images[index];
    const view = doc.bufferViews[image.bufferView];
    const bytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    if (image.mimeType === "image/png") pixels += bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
    else if (image.mimeType === "image/jpeg") {
      // JPEG markers start after SOI. SOF segments carry the dimensions.
      let at = 2;
      while (at + 9 < bytes.length && ![0xc0, 0xc1, 0xc2].includes(bytes[at + 1])) at += 2 + bytes.readUInt16BE(at + 2);
      if (at + 9 >= bytes.length) throw Error("Cannot read JPEG dimensions.");
      pixels += bytes.readUInt16BE(at + 5) * bytes.readUInt16BE(at + 7);
    } else throw Error(`Unsupported image type ${image.mimeType}`);
  }
  return { textures: images.size, pixels };
}

for (const { key, path: file } of assets.filter(asset => asset.key.endsWith(".material.ts"))) {
  const source = await readFile(file, "utf8");
  const kind = /export default (\w+)\(/.exec(source)?.[1] ?? "helper";
  const row = { key, kind };
  rows.push(row);
  if (kind !== "defineMaterial" && kind !== "defineImageMaterial") continue;
  try {
    const entry = kind === "defineImageMaterial" ? "builtin:" + basename(file, ".material.ts") : key;
    await writeFile(receiver, JSON.stringify({ format: "studiospec-geometry", version: 1, id: "surface-receiver",
      parts: [{ id: "panel", generator: { kind: "box", size: [1, 0.1, 1] },
        slots: { top: "surface", bottom: "surface", side: "surface" } }],
      slots: { surface: { entry } } }));
    const glb = execFileSync(cli, ["glb", receiver, "--resolution", String(resolution), "--textures", "png"],
      { maxBuffer: 256 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const end = 20 + glb.readUInt32LE(12);
    const doc = JSON.parse(glb.toString("utf8", 20, end));
    const indices = new Set(doc.meshes.flatMap(mesh => mesh.primitives.map(prim => prim.material)));
    row.bindings = [...indices].map(index => {
      const near = doc.materials[index];
      return [index, ...(near.extensions?.MSFT_lod?.ids ?? [])]
        .map(i => imageCosts(doc, glb.subarray(end + 8), doc.materials[i]));
    });
    const expected = /\blods\s*:\s*\[|"lods"\s*:\s*\[/.test(source);
    if (expected && !row.bindings.some(chain => chain.length > 1)) throw Error("Export omitted the declared material LODs.");
  } catch (error) {
    row.error = error.stderr?.toString().trim() || error.message;
    console.error(key, row.error.slice(0, 250));
  }
}
const failures = rows.filter(row => row.error).length;
const report = join(out, "costs.json");
await writeFile(report, JSON.stringify({ resolution, failures, rows }, null, 2) + "\n");
console.log(`${rows.length} catalog sources, ${failures} export errors. ${relative(process.cwd(), report)}`);
if (failures) process.exitCode = 1;
