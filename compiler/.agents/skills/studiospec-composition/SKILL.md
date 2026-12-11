---
name: studiospec-composition
description: Use when assembling a SuperSpec level in StudioSpec, placing independent props, opening a scene with its companion assets, or checking which lighting build is visible.
---

# StudioSpec composition

When a placement calls for authoring or reshaping a reference-driven model, use the [3D Modeling Harness](https://github.com/tfukaza/3d-modeling-harness) to review its construction and appearance. Keep the model in its owning authoring format and check a comparable view at its actual StudioSpec placement.

Apply the mixed-scene directives in `docs/LOD.md` when optimizing SuperSpec. Use resolved geometry and capabilities across asset sources. Include transformed custom meshes and repeated placements when checking clearance, lighting coverage and culling in the assembled project. A mesh without generator tags or detail variants must remain usable.

For SuperSpec LOD work, read **Shared authoring and review directives** in `docs/LOD.md` from the SuperSpec repository root. Apply them when inspecting mixed details in a scene, choosing a capture setting or verifying a published tier. Use the [LOD golf workflow](../../../docs/LOD.md#lod-golf) when authoring distance levels or tuning their cost and appearance.

- Start with the authored AML and its companion folder or the project's documented entry. Use BuildingSpec for the architecture and theme-generated dressing. Compose independent set dressing in StudioSpec at the intended position and orientation. Open the architecture by itself and then the assembled scene when checking what each layer contributes.
- Keep local materials, models, and lighting files with the authored inputs. Open the saved scene again and check the same view for missing items or finishes. Inspect attachments and clearances where props meet the building. Check collision and navigation separately when the set changes where players can move.
- Open the assembled world in native Studio and choose **Build lighting**. **Open baked scene** shows the selected graphics tier. Check that the independent props are in place. If one looks wrong, choose **Inspect lighting** and click it in the live or baked view.
- Say which result you checked and give its location. A live preview, a completed bake, a staged bundle, and an in-game check describe different results. Build again when Studio marks the lighting stale after scene edits.

## Mixed lighting for props

- Use ItemSpec `bakedLighting: "probes"` for fixed props that mainly pick up room bounce, and `"surface"` for lit recesses or other surfaces that depend on a tight lighting gradient. A fixed probe receiver still participates in the transport bake. Add close probe coverage where a placement spans a lighting boundary, and inspect for bands and leaks.
- Keep contact ambient occlusion active with `applyWhenBaked` when probe-lit props need definition at seams and floor contacts. This is a scene-wide LightingSpec effect. Compare it on and off from the same view. For a built-in light, also check the illuminated receiver and its falloff in the bake. Contact shading cannot recover that local bounce.

From the SuperSpec root, see `docs/STUDIO-PROJECTS.md` for saved folders and Published static lighting in `docs/EXPORTS.md` for staged GLB bakes.
