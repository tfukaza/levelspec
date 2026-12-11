---
name: superspec-pipeline-review
description: Review SuperSpec rendering, baking, delivery, and authoring workflows. Diagnose performance regressions and compare renderers on matched workloads.
---

# SuperSpec pipeline review

Apply the mixed-scene directives in `docs/LOD.md` when optimizing SuperSpec. Use resolved geometry and capabilities across asset sources. Test shared optimizations with a rotated custom mesh, a second placement and a generated object. Preserve untagged single-level imports and independent collision, lighting and selection.

For SuperSpec LOD work, read **Shared authoring and review directives** in `docs/LOD.md` from the SuperSpec repository root. Apply them when tracing detail selection, comparing equivalent output or measuring a delivered scene. Use the [LOD golf workflow](../../../docs/LOD.md#lod-golf) when authoring distance levels or tuning their cost and appearance.

A designer should be able to express the intended result in the spec and use the normal Studio, build, and delivery controls. When an agent repeatedly gets stuck, a skill starts teaching pipeline internals, or several scenes need the same workaround, investigate it as a possible SuperSpec defect. Check the documented workflow and the authored inputs before deciding what needs revision.

- Reproduce the problem through the normal entry point with the intended look, texture density, and graphics tier. Find the first stage that loses the intended result or repeats work. Keep the repro small and capture evidence from the affected scene.
- Fix verified defects in the shared SuperSpec code that owns them. Put reliable defaults, validation, useful diagnostics, and resource handling there so ordinary builds catch the issue. For example, fix shadow artifacts in the shared filter and handle oversized lightmaps by paging at the authored density.
- Verify the fix through the original workflow and a focused regression check. For performance, compare equivalent output and measure the stage that changed. For render changes, compare the affected views and backends.
- When an opaque part casts a shadow but vanishes from the color pass, inspect the browser's shader compile and link diagnostics on the affected backend. Count active fragment samplers against the actual device limit. Share bindings for identical textures while preserving the authored UV and channel reads.
- Keep the individual spec skills written for a human designer. Describe the choice they need to make, the control they use, and how to tell it worked. When a shared fix is outside the current task, report the repro and the owning code as a separate finding.

For bundle scaling, retain prototype-local vertices and material charts through export when the placement preserves their physical meaning. Rebind live receiver frames at the placed transform. Separate geometry cache entries when their receiver or lightmap metadata differs, while sharing identical underlying buffer views. Verify the consumer actually reads the right frame after loading two rotated or translated copies. Keep source identity and exact selection stable if compacting placement records. Verify old files, portable glTF, and the normal Super Render loader path. Report shared bytes, placement overhead, lighting and gameplay resources separately from GPU draw batches.

Measure the final published tier after texture packing and node filtering. Hydrate compact source records for edits, then rebuild their node indices from the surviving placements at publication. Verify the selected placement and its source span after the rewrite. Count true resource URIs separately from source metadata.

For prop and building batching, apply the [assembly optimization reference](../lod-golf/references/assembly-optimization.md) to validate current receiver bindings, early traversal, and order-only image comparisons.

## Investigating render-time changes

Capture the actual camera using Studio **Profiler → Capture** or a shot from **Benchmark sequence**. Save the JSON with the scene revision, drawing-buffer size, active backend, display tier and resolved settings. Give hardware runs an exclusive GPU window. For a runtime switch, alternate warmed modes on one device and compare two identical controls to measure drift. For a delivery change, alternate matched packages and verify their images, camera poses and visible work.

Account for the difference in milliseconds per completed frame. Use the throughput lap to locate submission, queue wait, final drain and remaining work. Queue wait includes notification and browser scheduling. Read GPU pass timestamps on their own timeline. For a submission difference, inspect the opaque and transparent lists, then the per-draw preparation, binding and encoding. Compare each replay with its plain control, keep the measured overhead and show any unexplained remainder. A trace locates time spent. To assign a cause, vary the suspected operation while holding the visible work fixed.

### Diagnosing renderer throughput gaps

For a large or unexplained gap, use the [renderer performance investigation guide](references/render-performance.md). Establish matched work and clean completed-frame timing. Map the baseline difference across CPU preparation and submission, GPU passes, and resource or scheduling stalls. Use focused controls to locate the expensive stage, then remeasure the remainder. Compare with the pinned peer implementation where it gives you a testable alternative. Repeat useful changes on the lit moving route across the relevant scene types and preserve the authored features.

When a scene renders many small static parts, test spatial grouping at a scale that can move frame time before focusing on per-draw improvements. Hold shader and texture representation fixed when attributing the gain to grouping.

When a delegated benchmark informs the next experiment, inspect its raw evidence and follow the largest unexplained interval through the actual callers. Split work by what triggered it, what repeated, and what had to change to make it necessary. Ask the agent for the next discriminating measurement with a matched control. Keep causal claims and the unexplained remainder explicit.

For decal batching, compare source draws, grouping on original textures and a new atlas independently. Test repeated and unique images, a full wall and a partial view at matched pixel coverage. Record uploaded and resident bytes, visible triangles, completed frame time and its trial spread. Fewer draws can save CPU while time moves into queue waits or while a larger group draws more off-screen geometry. [Profiler fields](../../../docs/graphics-settings.md#viewport-profiler) · [Worked decal comparison](../../../docs/plans/surface-decals.md#measured-draw-savings)

Follow the repository's `AGENTS.md` for ownership and use `docs/TESTING.md` to choose checks.
