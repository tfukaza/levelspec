/** Recover a prefab's authored near/far switch when its compiled coverage spans editable children.
 * A switch is lifted only when every visual draw on each affected child is accounted for. */
export function restorePrefabLods(visual, groups, definitions) {
  const doc = visual.doc, record = doc.extras?.worldSpecAssemblyLods;
  if (!record) return;
  const sceneRoot = doc.nodes[doc.scenes[doc.scene ?? 0].nodes[0]];
  function draws(roots) {
    const result = new Set(), pending = new Set(roots);
    for (const index of pending) {
      const node = doc.nodes[index];
      if (node.mesh !== undefined) result.add(index);
      for (const child of [...node.children ?? [], ...node.extensions?.MSFT_lod?.ids ?? [], ...node.extras?.worldSpecReducedChildren ?? []])
        pending.add(child);
    }
    return result;
  }
  record.groups = record.groups.filter(assembly => {
    const level = assembly.levels[0];
    if (!assembly.cameraOnly || assembly.levels.length !== 1 || !(level.distance > 0) || level.screenCoverage !== undefined) return true;
    const key = [...definitions].find(([, id]) => assembly.id.startsWith(id + "/"))?.[0];
    const prefab = groups.get(key);
    if (!prefab) return true;
    const hostPath = assembly.id.slice(definitions.get(key).length + 1, assembly.id.lastIndexOf("/"));
    const host = prefab.byPath.get(hostPath)?.node;
    const id = assembly.id.split("/").at(-1);
    if (!host || [...host.components, ...host.children ?? []].some(node => node.id === id)) return true;
    const near = draws(assembly.coveredNodes), far = draws(level.nodes);
    const nearIds = [], farIds = [];
    let nearCount = 0, farCount = 0;
    for (const child of host.children ?? []) {
      const path = hostPath + "/" + child.id;
      const local = [...prefab.byPath.values()].filter(part => part.path === path || part.path.startsWith(path + "/"))
        .flatMap(part => part.visual);
      if (!local.length) continue;
      if (local.every(i => near.has(i))) { nearIds.push(child.id); nearCount += local.length; }
      else if (local.every(i => far.has(i))) { farIds.push(child.id); farCount += local.length; }
      else if (local.some(i => near.has(i) || far.has(i))) return true;
    }
    if (!nearIds.length || farIds.length !== 1 || nearCount !== near.size || farCount !== far.size) return true;
    host.components.push({ id, type: "render.lod", config: { near: nearIds, far: farIds[0], distance: level.distance,
      sourceId:assembly.id, coveredSourceIds:assembly.coveredSourceIds } });
    // The native component owns replacement visibility. Make its detached source meshes ordinary editable draws.
    (sceneRoot.children ??= []).push(...level.nodes);
    for (const index of level.nodes) {
      const parents = visual.parents.get(index) ?? [];
      parents.push(doc.scenes[doc.scene ?? 0].nodes[0]);
      visual.parents.set(index, parents);
    }
    return false;
  });
}
