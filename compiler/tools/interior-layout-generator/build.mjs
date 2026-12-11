import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const output = new URL("../../generated/interior-layout-generator/", import.meta.url);
const { output: files } = await build({
  root, configFile: false, logLevel: "warn",
  build: {
    write: false, modulePreload: false, cssCodeSplit: false,
    assetsInlineLimit: file => file.endsWith(".woff2") ? true : undefined,
  },
});
const script = files.find(file => file.type === "chunk" && file.isEntry);
const stylesheet = files.find(file => file.fileName.endsWith(".css"));
const index = files.find(file => file.fileName === "index.html");
if (!script || !stylesheet || !index || files.length !== 3) {
  throw new Error("The offline study expects a single page, script, and stylesheet.");
}
const html = String(index.source)
  .replace(/<script type="module"[^>]*src="[^"]+"[^>]*><\/script>/,
    () => `<script type="module">${script.code.replace(/<\/script/gi, "<\\/script")}</script>`)
  .replace(/<link rel="stylesheet"[^>]+>/, () => `<style>${stylesheet.source}</style>`);
await mkdir(output, { recursive: true });
const destination = new URL("index.html", output);
await writeFile(destination, html);
console.log(fileURLToPath(destination));
