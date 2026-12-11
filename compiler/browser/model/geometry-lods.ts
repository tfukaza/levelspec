import { MAX_GEOMETRY_LOD_GROUPS, MAX_GEOMETRY_LOD_LEVELS } from "./limits.ts";
export interface GeometryLodLevel { distance: number; meshes?: string[]; batches?: string[]; reducedBatches?: string[]; screenCoverage?: number }
export interface GeometryLodGroup { id: string; levels: GeometryLodLevel[]; useProjectDistance?: boolean }
export interface AssemblyLodGroup {
  id: string;
  coveredSourceIds: string[];
  cameraOnly?: boolean;
  levels: { distance?: number; screenCoverage?: number; memberLevel?: number; meshes?: string[]; batches?: string[] }[];
}
type Source = { geometryLods?: GeometryLodGroup[]; assemblyLods?: AssemblyLodGroup[];
  meshes: { id: string; visible: boolean }[]; batches?: { id: string; visible: boolean }[] };

/** Validate independently of any rendering policy or collision selection. */
export function validateGeometryLods(source: Source): void {
  const groups = source.geometryLods ?? [];
  if (source.geometryLods === undefined && source.assemblyLods === undefined) return;
  if (!Array.isArray(groups) || groups.length > MAX_GEOMETRY_LOD_GROUPS) throw Error("Invalid geometry LOD groups.");
  const meshes = new Map(source.meshes.map(mesh => [mesh.id, mesh.visible]));
  const batches = new Map((source.batches ?? []).map(batch => [batch.id, batch.visible]));
  const identities = new Set<string>(), members = new Set<string>();
  for (const group of groups) {
    if (!group || typeof group.id !== "string" || !group.id || identities.has(group.id)
      || group.useProjectDistance !== undefined && typeof group.useProjectDistance !== "boolean"
      || !Array.isArray(group.levels) || group.levels.length < 2 || group.levels.length > MAX_GEOMETRY_LOD_LEVELS) throw Error("Invalid geometry LOD group identity or levels.");
    identities.add(group.id);
    const coverage = group.levels[0]?.screenCoverage !== undefined;
    for (const [i, level] of group.levels.entries()) {
      if (!level || !Number.isFinite(level.distance) || (i === 0 ? level.distance !== 0 : level.distance <= group.levels[i - 1].distance)
        || (level.screenCoverage !== undefined) !== coverage || coverage && (!Number.isFinite(level.screenCoverage)
          || level.screenCoverage! < 0 || level.screenCoverage! > 1 || i < group.levels.length - 1 && level.screenCoverage === 0
          || i > 0 && level.screenCoverage! >= group.levels[i - 1].screenCoverage!)) throw Error("Invalid geometry LOD selection thresholds.");
      const meshIds = level.meshes ?? [], batchIds = level.batches ?? [];
      if (!Array.isArray(meshIds) || !Array.isArray(batchIds) || !meshIds.length && !batchIds.length) throw Error("Empty geometry LOD level.");
      for (const [ids, known] of [[meshIds, meshes], [batchIds, batches]] as const) for (const id of ids) {
        if (typeof id !== "string" || known.get(id) !== true || members.has(id)) throw Error("Unknown, hidden or overlapping geometry LOD member.");
        members.add(id);
      }
      const reduced = level.reducedBatches;
      if (reduced !== undefined) {
        if (!Array.isArray(reduced) || !reduced.length && !meshIds.length || new Set(reduced).size !== reduced.length)
          throw Error("Empty or overlapping reduced geometry LOD level.");
        for (const id of reduced) {
          if (typeof id !== "string" || batches.get(id) !== true || members.has(id) && !batchIds.includes(id))
            throw Error("Unknown, hidden or overlapping reduced geometry LOD member.");
          members.add(id);
        }
      }
    }
  }
  const assemblies = source.assemblyLods ?? [], covered = new Set<string>();
  if (!Array.isArray(assemblies) || assemblies.length > MAX_GEOMETRY_LOD_GROUPS) throw Error("Invalid assembly LOD groups.");
  for (const group of assemblies) {
    if (!group || typeof group.id !== "string" || !group.id || identities.has(group.id)
      || group.cameraOnly !== undefined && typeof group.cameraOnly !== "boolean"
      || !Array.isArray(group.coveredSourceIds) || !group.coveredSourceIds.length
      || !Array.isArray(group.levels) || !group.levels.length || group.levels.length > 8) throw Error("Invalid assembly LOD group.");
    identities.add(group.id);
    for (const id of group.coveredSourceIds) {
      if (typeof id !== "string" || !id || covered.has(id)) throw Error("Invalid or overlapping assembly coverage.");
      covered.add(id);
    }
    let distance = 0, coverage = 1;
    const hasDistance = group.levels[0]?.distance !== undefined, hasCoverage = group.levels[0]?.screenCoverage !== undefined;
    for (const l of group.levels) {
      if (!l || (l.distance !== undefined) !== hasDistance || (l.screenCoverage !== undefined) !== hasCoverage
        || l.memberLevel !== undefined && (!Number.isInteger(l.memberLevel) || l.memberLevel < 0 || l.memberLevel > 8)
        || l.distance !== undefined && !(l.distance > distance && l.distance <= 1e6)
        || l.screenCoverage !== undefined && !(l.screenCoverage >= 0 && l.screenCoverage < coverage)
        || !(l.meshes?.length || l.batches?.length)) throw Error("Invalid assembly LOD thresholds or empty replacement.");
      distance = l.distance ?? distance; coverage = l.screenCoverage ?? coverage;
      for (const [ids, known] of [[l.meshes ?? [], meshes], [l.batches ?? [], batches]] as const) {
        if (!Array.isArray(ids)) throw Error("Invalid assembly replacement list.");
        for (const id of ids) {
          if (!known.has(id) || members.has(id)) throw Error("Unknown or multiply-owned assembly replacement.");
          members.add(id);
        }
      }
    }
  }
}
