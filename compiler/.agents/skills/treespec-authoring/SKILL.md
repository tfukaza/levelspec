---
name: treespec-authoring
description: Use when choosing, authoring, or reviewing SuperSpec TreeSpec trees, shrubs, or grass, including how they plant, read at a distance, and cast shadows.
---

# TreeSpec authoring

When modeling or substantially reshaping a specimen from reference, use the [3D Modeling Harness](https://github.com/tfukaza/3d-modeling-harness) for reference coverage and independent render comparison. Compare trunk structure, branch junctions, and crown envelope with the same seed and a comparable camera. Retain TreeSpec as the editable source.

Apply the mixed-scene directives in `docs/LOD.md` when optimizing SuperSpec. Use resolved geometry and capabilities across asset sources. Check planting clearance and culling beside transformed imported geometry. Keep placement bounds and shadow ownership when sharing foliage meshes.

For SuperSpec LOD work, read **Shared authoring and review directives** in `docs/LOD.md` from the SuperSpec repository root. Apply them to foliage group bounds, canopy coverage and distant draw cost. Use the [LOD golf workflow](../../../docs/LOD.md#lod-golf) when authoring distance levels or tuning their cost and appearance.

- Start with the planting role and the intended silhouette. Identify the actual specimen the theme places. For the Industrial Courtyard, check whether the chosen theme uses the Painterly or Photographic tree and whether the planting calls for the young or mature specimen.
- Preview the definition at its intended size and check it again in the assembled scene. Inspect where the trunk or grass meets the ground, the crown against the sky and architecture, and the bark and leaves at the distance a player will see them. Keep the seed fixed when comparing an edit.
- Walk from the nearest intended view to the far view. Check that the crown and trunk remain recognisable as detail changes, and check the shadow on the actual ground or wall. Use the intended graphics tier. When the asset is used by a shipped map, include its affected tiers in the comparison.

See Standard foliage in `crates/engine/src/treespec/README.md` and the map update workflow in `docs/WORLDSPEC-WORKFLOW.md` from the SuperSpec root.
