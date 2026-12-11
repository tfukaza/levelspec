import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const headless = new URL("../../generated/headless/", import.meta.url);

/** Content identity of the executable and the headless code this pixel route actually uses. */
export async function bakeInputIdentity(studio, host, artifacts = headless) {
  const bundles = [new URL("cpu.js", artifacts)];
  if (host) bundles.push(new URL("core.js", artifacts));
  const sources = [studio, ...bundles,
    new URL("./bake-identity.mjs", import.meta.url), new URL("./host.mjs", import.meta.url),
    new URL("./native-stdio.mjs", import.meta.url),
    new URL("./package-lock.json", import.meta.url), new URL("../../package-lock.json", import.meta.url)];
  const hash = createHash("sha256");
  for (const path of sources) hash.update(createHash("sha256").update(await readFile(path)).digest());
  if (host) hash.update(host.gl.getParameter(host.gl.RENDERER)).update(host.gl.getParameter(host.gl.VERSION));
  else hash.update("native-cpu-pixels-v2");
  return hash.digest("hex");
}
