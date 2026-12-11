import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const invoke = promisify(execFile);
const repository = fileURLToPath(new URL("../", import.meta.url));

async function npm(args, cwd) {
  const bundled = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  const entry = process.env.npm_execpath || (process.platform === "win32"
    ? await access(bundled).then(() => bundled, () => undefined) : undefined);
  try {
    return await invoke(entry ? process.execPath : process.platform === "win32" ? "npm.exe" : "npm",
      entry ? [entry, ...args] : args, { cwd, windowsHide: true, timeout: 180000 });
  } catch (error) {
    throw new Error(`npm ${args[0]} failed in ${cwd}\n${error.stdout ?? ""}${error.stderr || error.message}`, { cause: error });
  }
}

/** Pack and install Super Render in an independent npm project for a bench or a consumer check. */
export async function installRenderPackage(directory, { tarball, three = "0.186.0", types = false } = {}) {
  directory = resolve(directory);
  await mkdir(directory, { recursive: true });
  if (tarball) tarball = resolve(tarball);
  else {
    const destination = await mkdtemp(join(directory, "pack-"));
    const { version } = JSON.parse(await readFile(join(repository, "adapters/three/package.json"), "utf8"));
    await npm(["run", "pack:render", "--", destination], repository);
    tarball = join(destination, `superspec-render-${version}.tgz`);
  }
  const project = await mkdtemp(join(directory, "consumer-"));
  const manifest = join(project, "package.json");
  await writeFile(manifest, JSON.stringify({ name: "super-render-consumer", version: "1.0.0", private: true, type: "module" }));
  await npm(["install", "--save-exact", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline", tarball, `three@${three}`,
    ...(types ? [`@types/three@${three.split(".").slice(0, 2).join(".")}`] : [])], project);
  const resolveInstalled = createRequire(manifest).resolve;
  const installed = JSON.parse(await readFile(resolveInstalled("@superspec/render/package.json"), "utf8"));
  const entry = join(project, "renderer.mjs");
  await writeFile(entry, 'export * from "@superspec/render";\n');
  return { project, tarball, version: installed.version, api: await import(pathToFileURL(entry).href) };
}
