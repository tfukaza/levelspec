import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this script with npm run pack:render.");
const buildDirectory = resolve(root, "generated/super-render");
const destination = process.argv[2] ? resolve(process.argv[2]) : buildDirectory;
mkdirSync(buildDirectory, { recursive: true });
mkdirSync(destination, { recursive: true });
const buildRoot = realpathSync(buildDirectory);
const staging = mkdtempSync(join(buildRoot, ".pack-"));
try {
  const source = resolve(root, "adapters/three");
  const packageDirectory = join(staging, "adapters/three");
  mkdirSync(packageDirectory, { recursive: true });
  cpSync(join(source, "src"), join(packageDirectory, "src"), { recursive: true });
  for (const name of ["README.md", "build.mjs", "package.json", "tsconfig.json"]) {
    copyFileSync(join(source, name), join(packageDirectory, name));
  }
  copyFileSync(resolve(root, "LICENSE"), join(staging, "LICENSE"));
  const result = spawnSync(process.execPath, [npm, "pack", packageDirectory, "--pack-destination", destination], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (dirname(realpathSync(staging)) === buildRoot) rmSync(staging, { recursive: true, force: true });
}
