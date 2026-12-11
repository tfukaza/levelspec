import { build } from "vite";
import { copyFile, mkdir, access } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = resolve(process.argv[2] ?? join(root, "generated/object-build"));
const nodeDir = dirname(process.execPath);
const license = [join(nodeDir, "LICENSE"), join(nodeDir, "../LICENSE"), join(nodeDir, "../share/doc/node/LICENSE")];
const notice = (await Promise.all(license.map(path => access(path).then(() => path, () => null)))).find(Boolean);
if (!notice) throw new Error("Locate the Node distribution LICENSE before packaging its runtime");
await mkdir(target, {recursive:true});
await build({root, configFile:false, publicDir:false, build: {ssr:"studiospec/build-object.mjs", target:"node24",
  outDir:target, emptyOutDir:false, rollupOptions:{output:{entryFileNames:"build-object.mjs"}}}});
await copyFile(process.execPath, join(target, process.platform === "win32" ? "node.exe" : "node"));
await copyFile(notice, join(target, "NODE-LICENSE"));
