import { copyFile, mkdir, readdir, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

/** Stage a LevelSpec source revision alongside its local editable assets, then publish the entry. */
export async function stageLevel(directory, output, settings = {}) {
  const revision = "sources/" + randomUUID();
  const target = join(dirname(output),revision);
  await mkdir(target,{recursive:true});
  const assets = {};
  const names = await readdir(directory);
  for (const name of names) {
    if (!/\.(?:glb|png|webp|jpe?g|ktx2|(?:prefab|geometry|grass|tree|lighting|style)\.json|(?:lighting|material)\.ts)$/.test(name) &&
        !(name.startsWith(".superspec-") && name.endsWith(".json"))) continue;
    await copyFile(new URL(name,directory),join(target,name));
    assets[name] = revision + "/" + name;
  }
  for (const [name,source] of Object.entries(settings)) {
    if (name.split("/").some(part => !/^[\w.-]+$/.test(part) || part === "." || part === ".."))
      throw Error("Invalid project companion path: " + name);
    await mkdir(dirname(join(target,name)),{recursive:true});
    await writeFile(join(target,name),source);
    assets[name] = revision + "/" + name;
  }
  await copyFile(new URL("scene.aml",directory),join(target,"scene.aml"));
  const manifest = {schemaVersion:1,kind:"world",entry:revision + "/scene.aml",assets,lighting:null};
  const temporary = output + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary,JSON.stringify(manifest,null,2) + "\n",{flag:"wx"});
    await rename(temporary,output);
  } finally { await rm(temporary,{force:true}); }
  return output;
}
