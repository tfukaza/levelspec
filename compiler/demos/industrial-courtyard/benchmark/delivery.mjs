import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { latestProjectLighting, matchesProjectLighting } from "../../../tools/lighting/project.mjs";

const readJson = async path => JSON.parse(await readFile(path, "utf8"));

export async function findDeliveries(directory, tiers, id) {
  const { project, latest } = await latestProjectLighting(directory).catch(error => {
    if (error.code === "ENOENT") throw Error(`No published Courtyard project at ${directory}. Run npm run lighting:build first.`, { cause: error });
    throw error;
  });
  if (!latest) throw Error("The selected project has no published lighting build.");
  if (!await matchesProjectLighting(project, latest.inputs)) throw Error("The saved project changed. Build lighting again before benchmarking.");
  const generation = join(directory, latest.generation);
  const receipt = await readJson(join(generation, "receipts/delivery.json"));
  const deliveries = {};
  for (const tier of tiers) {
    const entry = latest.tiers[tier];
    const bytes = receipt.bundles?.[tier]?.deliveryBytes;
    if (!entry || !entry.startsWith(`tiers/${tier}/`) || extname(entry) !== ".glb"
      || entry.split("/").some(part => !part || part === "." || part === ".." || /[\\:]/.test(part))
      || !Number.isSafeInteger(bytes) || bytes <= 0 || !(await stat(join(generation, entry))).isFile())
      throw Error(`Invalid published ${tier} delivery in ${latest.generation}.`);
    deliveries[tier] = { entry: `./delivery/${id}/${entry}`, bytes };
  }
  return { generation, latest, deliveries, postProcessing: project.postProcessing };
}

const contentTypes = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".css": "text/css",
  ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".ktx2": "image/ktx2",
  ".woff2": "font/woff2",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
};

export async function serve(site, generations) {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const delivery = /^\/delivery\/([^/]+)\/(.*)$/.exec(path);
      const root = delivery ? generations.get(delivery[1]) : site;
      if (!root) { response.writeHead(404).end(); return; }
      const relative = delivery ? delivery[2] : path === "/" ? "index.html" : path.slice(1);
      const file = resolve(root, relative);
      if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
      const details = await stat(file);
      if (!details.isFile()) { response.writeHead(404).end(); return; }
      response.writeHead(200, { "Content-Type": contentTypes[extname(file)] ?? "application/octet-stream",
        "Content-Length": details.size, "Cache-Control": "no-store" });
      if (request.method === "HEAD") response.end();
      else await pipeline(createReadStream(file), response);
    } catch {
      if (!response.headersSent) response.writeHead(404).end();
      else response.destroy();
    }
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  return server;
}
