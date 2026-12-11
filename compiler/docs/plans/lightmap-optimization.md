# Scalable lightmap baking and delivery

This plan schedules the receiver and paging work from the
[baked lighting architecture](baked-lighting.md). It is the prerequisite for
[TreeSpec GI](treespec-gi.md). Keep surface lighting where it resolves visible
bounce and occlusion, use directional probes for small items and distant LODs, and
pack lightmaps by spatial region. The same rules apply to every theme and lighting
profile.

## Pre-change baseline

Before this change, the authored AML and staged GLB bake routes used automatic
chart density and rejected a result that needed multiple pages. That failure
happened before transport tracing. The lighting profile exposed `texelsPerMeter`,
but the unwrap used the packer's automatic density, so page size affected both
sampling density and capacity.

The completed Industrial Courtyard day review bakes isolate a second cost. Both used
a 1024 × 1023 lightmap, four bounces, a cap of 1024 paths per texel, a coarse 3.5 m
probe grid, and one 32-pixel reflection capture. The lightmap stage includes work
around tracing. The runs overlapped, so use these receipts to identify the dominant
stage, and use isolated runs for the comparison below.

| Day variant | Valid texels | Capped texels | Paths | Lightmap stage | Probe stage |
| --- | ---: | ---: | ---: | ---: | ---: |
| Photographic | 306,765 | 192,491 | 221.5 million | 387 s | 2.35 s |
| Painterly | 306,765 | 193,063 | 222.0 million | 395 s | 2.51 s |

Both reported `preview`. The probe times describe the coarse existing grid and
bounce-only format. The current lightmap planes use nine bytes per texel before
compression, mips, and runtime copies. A full square at 1024, 2048, or 4096 is 9,
36, or 144 MiB respectively. Larger pages can unblock a legacy build within the 4096
ceiling, while the durable plan budgets chart density and page capacity
independently. [WebGL resource binding](../../adapters/three/src/staticLighting.ts)

## Phase 0. Measure before tracing

- Add a shared planning report for both entry points that can stop after packing.
  Report receiver class and reason, effective texels per meter, chart count, usable
  and padded area, used and empty page area, probe count and coverage, and estimated
  bytes by region. Include the dominant source objects and a proposed page count
  even when legacy single-page export would fail. Report invalid input and budget
  failures with their owning source or staged mesh index.
- Record compile and material preparation, classification and packing, ray scene
  build, lightmap rasterization, tracing, stitching and dilation, probes,
  reflections, export, and upload separately. Report actual path counts, texel
  validity and sample caps, peak bake memory, shipped and transferred bytes, and
  decoded CPU and resident GPU bytes. Measure cold and warm runs on the same machine
  with an otherwise idle worker pool.
- Reuse the [compact Render Test Scene](../../tests/studio/test-scene/quick.aml) for
  routine checks. Extend its shared fixture with a bright exterior, thin wall and
  doorway into a dark room, a small item near the threshold, and repeated static
  props. Use one representative LevelSpec block with those same features for the
  first isolated comparison. Hold surviving architecture density, convergence
  settings, lights, materials, and camera constant between all-charted and hybrid
  runs. Record actual legacy density, then use that density in the fixed-density
  comparison so changes in resolution do not explain the gain.

## Phase 1. Budget receivers independently of contributors

| Receiver | Default |
| --- | --- |
| Floors, walls, ceilings, opening returns and other detail-critical architecture | Surface charts at the profile's physical density. Retain charts around doors, windows, contact shadows, and strong lighting gradients. |
| Individually placed static props, including compact or narrow pieces | Surface charts at the placed geometry. |
| Batched instances and distant representations | Shared directional probes. |
| Movable or skinned items, trees and grass | Shared directional probes. A compatible LOD may reuse charted data with the same UV mapping. Other LOD transitions use probes with a checked blend. |

