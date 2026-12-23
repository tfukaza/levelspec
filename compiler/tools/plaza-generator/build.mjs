import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../../editor/", import.meta.url));
const target = fileURLToPath(new URL("../../generated/plaza-generator/", import.meta.url));
const { output } = await build({
  root,
  configFile: false,
  logLevel: "warn",
  build: {
    rollupOptions: { input: join(root, "plaza.html") },
    write: false, modulePreload: false, cssCodeSplit: false,
    assetsInlineLimit: file => file.endsWith(".woff2") ? true : undefined,
  },
});
const index = output.find((item) => item.fileName === "plaza.html");
const script = output.find((item) => item.type === "chunk" && item.isEntry);
const stylesheet = output.find((item) => item.fileName.endsWith(".css"));
if (output.length !== 3 || !index || !script || !stylesheet) {
  throw new Error("The standalone blueprint expects one page, one script and one stylesheet.");
}
const html = String(index.source)
  .replace(/<script type="module"[^>]*src="[^"]+"[^>]*><\/script>/,
    () => `<script type="module">${script.code.replace(/<\/script/gi, "<\\/script")}</script>`)
  .replace(/<link rel="stylesheet"[^>]+>/, () => `<style>${stylesheet.source}</style>`);
await mkdir(target, { recursive: true });
const destination = join(target, "index.html");
await writeFile(destination, html);
console.log(destination);
