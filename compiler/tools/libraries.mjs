// Shipped asset roots and their public namespaces come from the catalog inventory.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../crates/engine/src/", import.meta.url));
const inventory = JSON.parse(readFileSync(new URL("../crates/catalog/libraries.json", import.meta.url), "utf8"));

function files(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1).flatMap(entry =>
    entry.isDirectory() ? files(join(directory, entry.name))
      : entry.name.startsWith(".") || entry.name === "README.md" || entry.name === "provenance.json" ? []
      : [join(directory, entry.name)]);
}

/** Every library file: `{ key, path }`, where `path` is absolute. */
export function libraryAssets() {
  const roots = inventory.flatMap(([library, directories]) =>
    directories.map(directory => [library, join(source, directory)]));
  return roots.flatMap(([library, root]) => files(root).map(path => ({
    key: `@${library}/${relative(root, path).replaceAll("\\", "/")}`, path,
  })));
}

/** The absolute path of a library file by its key. */
export function libraryPath(key) {
  const found = libraryAssets().find(asset => asset.key === key);
  if (!found) throw new Error(`No library asset ${key}.`);
  return found.path;
}

/** A shipped style by the key a lighting record names it with (`@standard/illustration`). */
export function shippedStyle(key) {
  return JSON.parse(readFileSync(libraryPath(`${key}.style.json`), "utf8"));
}

/** Shipped material modules for source imports. */
export function materialModules() {
  return Object.fromEntries(libraryAssets().filter(asset => asset.key.endsWith(".material.ts"))
    .map(asset => [asset.key, readFileSync(asset.path, "utf8")]));
}

const importPath = /\bfrom\s+"([^"]+)"/g;

/** Resolves an import the way the compiler does: `@` paths from their library's root, others beside `from`. */
export function resolveImport(from, path) {
  const pieces = path.startsWith("@") ? [] : from.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") pieces.pop(); else if (part && part !== ".") pieces.push(part);
  }
  const key = pieces.join("/");
  return key.endsWith(".ts") ? key : key + ".ts";
}

/** `modules` plus every library module they import, directly or through other library modules. */
export function withLibraryImports(modules, library = materialModules()) {
  const result = { ...modules };
  const pending = Object.keys(result);
  while (pending.length) {
    const name = pending.pop();
    for (const [, path] of (result[name] ?? "").matchAll(importPath)) {
      if (path.startsWith("@superspec/")) continue;
      const key = resolveImport(name, path);
      if (!(key in result) && key in library) { result[key] = library[key]; pending.push(key); }
    }
  }
  return result;
}
