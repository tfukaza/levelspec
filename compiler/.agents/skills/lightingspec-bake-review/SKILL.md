---
name: lightingspec-bake-review
description: Use when choosing a SuperSpec LightingSpec profile, reviewing a lighting bake, or diagnosing unexpected shadows, bounce light, or reflections in a SuperSpec scene.
---

# LightingSpec bake review

Apply the mixed-scene directives in `docs/LOD.md` when optimizing SuperSpec. Use resolved geometry and capabilities across asset sources. Check receiver bounds and probe coverage on transformed imports and instances in the assembled scene, including assets without generator metadata.

For SuperSpec LOD work, read **Shared authoring and review directives** in `docs/LOD.md` from the SuperSpec repository root. Apply them when checking receiver placement, surface sharing, probe selection and bake density across renditions.

- Start with the intended lighting look. If the request comes with a screenshot, identify the exact face or object and reproduce its view. Record the lighting profile, graphics tier, and whether the view is live or baked.
- Compare the same view in Studio and in the baked scene. Choose **Inspect lighting** and click the marked surface. Read its direct sun, indirect light, and reflection sources. For a bright wall, check whether anything blocks the sun. For dark metal, look for a local capture or a rough reflection from nearby light.
- Review a fixed prop where it actually sits. If a lighting problem looks shared, compare the same prop in a sunny and a sheltered spot. Include a movable copy when the issue affects movable props. Report which view and lighting effect expose the problem.
- Keep the approved lightmap detail. If a bake fails at the chosen density, preserve those settings in the repro and report the page or surface that failed. Review the completed bake at the intended tier and use both WebGL and WebGPU when checking a renderer change.

See the LightingSpec guide in `crates/lightingspec/README.md` and Published static lighting in `docs/EXPORTS.md` from the SuperSpec root.
