/** Installed only during a native submission inventory. Owners describe all source
 * placements touched by a command. Unresolved membership cannot earn draw savings. */
export function describeNativeDraw(renderObject, method, args) {
  const object = renderObject?.object, material = renderObject?.material;
  let state = "unknown";
  if (material) {
    state = "opaque";
    if (material.transparent || material.blending > 1) state = "blended";
    else if (material.alphaTest > 0 || material.alphaHash || material.alphaTestNode) state = "cutout";
  }
  const record = (owners, membership) => ({ state, owners, membership });
  if (!object) return record([], "unresolved");
  const data = object.userData ?? {}, direct = method === "draw" || method === "drawIndexed";
  const instanceOwners = data.batchPlacementOwners, batch = data.worldSpecStaticBatch;
  if (batch && instanceOwners) return record([], "unresolved");
  if (instanceOwners != null) {
    if (!Array.isArray(instanceOwners) || !direct) return record([], "unresolved");
    const first = args[method === "draw" ? 3 : 4] ?? 0, count = args[1] ?? 1;
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 0 || count < 1
      || instanceOwners.length !== object.count || first + count > instanceOwners.length) return record([], "unresolved");
    const owners = instanceOwners.slice(first, first + count);
    if (!owners.every(id => typeof id === "string" && id.length)) return record([], "unresolved");
    return record([...new Set(owners)].sort(), "instance-placements");
  }
  if (batch) {
    if (batch.version !== 1 || !Array.isArray(batch.sources) || !direct || material?.wireframe || object.isLine || object.isPoints) return record([], "unresolved");
    const first = args[2] ?? 0, count = args[0];
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 0 || count < 1 || first % 3 || count % 3)
      return record([], "unresolved");
    const lo = first / 3, hi = (first + count) / 3;
    let end = 0;
    const owners = new Set();
    for (const source of batch.sources) {
      if (!Number.isSafeInteger(source?.endTriangle) || source.endTriangle <= end) return record([], "unresolved");
      if (source.endTriangle > lo && end < hi) {
        if (typeof source.objectId !== "string" || !source.objectId.length) return record([], "unresolved");
        owners.add(source.objectId);
      }
      end = source.endTriangle;
      if (end >= hi) break;
    }
    return end >= hi && owners.size ? record([...owners].sort(), "triangle-ranges") : record([], "unresolved");
  }
  if (object.isBatchedMesh) return record([], "unresolved");
  let owner;
  for (let at = object; at; at = at.parent) {
    const actor = at.userData?.studioChoreographyOwner;
    if (typeof actor === "string" && actor) return record([actor], "choreography");
    const id = at.userData?.objectId;
    if (typeof id === "string" && id) owner ??= id;
  }
  return owner ? record([owner], "assembly") : record([], "unresolved");
}

/** Evaluate an authored replacement using whole native commands, including shared
 * instance and static batches only when the candidate covers every member. */
export function retiredColorDraws(inventory, replacedOwners, states) {
  const covered = new Set(replacedOwners), accepted = states && new Set(states);
  let retired = 0, sharedSurvivors = 0;
  for (const row of inventory) {
    if ((accepted && !accepted.has(row.state)) || !row.owners.length || row.membership === "unresolved") continue;
    if (row.owners.every(owner => covered.has(owner))) retired += row.draws;
    else if (row.owners.some(owner => covered.has(owner))) sharedSurvivors += row.draws;
  }
  return { retired, sharedSurvivors };
}

export function summarizeColorOwners(inventory) {
  const states = {}, exclusive = new Map();
  let sharedDraws = 0, unresolvedDraws = 0, total = 0;
  for (const row of inventory) {
    states[row.state] = (states[row.state] ?? 0) + row.draws;
    total += row.draws;
    if (!row.owners.length || row.membership === "unresolved") unresolvedDraws += row.draws;
    else if (row.owners.length > 1) sharedDraws += row.draws;
    else exclusive.set(row.owners[0], (exclusive.get(row.owners[0]) ?? 0) + row.draws);
  }
  return { total, states, sharedDraws, unresolvedDraws,
    rankedExclusive: [...exclusive].sort(([a, n], [b, m]) => m - n || a.localeCompare(b)) };
}

/** Request a one-frame draw of every active Three light shadow. Some older
 * viewers expose the scene and shadow map without the world-cache invalidator. */
export function forcePublishedShadowRefresh(view) {
  const lights = [];
  view.scene.traverseVisible(light => {
    if (light.isLight && light.castShadow && light.shadow) {
      light.shadow.needsUpdate = true;
      lights.push({ name: light.name, kind: light.type, size: light.shadow.mapSize.toArray() });
    }
  });
  view.renderer.shadowMap.needsUpdate = true;
  view.invalidateShadows?.();
  if (!lights.length) throw Error("Published scene has no visible casting lights to invalidate.");
  return { lights, worldCacheInvalidated: typeof view.invalidateShadows === "function" };
}
