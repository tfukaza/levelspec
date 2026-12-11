/** Mark fixed draw roots whose entire source set belongs to one declared building.
 * Keeping siblings in place preserves indexed references, transforms and draw order. */
export function annotateBuildingGroups(doc) {
  const meta = doc.extras?.superspec;
  const objects = new Map((meta?.architecture?.objects ?? []).map(object => [object.id, object]));
  const buildings = new Set([...objects.values()].filter(object => object.attributes?.["building-role"] === "building").map(object => object.id));
  const placements = meta?.gameObjects?.placements ?? [];
  for (const assembly of doc.extras?.worldSpecAssemblyLods?.groups ?? []) {
    if (!assembly.cameraOnly || !assembly.coveredSourceIds?.length) continue;
    const placement = placements.find(p => assembly.coveredSourceIds.every(id => id.startsWith(p.id + "/")));
    if (placement) buildings.add(placement.id);
  }
  if (!buildings.size) return 0;
  function building(id) {
    while (id) {
      const object = objects.get(id);
      if (object?.attributes?.dynamic) return;
      if (buildings.has(id)) return id;
      const owner = object?.assemblies?.find(assembly => buildings.has(assembly));
      if (owner) return owner;
      const end = id.lastIndexOf("/");
      if (end < 0) return;
      id = id.slice(0, end);
    }
  }
  const owners = new Map();
  function classify(index) {
    if (owners.has(index)) return owners.get(index);
    const node = doc.nodes[index], extras = node.extras ?? {};
    const members = new Set();
    if (node.mesh !== undefined) {
      const batch = extras.batchPlacementOwners ?? extras.worldSpecStaticBatch?.sources?.map(source => source.objectId)
        ?? extras.superspecDrawGroup?.sources?.map(source => source.objectId);
      const ids = batch ?? (extras.superspecDrawGroup || node.extensions?.EXT_mesh_gpu_instancing ? [] : [extras.objectId]);
      if (!ids.length) members.add(null);
      for (const id of ids) members.add(building(id) ?? null);
    }
    if (node.skin !== undefined || node.camera !== undefined || node.extensions?.KHR_lights_punctual || extras.dynamic) members.add(null);
    for (const child of [...node.children ?? [], ...node.extensions?.MSFT_lod?.ids ?? []]) {
      const owner = classify(child);
      if (owner !== undefined) members.add(owner);
    }
    const owner = members.size > 1 ? null : members.values().next().value;
    owners.set(index, owner);
    return owner;
  }
  let marked = 0;
  function annotate(index) {
    const node = doc.nodes[index], owner = classify(index);
    if (owner) {
      (node.extras ??= {}).superspecLodGroup = owner;
      marked++;
    } else {
      for (const child of node.children ?? []) annotate(child);
    }
  }
  for (const root of doc.scenes[doc.scene ?? 0].nodes ?? []) annotate(root);
  return marked;
}
