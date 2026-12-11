import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = process.env.SUPERSPEC_TEXTURE_TEST_CLI;
const run = promisify(execFile);

test("legacy material commands publish native opal maps and cabinet artwork at the supplied destinations", { skip: !cli }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-recipe-compat-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runEntry = (file, destination) => run(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), destination],
    { env: { ...process.env, SUPERSPEC_MATERIALS: cli } });
  const lensReference = join(directory, "native lens");
  const cabinetReference = join(directory, "native cabinet");
  const lens = join(directory, "nested", "lens output");
  const cabinet = join(directory, "renamed cabinet art.png");
  await mkdir(lens, { recursive: true });
  await writeFile(join(lens, "keep.txt"), "unrelated");
  await writeFile(join(lens, "batten-opal.png"), "old");
  await writeFile(cabinet, "old");
  await Promise.all([
    run(cli, ["ribbed-opal-cover", lensReference]),
    run(cli, ["cabinet-markings", cabinetReference]),
    runEntry("./bake-batten-lens.mjs", lens),
    runEntry("./bake-cabinet-markings.mjs", cabinet),
  ]);
  const maps = await readdir(lensReference);
  assert.equal(maps.length, 4);
  assert.deepEqual((await readdir(lens)).sort(), [...maps, "keep.txt"].sort());
  for (const file of maps) assert.deepEqual(await readFile(join(lens, file)), await readFile(join(lensReference, file)));
  assert.equal(await readFile(join(lens, "keep.txt"), "utf8"), "unrelated");
  assert.deepEqual(await readFile(cabinet), await readFile(join(cabinetReference, "cabinet-markings.png")));
});
