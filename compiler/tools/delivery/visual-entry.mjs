import { packNodeProvenance } from "./pack-node-provenance.mjs";
import { restoreNodeProvenance } from "../../adapters/three/src/nodeProvenance.ts";

export function readCityEntry(bytes) {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "glTF" || bytes.readUInt32LE(4) !== 2
    || bytes.readUInt32LE(8) !== bytes.length || bytes.toString("ascii", 16, 20) !== "JSON"
    || 20 + bytes.readUInt32LE(12) > bytes.length) throw Error("Expected a complete glTF 2 binary entry.");
  const end = 20 + bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString("utf8", 20, end));
  const compactProvenance = json.extras?.superspec?.nodeProvenance !== undefined;
  restoreNodeProvenance(json);
  return { json, tail: bytes.subarray(end), compactProvenance };
}

export function entryBytes(json, tail, { compactProvenance = false } = {}) {
  const output = compactProvenance ? packNodeProvenance(json) : json;
  const text = Buffer.from(JSON.stringify(output)), padded = (text.length + 3) & ~3;
  const bytes = Buffer.alloc(20 + padded, 0x20);
  bytes.write("glTF"); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(bytes.length + tail.length, 8);
  bytes.writeUInt32LE(padded, 12); bytes.write("JSON", 16); text.copy(bytes, 20);
  return Buffer.concat([bytes, tail]);
}

/** glTF resources and file references in the published WorldSpec records. */
export function cityCompanionUris(json) {
  const uris = new Set();
  const { architecture, nodeProvenance, gameObjects } = json.extras?.superspec ?? {};
  const collect = (value, key = "") => {
    // Prefab keys resolve inside the embedded world. Its component configuration is host data.
    if (value === architecture || value === nodeProvenance || value === gameObjects) return;
    // Embedded textures may use their original source path as a display name.
    if (typeof value === "string" && key !== "name" && (key === "uri" || value.includes("/"))
      && !/^[a-z][a-z\d+.-]*:/i.test(value) && /\.(?:bin|png|jpe?g|webp|ktx2|json|glb)$/i.test(value)) uris.add(value);
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) collect(child, key);
  };
  collect(json);
  return uris;
}
