---
name: itemspec-authoring
description: Use when authoring or reviewing a reusable SuperSpec prop or construction part as a StudioSpec prefab, including its shape, attachments, finish slots, collision, or distance variants.
---

# StudioSpec prop authoring

For reference-driven geometry, use the evidence, construction planning, and independent comparison stages of the [3D Modeling Harness](https://github.com/tfukaza/3d-modeling-harness). Apply them to the editable prefab and mesh resource and its Studio or exported renders. Compare difficult silhouettes and joints against original references before repeating their construction across a set.

For fixed architecture, use the [building-junction directives](references/street-level-buildings.md#corners-panels-and-pilasters) for real-world assembly references and independent fit review. Apply the full [street-level building review](references/street-level-buildings.md) when the player sees the facade at walking distance.

Apply the mixed-scene directives in `docs/LOD.md` when optimizing SuperSpec. Use resolved geometry and capabilities across asset sources. Verify shared geometry and finish reuse beside a custom StudioSpec mesh. Keep placement transforms and collision independent even when GPU storage is shared.

For SuperSpec LOD work, read **Shared authoring and review directives** in `docs/LOD.md` from the SuperSpec repository root. Apply them to the silhouette, attachment and cost of each prop rendition. Use the [LOD golf workflow](../../../docs/LOD.md#lod-golf) when authoring distance levels or tuning their cost and appearance.

When a prop repeats across a scene or contributes to a distant assembly, apply the [assembly optimization reference](../lod-golf/references/assembly-optimization.md) to preserve prototype reuse, attachment detail, and independent visibility.

- Publish a reusable prop and its companion files in the owning StudioSpec catalog family. Open it by its canonical key from the prefab picker and check any nested parts or imported mesh.
- Develop a new visual design at Ultra first. Use construction photos or drawings, or make an image-generated paintover of the prototype. Resolve profiles, seams, fasteners, bevels, and finish at the closest intended view, then inspect the part in the assembled scene. Develop simpler renditions after the close version reads well, following the shared LOD directives.
- Give a physically continuous part connected geometry through its bends and corners. Keep moving and separately fitted pieces at their actual assembly boundaries. Inspect the resolved mesh and exported result for doubled skins or seams created by intersecting primitives.
- Use [surface seams](../../../crates/engine/src/geometry_recipes/definition/README.md#surface-seams) to recover slab, cladding and coating joints on continuous receivers. Anchor repeated lines across neighboring treads or panels, specify which faces they cover, and retain physical rebates, open joints and silhouette changes in geometry. Review close grazing light, corners, and near-to-far LOD.
- For curved glazed architecture, use each panel's chord and prescribe the cap seat at its joint with the adjoining panel. Use bent profiles where the installed part is continuous. Verify native wall face identity through openings and joins, separate facade-plane and gameplay wall ownership, and include the closed seam and a street-level look along the curve in the review.
- Turn meaningful variation into prefab or mesh parameters. Set useful size ranges in metres, derive the fit and hardware placement from those dimensions, and expose finish or tint separately. Where markings belong, offer named decal or marking choices or seed-driven variation. Test a size change and a finish or marking change, including their effects on attachments and canonical collision.
- Decide how the item should fit its surroundings and which dimensions, options, and finishes a designer needs to change. Start with the closest **Sample item** in Item Studio, or use **Open GLB** for a supplied model. Work in metres and check which way the item faces at its attachment point.
- Keep UV orientation and physical scale consistent as each part resizes, repeats, or rotates. Use the part’s local construction axes for directional finishes and meter-scaled charts for tileable materials. Check a broad face, a return, and a rotated and resized instance with a numbered asymmetric grid at a known physical pitch. Inspect the actual receiver and the exported scene for stretching, mirroring, or unintended quarter-turns.
- Assign reusable MaterialSpec finishes to the intended slots. Try a finish change, a size change, and an optional part in the configurations where each matters. A finish-only edit should leave the shape and mounts where they were. Check joints and finish assignments after a size or part change.
- Use the attachment and collision views when the item mounts to another part or affects movement. Preview relevant distance variants and check the silhouette and mounting point as detail changes.
- Place the item in context. A wall socket, for example, should sit flush, face the room, and keep its cable connection when rotated. Judge its baked lighting in the assembled set. If a shipped map uses the item, inspect the affected placements in its game delivery.

See the Item workflow in `docs/AUTHORING.md` and the map update workflow in `docs/WORLDSPEC-WORKFLOW.md` from the SuperSpec root.
