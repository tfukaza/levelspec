import { defineConfig, normalizePath, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bundledComponentSources, componentFiles } from "../tools/asset-pack/gameplay-sources.mjs";
import { officeStarter } from "./plugins/buildings/office-starter.ts";
import courtyardProjects from "./demos/industrial-courtyard/projects.json" with { type: "json" };

/** Bake the same source modules as the CLI into the browser editor at build time. */
function gameplayModules(): Plugin {
  const moduleId = normalizePath(resolve("../tools/asset-pack/gameplay-sources.mjs"));
  return {
    name: "levelspec-bundled-gameplay",
    enforce: "pre",
    async load(id) {
      if (normalizePath(id) !== moduleId) return;
      for (const file of Object.values(componentFiles)) this.addWatchFile(file);
      const sources = await bundledComponentSources();
      return "export async function bundledComponentSources() { return " + JSON.stringify(sources) + "; }";
    },
  };
}

/** Fail the native viewer build if a browser compiler becomes reachable from any editor. */
function nativeBoundary(): Plugin {
  return {
    name: "superspec-native-viewer-boundary",
    generateBundle() {
      for (const id of this.getModuleIds()) {
        if (/(?:^|\/)generated\/wasm(?:-threaded)?\/|\/runtime\/(?:authoring|compiler|foliage|recipe)-worker\.ts/.test(id.replaceAll("\\", "/")))
          this.error("Native viewer imported a browser compiler: " + id);
      }
    },
  };
}

/** Bundle the authored Standard demo or an explicitly supplied stage. */
function industrialCourtyard(): Plugin {
  const directory = "demos/industrial-courtyard";
  const stage = resolve(process.env.SUPERSPEC_COURTYARD_DEMO ?? directory);
  const content = new Map<string, Buffer>();
  for (const { id } of courtyardProjects) {
    const folder = `projects/${id}`;
    const entry = "project.studio.json";
    const record = JSON.parse(readFileSync(resolve(stage, folder, entry), "utf8")) as { entry: string; assets: Record<string, string>; lighting: string | null };
    if (record.lighting !== null) throw Error(`Bundle the editable courtyard starter for ${id} before publishing its lighting.`);
    for (const file of new Set([entry, record.entry, ...Object.values(record.assets)])) {
      content.set(`${directory}/${folder}/${file}`, readFileSync(resolve(stage, folder, file)));
    }
  }
  return {
    name: "superspec-industrial-courtyard",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = request.url?.split("?")[0].replace(/^\//, "") ?? "";
        const bytes = content.get(name);
        if (!bytes) return next();
        response.setHeader("Content-Type", name.endsWith(".json") ? "application/json" : "application/xml");
        response.end(bytes);
      });
    },
    generateBundle() {
      for (const [fileName, source] of content) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

export default defineConfig(({ mode }) => {
  const native = mode === "native";
  return {
    // One three.js: the linked SuperSpec adapter would otherwise resolve its own copy, and `instanceof` checks fail across them.
    resolve: { dedupe: ["three"], alias: [
      ...(native ? [{ find: /^(?:\.\.?\/)+compiler-host\.ts$/, replacement: resolve("editor/native-host.ts") }] : []),
    ] },
    base: "./",
    root: "editor",
    publicDir: false,
    plugins: [gameplayModules(), industrialCourtyard(), officeStarter(), ...(native ? [nativeBoundary()] : [])],
    server: { host: "127.0.0.1", fs: { allow: [".."] }, headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } },
    build: { outDir: `../generated/${native ? "native-viewer" : "rust-editor"}`, emptyOutDir: true, rollupOptions: { input: {
      native: "editor/native.html", editor: "editor/index.html", preview: "editor/preview.html",
      plaza: "editor/plaza.html",
      material: "editor/material.html", item: "editor/geometry.html",
      play: "editor/play.html", game: "editor/gate-game.html", office: "editor/office.html",
    } } },
    worker: { format: "es", plugins: () => [gameplayModules()] },
  };
});
