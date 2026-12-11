import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "./build.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
if (!process.env.CARGO_TARGET_DIR) throw Error("Set CARGO_TARGET_DIR to the shared external Cargo build directory.");
const report = process.argv[2] === "--report";
const resolution = Number(report ? process.env.RESOLUTION ?? 256 : 256);
const { glb, project } = buildProject(resolution);
delete project.assets;
const parent = join(root, "generated", "verification");
mkdirSync(parent, { recursive: true });
const fixture = mkdtempSync(join(parent, "rustwater-occlusion-"));
const glbPath = join(fixture, "test-scene.glb");
const projectPath = join(fixture, "test-scene.studio.json");

try {
  writeFileSync(glbPath, glb);
  writeFileSync(projectPath, JSON.stringify(project));
  const args = ["test", "--locked", "-p", "superspec-engine", "--lib", "authoring::occlusion::tests::washroom", "--", "--ignored"];
  if (report) args.push("--nocapture");
  const { error, status } = spawnSync("cargo", args, {
    cwd: root, stdio: "inherit", windowsHide: true,
    env: { ...process.env, SUPERSPEC_OCCLUSION_FIXTURE: fixture, SUPERSPEC_OCCLUSION_REPORT: report ? "1" : "0", RESOLUTION: String(resolution) },
  });
  if (error) throw error;
  process.exitCode = status ?? 1;
} finally {
  rmSync(projectPath, { force: true });
  rmSync(glbPath, { force: true });
  rmdirSync(fixture);
}
