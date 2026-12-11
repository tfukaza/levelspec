import assert from "node:assert/strict";
import test from "node:test";
import { readArchive } from "@superspec/studio/archive";
import { readAmlSelection } from "../../editor/open-aml.ts";
import { saveLevelSource, worldManifest } from "../../editor/level-source-project.ts";

/** Simulate the same relative filenames Chromium supplies for a folder picker. */
function folderFile(path: string, contents: string | Uint8Array<ArrayBuffer>) {
  const file = new File([contents], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", {value: path});
  return file;
}

test("editable archive reopens with AML, named views, and nested companion bytes", async () => {
  const source = '<architecture id="station" version="1"><!-- north entrance --></architecture>';
  const assets = {
    ".superspec-project-settings.json": new TextEncoder().encode('{"views":[]}'),
    "parts/steel.prefab.json": new Uint8Array([0, 1, 128, 255]),
    "parts/STEEL.prefab.json": new Uint8Array([19]),
  };
  const archive = saveLevelSource({source, assets});
  const reopened = await readAmlSelection([new File([archive], "station.level.zip")], () => true);
  assert.equal(reopened.source, source);
  assert.deepEqual({...reopened.assets}, assets);
  const files = await readArchive(archive, () => {});
  const manifest = JSON.parse(new TextDecoder().decode(files.get("project.studio.json")));
  assert.notEqual(manifest.assets["parts/steel.prefab.json"].toLowerCase(), manifest.assets["parts/STEEL.prefab.json"].toLowerCase());
  assert.equal(new TextDecoder().decode(files.get(manifest.entry)), source);
  assert.deepEqual(files.get(manifest.assets["parts/steel.prefab.json"]), assets["parts/steel.prefab.json"]);
});

test("opening a staged project follows its active manifest, preserves logical names and reports a missing companion", async () => {
  const manifest = folderFile("site/project.studio.json", JSON.stringify({
    schemaVersion: 1, kind:"world", entry:"sources/new/scene.aml", assets:{"props/table.glb":"sources/new/table.bin"},lighting:null,
  }));
  const files = [manifest, folderFile("site/sources/old/scene.aml","old"), folderFile("site/sources/new/scene.aml","active")];
  await assert.rejects(readAmlSelection(files, () => true), /Missing World Studio source sources\/new\/table.bin/);
  files.push(folderFile("site/sources/new/table.bin",new Uint8Array([22])));
  const opened = await readAmlSelection(files, () => true);
  assert.equal(opened.source,"active");
  assert.deepEqual(Object.keys(opened.assets),["props/table.glb"]);
  assert.equal(opened.assets["props/table.glb"][0],22);
  await assert.rejects(readAmlSelection(files, () => false), {name:"AbortError"});
});

test("a world manifest accepts root-level sources and confines companions to the project directory", () => {
  const manifest = {schemaVersion:1, kind:"world", entry:"scene.aml", assets:{model:"props.glb"}, lighting:null};
  assert.deepEqual(worldManifest(manifest), manifest);
  for (const path of ["../elsewhere/props.glb", "/outside.glb", "C:/outside.glb"]) {
    assert.throws(() => worldManifest({...manifest, assets:{model:path}}), /invalid source path/);
  }
});