- Resolve mobility, instance and LOD metadata before consulting reusable asset
  preferences. Fixed native architecture, props and unclassified static glTF
  geometry default to surface lighting. A tier can change density without
  reclassifying receivers. Published GLBs carry explicit asset preferences at
  the mesh, and both bake paths report their decisions independently of
  material UVs, collision, and navigation.
  [Unity contribution and reception](https://docs.unity.com/en-us/engine/6000.0/script-reference/unityengine/receivegi) ·
  [Unreal mobility defaults](https://dev.epicgames.com/documentation/en-us/unreal-engine/API/Runtime/Engine/ELightmapType) ·
  [Godot Lightmap GI](https://docs.godotengine.org/en/stable/tutorials/3d/global_illumination/using_lightmap_gi.html)
- Keep receiver selection separate from the ray scene. Ordinary static props moved
  to probes still occlude and contribute diffuse bounce if their material and
  visibility admit them to transport. Keep live direct-light and shadow policy
  independent of the receiver class. WorldSpec foliage contribution uses TreeSpec's
  later transport proxy.
- Evaluate sharing a receiving surface's baked light with small, fixed
  attachments. Use the placement and attachment transform to find the host
  surface and retain local charts where occlusion, orientation or incident
  light differs enough to affect the render. Compare to independently baked
  placements and count the chart texels and bytes saved.
- Give probe-lit receivers valid local sky and bounced diffuse light. Accumulate
  both in the shared gather and preserve the older additive bounce-only readers. A
  valid new probe sample owns diffuse sky and bounce in both renderers, with one
  contribution per light term and a defined legacy fallback outside valid coverage.
  Use visibility or compartment-aware interpolation at walls and openings. Mark
  invalid samples before interpolation and report coverage gaps instead of silently
  promoting nearby exterior light into sealed space. The current shared grid is
  regular. For large maps, plan sparse spatial bricks, retain the requested local
  spacing near occupied geometry, and refine near openings where visibility
  changes. Stream bricks independently of atlas pages.
  [Unity Adaptive Probe Volumes](https://docs.unity.com/en-us/engine/6000.3/manual/lighting-overview/lighting/probevolumes/concept) ·
  [Unreal Volumetric Lightmaps](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-lightmaps-in-unreal-engine)
  [Activision's light grid](https://research.activision.com/publications/archives/precomputed-lighting-in-call-of-dutyinfinite-warfare) ·
  [Unity probe validity and light leaks](https://docs.unity3d.com/Manual/urp/probevolumes-fixissues.html)
- Compare the two modes on the same block before selecting the default. Check
  interior and doorway exposure, lightmap detail on openings, prop shading, and the
  prop's shadow and bounce on its host. Keep valid charted geometry at matched
  density. If a prop loses unacceptable local detail, keep charts on that receiver
  or improve its local probe coverage.

## Phase 2. Pack spatial pages and keep transport shared

- Pack spatially coherent chart groups by block, floor, or interior. Use authored
  groups when present and stable world-space clusters elsewhere. Fix texels per
  meter independently of page dimensions. Pack spill pages, and split an oversized
  chart at stable surface seams with padding and seam handling. Reject an explicit
  budget that cannot be met with diagnostics about the charts and regions involved.
  Never shrink density implicitly to fit a page.
- Carry stable chart and page identity through export. A draw binds one page with
  page-local UV1. Split visual draws that span page boundaries while preserving
  triangle and source mapping, material UVs, tangents, object IDs and selectable
  provenance. Reconcile legitimate shared edges across pages in linear space and
  keep filtering and any shipped mips inside each chart's safe gutters. Canonical
  geometry, collision, route validation and coordinates stay independent of page
  bindings.
- Build the world ray scene and its acceleration structure once per physical bake
  and reuse them for surface pages, probes and reflection captures. Bin receiver
  triangles into their own page passes. World geometry contributes across page and
  region boundaries, so a page split alone cannot change transport. Bound the number
  of active pages and their working memory. Preserve deterministic sampling and
  output ordering across worker counts. Report progress, cap and validity per page,
  with cancellation and recovery between pages.
- Profile the texels still reaching the cap after the receiver split. Measure
  samples per texel by region and lighting condition. Evaluate cheaper invalid-texel
  rejection and better sampling for the dominant high-variance paths against the
  same convergence target and a higher-sample reference. Fix the smoke budget
  separately so capped previews stay quick and retain their `preview` status. Check
  dark interiors and colored bounce when tuning convergence, since a luminance-only
  threshold can miss changes in hue.
- Keep classification and packing identity separate from the scene transport and
  delivered artifacts. Include all pixel-affecting geometry, placements, materials,
  rig, settings and solver versions in transport identity. Reuse matching physical
  work across compatible tiers before scheduling more jobs, keep the current
  conservative whole-scene dependency where influence is unknown, and reuse
  independently keyed packaging work for unchanged output. Exposure, camera and
  runtime filters remain outside transport identity. Derive lower-tier mips from the
  same solution where charts and lighting terms allow it, and measure the reuse
  before replacing a separate mobile bake.

Receiver and probe work can run alongside page packing and resource-contract work
after the planner inputs and shared lighting terms are agreed. Integrate them
through both `superspec bake` entry points before publishing new defaults. Keep
offline tracing in the engine's authoring path, records in shared types and model,
publication in the CLI and exporter, and generated record bindings shared by WebGL
and WebGPU. WorldSpec and staged adapters translate their inputs to that contract.

## Phase 3. Publish independent pages and bound runtime cost

- Version the resource manifest so it can map draws to page IDs, spatial bounds and
  tier availability, and reference independent immutable transport and sun-mask
  resources. Migrate the staged GLB attach tool, the shared browser/game adapters,
  and consumer tier staging together. Keep existing flat and scene-scoped
  single-page deliveries readable. Publish resources before replacing the manifest,
  and retain the previous complete generation on failure.
- Each real-time tier loads only its page and mip set. Use local probes while a page
  is unavailable and hand off without adding ambient twice or popping across an
  opening. Track load, decode, upload, eviction and draw-binding costs
  independently. Start with independently loadable spatial pages and tier filtering.
  Add visibility-driven priority, prefetch and eviction if loading a tier's full
  page set exceeds its measured residency budget. High remains real-time. Ultra
  retains separate still-capture budgets and runs through the same architecture.
- Measure compression and more advanced streaming after the hybrid bake and basic
  page delivery are working. Compression changes transferred and shipped bytes.
  Streaming changes when bytes become resident. Verify both against their own
  budgets before adding complexity such as virtual texturing. Borrowed host texels,
  per-item self-lighting and large-scale dynamic GI remain follow-up work.
  [Epic's virtual-texture lightmap settings](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-texturing-settings-and-properties-in-unreal-engine)

## Acceptance and TreeSpec handoff

1. Publish the all-charted and hybrid receipts from the representative block.
   Track padded area, paths and cold lightmap time at matched architecture
   density and quality. Scalability is the rollout criterion. Larger scenes must
   add pages at the requested density. Time savings vary with receiver mix.
   Check warm reuse on identical requests and runtime-only filter edits. Use
   measured transfer and residency to decide when the runtime needs eviction.
2. Force two pages in a compact test and publish an authored and staged block that
   exceeds one page at the chosen density. Verify cross-page bounce and shadows,
   seams and mip isolation, no probe leak into the closed room, and old/new resource
   compatibility in WebGL and WebGPU. Check missing-page fallback, failed
   publication recovery, and matching collision and route results. Use the
   [focused render smoke](../TESTING.md#quick-render-check) for iteration. Reserve
   larger bakes and device-tier checks for the phase boundary.
3. Resume [TreeSpec GI](treespec-gi.md) after the hybrid bake and paged delivery
   pass these gates. Bind trees to the shared local sky and bounce probes first,
   then add one cached, LOD-independent bark and canopy transport proxy per resolved
   tree definition to the shared ray scene. A sunlit crown can bounce bounded green
   light onto lightmapped walls or nearby probe receivers, while a tree in darkness
   contributes zero. Verify the lit and shaded crowns in the compact fixture, then
   review the Industrial Courtyard under both day and night rigs.

The compact repeated-prop comparison used four 128-pixel pages at 16 texels/m.
Estimated padded area fell from 58,208 to 50,438 texels, and traced paths fell
from 717,376 to 681,392. The cold lightmap stage took 1.15 s and 0.85 s in the
two runs. Changing the tone map reused the physical result. These timings are
from one local comparison. The painterly courtyard review bake used nine pages
with a 512-pixel edge limit and kept 16 texels/m. The former one-page atlas for
this courtyard had an effective density of 7.24 texels/m. The current
photographic and painterly day plans both report nine pages at 16 texels/m
with two tree transport placements.

## Next round: native GPU lightmap tracing

The Painterly Day four-tier publication on December 3 took 1,202.5 seconds with a prepared material cache and three lighting transport cache misses. Summing the page receipts once per distinct lighting request gives 1,081.5 seconds of tracing, 0.20 seconds of receiver rasterization and 4.02 seconds of filtering. The first medium/high page alone took 788.5 seconds to trace. Medium and high share that result. At the time of this baseline, the native CLI used the Rust CPU estimator on a transport cache miss. GPU preview and runtime rendering are separate entry points. [Bake workflow](../../crates/cli/src/workflows/bake.rs) · [Lightmap gather](../../crates/engine/src/lighting/lightmap.rs) · [Sampling and transport](../../crates/engine/src/lighting/transport.rs)

1. **Measure one bake and three simultaneous bakes.** Replay the saved project at fixed settings on the RTX 5060 Ti. Keep the material cache warm and the lighting cache cold to isolate transport, then repeat with all caches cold for the user-visible result. Record time to first and last completion, per-bake latency, CPU time, paths per second, peak device memory and device-wide utilization. Record adapter, backend, GPU dispatch, upload, queue wait and readback in the bake receipt. GPU timestamps distinguish the baker's activity from Studio rendering. [GPU timing](https://learn.microsoft.com/en-us/windows/win32/direct3d12/timing)
2. **Prototype one production page.** Put the backend choice at the native bake boundary and keep the CPU evaluator as the reference. On Windows, try D3D12 compute with hardware ray queries when the adapter reports support. Feed it the same prepared triangles, instances, material transport values, light rig and receiver samples. Upload the scene once, build its ray acceleration structures once and trace a tile through sun visibility, indirect bounces, sky visibility and adaptive convergence entirely on-device. Read back finished tile estimates for the current filter, seam stitching and encoder. Start correctness checks in the Test Scene, then replay the expensive courtyard page, including setup and transfer time. [Hardware ray queries](https://learn.microsoft.com/en-us/windows/pix/gpu-captures/directx-raytracing)
3. **Keep the device supplied across jobs.** Batch occupied texels, submit multiple tiles ahead and compact unconverged samples between sampling rounds. Adapt tile size and queue depth to measured execution time and memory. CPU workers prepare upcoming tiles and finish completed ones concurrently. Preserve medium/high deduplication. For separate Studio bake processes, coordinate admission per physical adapter and compare one active GPU job against interleaved tiles from three jobs. Select the policy with the best total completion time and check individual job latency and editor responsiveness. Under memory pressure, reduce in-flight work or finish on CPU. Retain authored density, samples, bounce limits and warning-only project budgets.
4. **Validate and enable automatic selection.** Compare fixed-seed CPU and GPU ray hits, sun visibility, linear irradiance, convergence counts and delivered frames. Cover grazing and tied intersections, thin walls, alpha cutouts, transformed meshes, foliage instances and cross-page seams. Establish numeric tolerances against repeated CPU samples and a high-sample reference before accepting the GPU output. Keep backend and algorithm revisions in cache identity wherever results differ. Exercise cancellation, device loss, CPU retry, a warm reopen and all four tiers in WebGL and WebGPU. Publish only completed results. A supported, faster device should be selected by ordinary Studio builds without a project setting.

The proposed first target is at least 2× faster lightmap tracing and 1.5× faster end-to-end publication, measured as medians over three alternating CPU/GPU trials. For the recorded 1,202.5-second workload, halving tracing alone would yield roughly 662 seconds before new GPU overhead. Test three distinct jobs as well as duplicate requests. Extend the same transport backend to probes and reflections after remeasuring their share of elapsed time.

## GPU implementation and measured results

Studio automatically selects D3D12 inline ray queries for substantial lightmap builds on supported Windows x64 GPUs. Direct shadows, sky visibility, bounce paths and adaptive sampling run on the device. The GPU also handles contacts and thin geometry, using double-precision intersections where the triangle would lose precision in the hardware vertex format. The four graphics tiers use the same selection logic. Material authors need no annotations. In the initial lightmap release the CPU prepared receivers, reconstructed and encoded lightmaps, and baked probes and reflection captures. A missing or lost device can finish through the CPU estimator at the requested quality.

The following measurements used the saved Industrial Courtyard project with Painterly Day on an RTX 5060 Ti. Both cold publications missed the material and lighting caches and completed all four graphics tiers. Medium and high shared one lighting result. Each full publication was timed once per backend.

| Work | CPU | GPU |
| --- | ---: | ---: |
| End-to-end cold publication | 19 min 05 s | 3 min 14 s |
| Lightmap tracing summed across the three distinct lighting requests | 867.21 s | 5.94 s |
| Tracing the largest page, including setup | 645.18 s | 4.67 s |

With materials already cached and lighting still cold, GPU publication took 1 min 51 s. In the fully cold GPU run, source preparation took 102 s, including 84 s of material evaluation. Final tier packing took another 29 s. Source preparation took 171 s in the CPU run, so the end-to-end ratio includes variation outside the tracer. Both runs evaluated 26,150 material groups.

The largest cold page dispatched 874.9 million paths on the GPU against 875.6 million on the CPU at the same density, seed and sample settings. GPU timestamps recorded 2.40 s of dispatch on that page. Sampled device-wide utilization peaked at 93%.

Three alternating trials on the smaller Test Scene isolated scheduling across bake processes. A single job took a median 19.04 s on CPU and 2.50 s on GPU. For three simultaneous jobs with different seeds, median time to first/last completion was 43.61/43.92 s on CPU and 3.16/3.39 s on GPU. A separate serial run of those three GPU jobs took 7.38 s. The implementation lets the device scheduler interleave bounded submissions from each process. [Scheduling measurements](../../generated/verification/dxr-20261203/benchmark/timings.json)

All four deliveries retained their geometry, receiver assignments and density. In 32 paired WebGL and WebGPU frames, the mean absolute RGB change was 0.095 on a 0–255 scale. In 0.20% of pixels at least one channel changed by more than 8. The largest local differences occurred at window joints and where the garden kerb meets the floor. They remain on the GPU path. Forced device removal also produced a completed CPU retry matching the CPU reference byte for byte. [Frame and receiver comparison](../../generated/verification/dxr-20261203/parity-report.md)


## Native material maps, irradiance probes and reflections

Studio publication and the native production SDK choose the evaluator for each material map. The compiler consumes the checked recipe, its parameters and seed. Large supported graphs run on Vulkan compute on Windows x64, with Direct3D 12 and CPU paths available. Flat charts upload a triangle basis and compact sample coordinates. Curved charts retain their shading samples. Relief uses physical chart steps, including off-chart samples, on the device. Source images and their linear-light mip chains stay resident across related passes. Material-wide live constants and ambiguous near-constant fields use the reference evaluator so the packed renderer descriptors retain their meaning. A CPU fallback retains its own cache identity.

Edge-dependent recipes query a spatial index when a receiver has more than 128 segments. Each leaf points to original segments and carries their authored ordinals, preserving the selection order for equal distances. Closely overlapping geometry that would require a long search uses the CPU evaluator. On the Courtyard, this moved an additional 54.7 million color, property, normal and live-field texels to the device. Across the full publication, five source images totaling 66.9 MB were uploaded and 33 mip levels were generated on-device.

The lighting request shares one DXR scene across lightmap pages, probes and reflections. The CPU still reconstructs lightmap pages, smooths probes, encodes the final assets and packages each delivery. Across the three distinct Courtyard grids, all 3,581 valid/invalid probe markers matched the reference. Thirty directional clearances changed by more than 5 cm on grazing geometry. The largest difference was 2.75 m. The shared reflection panorama's mean absolute RGB difference was 0.026 levels out of 255. [Field comparison](../../generated/verification/gpu-bake-round2/fields-indexed-baseline.json)

The matched cold benchmark uses independent processes and empty material and light-transport caches. Each trial publishes the same Industrial Courtyard project with Painterly Day at all four tiers. Medium and high share one physical lighting solve. Warm-material trials reuse only material maps. Fully warm trials reuse both caches and still write a fresh delivery. The RTX 5060 Ti uses Vulkan for material maps and Direct3D 12 DXR for lighting. The comparison binary already had GPU lightmaps.

| Industrial Courtyard, Painterly Day | Previous release binary | New release binary |
| --- | ---: | ---: |
| Cold publication, median of three | 150.60 s | 83.95 s |
| Source preparation, including material evaluation | 74.84 s | 34.83 s |
| Material evaluation | 62.35 s | 23.11 s |
| Preparing lighting transport inputs across distinct solves | 18.88 s | 1.00 s |
| Probes and reflections across distinct solves | 10.21 s | 0.33 s |
| Packing the four tier deliveries | 23.44 s | 23.33 s |
| Material cache warm, transport cold, one publication | 85.47 s | 53.93 s |
| Both caches warm, one publication | 64.67 s | 50.29 s |

Cold publication time fell by 44.3%. The previous binary ranged from 148.84 to 152.82 s and the new binary from 80.20 to 88.43 s. The three isolated trials per binary retained the NVIDIA driver cache. Two additional reference runs overlapped compilation and are recorded separately. Stage measurements overlap where material evaluation is part of source preparation. All four tiers published despite the very-low tier exceeding its visual byte budget. [Benchmark receipts and sampled device measurements](../../generated/verification/gpu-bake-round2/benchmark-summary.json)

The final path completed 2,690 material map groups, covering 263,626,752 texels. Color and packed properties each accounted for 75.5 million, normals for 57.6 million and live fields for 54.9 million. The first trial spent 5.90 s compiling GPU programs, versus 0.12 s and 0.11 s on repeat launches. Each trial still missed every SuperSpec material and transport cache entry. Device-wide utilization sampled once per second peaked at 94–95% and averaged 4–6% over the complete publication, including source preparation and packaging.

On the Test Scene, three alternating trials per configuration measured one bake at 1.56 s before and 1.25 s after. For three simultaneous bakes with independent seeds, the first finished in 2.59 s before and 1.57 s after. The last finished in 2.66 s before and 2.68 s after, a 0.6% increase. [All concurrency trials](../../generated/verification/gpu-bake-round2/jobs-indexed.json)

The four deliveries retained identical collision bytes. Mesh batching changed on medium and high. Decoding and transforming the affected 448 and 592 triangles verified the same world-space vertices and winding. The 32 paired WebGL and WebGPU views had a mean absolute RGB change of 0.037 levels out of 255. In 0.141% of pixels at least one channel differed by more than 8. The largest frame-average difference was on the low tier, concentrated in the planted strip. [Geometry comparison](../../generated/verification/gpu-bake-round2/delivery-indexed.json) · [Frame measurements](../../generated/verification/gpu-bake-round2/indexed-frame-diff.json) · [Worst frame with differences amplified 8×](../../generated/verification/gpu-bake-round2/indexed-frame-diff-worst-cpu-gpu-difference-x8.png)
