import { lstat, mkdir, realpath, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// These development mounts expose the installed source SDK to compiler-side build tools.
// Production levels and SuperSpec projects contain their own assets and never open these paths.
const compiler = fileURLToPath(new URL("../", import.meta.url));
const installed = await realpath(fileURLToPath(new URL("../../node_modules/superspec", import.meta.url)));
const directories = [
  "adapters/three", "studiospec/src", "studiospec/three", "plugins/treespec",
  "tools/architecture",
  ...["asset-kernels", "codec", "dxr", "export", "geometry", "graphics", "lightingspec", "material-compute", "model", "types", "transport"].map(name => "crates/" + name)
];
for (const directory of directories) {
  const source = await realpath(join(installed, directory));
  const destination = join(compiler, directory);
  await mkdir(dirname(destination), { recursive: true });
  try {
    await symlink(source, destination, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error.code !== "EEXIST" || !(await lstat(destination)).isSymbolicLink() || await realpath(destination) !== source) {
      throw new Error("Cannot mount installed SuperSpec directory at " + destination, {cause:error});
    }
  }
}
