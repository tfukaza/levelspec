const fixedComponents = new Set(["render.group", "render.lod", "render.model", "render.boxes",
  "collision.model", "collision.boxes", "collision.prism", "game.marker"]);

/** Editable and baked exports agree on which native prefab placements own a fixed visual group. */
export function fixedPrefabGroup(root, visualPartCount) {
  if (visualPartCount < 2 && !root.components?.some(component => component.type === "render.group")) return false;
  function fixed(node) {
    return (node.components ?? []).every(component => !component.writes?.length && fixedComponents.has(component.type)) &&
      (node.children ?? []).every(fixed);
  }
  return fixed(root);
}

/** A merged or instanced draw belongs to a building only if every recorded source agrees. */
function drawSources(node) {
  const extras = node.extras ?? {};
  return extras.batchPlacementOwners ?? extras.worldSpecStaticBatch?.sources?.map(source => source.objectId)
    ?? extras.superspecDrawGroup?.sources?.map(source => source.objectId)
    ?? (extras.superspecDrawGroup || node.extensions?.EXT_mesh_gpu_instancing ? [] : [extras.objectId]);
}

/** Recover editable part ownership from the same compiler paths used when building native prefabs.
 * Instance batches can span multiple placements; each source contributes to its own prefab. */
function fixedPlacements(meta, nodes) {
  const parts = new Map(), candidates = [];
  for (const placement of meta?.placements ?? []) {
    const root = meta.prefabs?.[placement.prefab]?.root;
    if (!root || !(root.children?.length || root.components?.some(c => c.type === "render.group"))) continue;
    const candidate = {id:placement.id, root, visualParts:new Set()};
    candidates.push(candidate);
    function visit(node, path) {
      parts.set(path, {candidate, node});
      for (const child of node.children ?? []) visit(child, path + "/" + child.id);
    }
    visit(root, placement.id + "/__root");
    parts.set(placement.id, {candidate, node:root});
  }
  if (!parts.size) return [];
  const seen = new Set();
  for (const node of nodes) {
    if (node.mesh === undefined) continue;
    for (const id of drawSources(node)) {
      if (typeof id !== "string" || seen.has(id)) continue;
      seen.add(id);
      let path = id;
      while (path) {
        const part = parts.get(path);
        if (part) { part.candidate.visualParts.add(part.node); break; }
        const end = path.lastIndexOf("/");
        if (end < 0) break;
        path = path.slice(0, end);
      }
    }
  }
  return candidates.filter(candidate => fixedPrefabGroup(candidate.root, candidate.visualParts.size)).map(candidate => candidate.id);
}

/** Mark fixed draw roots whose entire source set belongs to one declared building.
 * Keeping siblings in place preserves indexed references, transforms and draw order. */
export function annotateBuildingGroups(doc) {
  const meta = doc.extras?.superspec;
  const objects = new Map((meta?.architecture?.objects ?? []).map(object => [object.id, object]));
  const buildings = new Set([...objects.values()].filter(object => object.attributes?.["building-role"] === "building").map(object => object.id));
  for (const placement of fixedPlacements(meta?.gameObjects, doc.nodes)) buildings.add(placement);
  const placements = meta?.gameObjects?.placements ?? [];
  const placementIds = new Set(placements.map(placement => placement.id));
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
      // A placement ID can itself contain slashes without belonging to the prefab at that prefix.
      if (placementIds.has(id)) return;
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
      const ids = drawSources(node);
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
