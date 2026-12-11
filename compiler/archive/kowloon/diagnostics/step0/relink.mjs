// Copy a packed entry into a new directory, pointing its external buffers and images back at the source
// directory, so the copy can be rebaked without duplicating the source data.
// Usage: node relink.mjs SOURCE.glb DEST.glb
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { entryBytes } from "../city-lod.mjs";

const [source, destination] = process.argv.slice(2).map(path => resolve(path));
const glb = await readFile(source);
const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
const prefix = relative(dirname(destination), dirname(source)).replaceAll("\\", "/");
let count = 0;
for (const list of [json.buffers ?? [], json.images ?? []])
  for (const item of list) if (item.uri && !/^[a-z]+:/i.test(item.uri)) { item.uri = prefix + "/" + item.uri; count++; }
if (glb.length > 20 + glb.readUInt32LE(12)) throw Error("Embedded binary chunk not supported by this helper.");
await mkdir(dirname(destination), { recursive: true });
await writeFile(destination, entryBytes(json));
console.log(`Relinked ${count} URIs into ${destination}`);
