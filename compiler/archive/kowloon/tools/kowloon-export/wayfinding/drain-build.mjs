// Adapter for callers of the old survey-to-GLB tool. The compiled ItemSpec owns the shape.
import { mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { copyToDocument, unweld } from "@gltf-transform/functions";
import { runNativeBinary } from "../../headless/native-stdio.mjs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
if (process.argv.length !== 3) throw Error("Supply the drain GLB output path.");
const { count, floor, module: length, origin, width } = JSON.parse(Buffer.concat(chunks));
if (!Array.isArray(origin) || origin.length !== 3 || ![count, length, width, ...origin].every(Number.isFinite))
  throw Error("The drain station requires a finite origin, module count, length and width.");
const destination = resolve(process.argv[2]);
const temporary = await mkdtemp(join(dirname(destination), ".drain-"));
const aml = join(temporary, "drain.aml"), output = join(temporary, "drain.glb");
try {
  await writeFile(aml, `<architecture version="1" id="passage-drain"><city><passage-drain id="grate"
    position="${origin.join(" ")}" modules="${count}" module-length="${length}" bed-width="${width}"/></city></architecture>`);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const native = await io.readBinary(await runNativeBinary(process.env.RUST_CLI ?? "superspec", ["glb", aml, "--textures", "png", "--no-uv"]));
  await native.transform(unweld());
  const assets = native.getRoot().listMeshes();
  const doc = new Document();
  const copies = copyToDocument(doc, native, assets);
  // This interface originally returned one unindexed inspection mesh in AML coordinates.
  const catalog = JSON.parse(await readFile(new URL("../../../crates/engine/src/worldspec/themes/kowloon/assets/materials/fixtures/metal-finishes.json", import.meta.url)));
  const merged = doc.createMesh("Lift-out slotted castings");
  for (const asset of assets) {
    const mesh = copies.get(asset);
    for (const primitive of mesh.listPrimitives()) {
      const material = primitive.getMaterial();
      material.setName(catalog.surfaces[material.getName()].label);
      merged.addPrimitive(primitive);
    }
    mesh.dispose();
  }
  const root = doc.createNode("Passage drain on " + floor).setRotation([-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  root.addChild(doc.createNode("Wall-foot drain").setMesh(merged));
  doc.createScene("Lower arcade drain").addChild(root);
  await io.write(output, doc);
  await rename(output, destination);
} finally {
  await rm(aml, { force: true });
  await rm(output, { force: true });
  await rmdir(temporary);
}
