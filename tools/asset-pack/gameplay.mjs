import { bindProjectModules } from "@superspec/studio/project";

import { bundledComponentSources } from "./gameplay-sources.mjs";

/** Only the implementations used by actual object components travel with this level. */
export async function bindGameplay(pack) {
  const sources = await bundledComponentSources();
  const available = Object.fromEntries(Object.keys(sources).map(type => [type,pack.id + "/modules/" + type]));
  const assets = bindProjectModules(pack.assets, available);
  const modules = {};
  for (const [type,id] of Object.entries(available)) {
    if (!assets.some(asset => asset.bindings["module:" + type] === id)) continue;
    const entry = type + ".mjs";
    assets.push({id,kind:"resource",entry,files:{[entry]:new TextEncoder().encode(sources[type])},bindings:{}});
    modules[type] = id;
  }
  return {...pack,assets,modules};
}
