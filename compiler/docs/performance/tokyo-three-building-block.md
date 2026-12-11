# Tokyo three-building block on the RTX 5060 Ti

The follow-up includes a counterbalanced batching and binding experiment, a native 1080p High baseline, and a draft implementation plan for ground and aerial views. [Large-scene frame budget](../plans/large-scene-frame-budget.md)

The overview exceeds a 16.67 ms frame budget on both backends. At the same camera WebGPU submits 2,167 scene draws for about 35,000 triangles. Its median CPU frame takes 36.9 ms and its measured GPU work takes 2.62 ms. The lobby interior drops to 78 scene draws and 1.0 ms of CPU time. The building count alone conceals a large difference in visible facade work.

## Application profile and reproduction

Both backends opened the **same** packed, streamed block in the saved phase-three Studio viewer. The application called the profile **Medium** (saved ID `low`). The receipt recorded these effective settings on both backends.

| Setting | Value |
| --- | --- |
| Mesh detail | Skip up to one finest level where an alternative exists. Geometry screen-size bias 0.75× |
| Material detail | Maximum 25% of source linear texture density. Material screen-size bias 0.70×. Anisotropy 2× |
| Lighting | Sun shadow map 1024². Fixture shadow maps disabled |
| Other controls | Render scale 1.0, artistic distance scale 0.70, glazing range 16 m, LOD-band merge allowance 8,000 triangles. Streaming prioritizes frame pacing |
| Budget reported by the viewport profiler | 150 draws per frame |

The archived viewer identifies a particular preset mapping. A changed application mapping requires a new receipt. The test makes no changes to either spec or renderer preset definitions.

The route uses headless desktop Chrome 158, hardware rendering, an 800 × 476 draw buffer, the same 75 camera positions per lap, and default compositor pacing. We discarded the first lap and pooled 147 movement intervals from three subsequent laps per backend. FPS is the reciprocal of mean elapsed frame time. One route run per backend gives a workload comparison, with normal run-to-run variability. The earlier result used different publication folders across backends. Both scene aliases in this replay have SHA-256 `c6e983b824160d9157c2195205e123c1bf501924ee0f1c3202bf8a01c8a60e88`.

| Moving route | Mean FPS | p95 interval | Mean CPU submission | Mean draws |
| --- | ---: | ---: | ---: | ---: |
| WebGL | 53.5 | 34.7 ms | 13.6 ms | 1,363 |
| WebGPU | 37.1 | 36.1 ms | 24.6 ms | 1,544 |

Studio's separate fixed-camera captures measured median CPU and GPU times. CPU and GPU overlap. Each GPU median uses 20 timestamp samples. Fixed-camera images and streaming state have settled before the captures.

| Camera | WebGL draws | WebGL CPU / GPU | WebGPU draws | WebGPU CPU / GPU |
| --- | ---: | ---: | ---: | ---: |
| Three buildings | 1,943 | 21.5 / 17.18 ms | 2,168 | 36.9 / 2.62 ms |
| Lobby entry | 441 | 4.2 / 2.10 ms | 464 | 7.3 / 0.66 ms |
| Lobby interior | 80 | 0.8 / 0.20 ms | 79 | 1.0 / 0.26 ms |

## Building generator handoff

- **Reduce facade submissions in the distant renditions.** In the WebGPU overview 183 draws belong to frame components and 110 to mullions. Glass sheets contributed another 204 WebGL or 408 WebGPU draws. A group of 36 repeated LOD1 mullion sides shares the same delivered geometry and material. Compare a coarser facade bay that combines opaque sections and a pane with fewer separately drawn faces. Preserve the entrance, silhouette, glass depth and near-view construction. The corrected component inventory excludes building-name prefixes such as `framed-shell`. [WebGPU component inventory](../../generated/tokyo-block-perf/webgpu-inventory.json)
- **Review small texture and material bindings.** The packed GLB declares 897 materials and 3,139 PNG images. Of these, 3,108 fit within 128 × 128, the median longest edge is 32 px and the maximum is 590 px. These are package counts across variants. They do not measure simultaneous GPU residency. Inspect which repeated frames or trim can share a finish or atlas while retaining UV scale and per-placement baked lighting. The measurements do not establish texture resolution as the frame-time limit.
- **Measure the delivered geometry.** The package has 2,204 mesh placements and zero glTF instance batches. The live overview also reports zero instanced draws. Among its 1,650 opaque WebGPU draws, 633 repeat a geometry/material and basic render-state key after the first occurrence. This is a screening count. LOD visibility, culling, callbacks, lightmaps, picking and shadow ownership still constrain actual batching.
- **Acceptance.** Use the same delivery, seed, three camera poses, route, and numeric profile for before/after measurements. Report draws, triangles, CPU/GPU times and movement p95. Compare images in the overview, at the glass entrance and inside the lobby, including a transition. Bench the current generator separately to establish what it has already improved since this archived publication.

## Renderer handoff

The wide view renders 33,310 WebGL triangles or 35,427 WebGPU triangles. The extra 204 glass-sheet draws account for most of the 225-draw backend difference. The profiler shows the scene geometry pass dominates. Chrome's independent WebGPU CPU samples associate time with per-draw uniform comparisons and binding updates, followed by vertex-buffer, bind-group and draw encoding.

In a second run, we replayed the settled overview and alternated baseline and instrumented trials. Median synchronous CPU submission was 25.1 ms intact, 12.0 ms when skipping the camera draws' full binding-update method, and 16.7 ms when skipping the backend draw method. Each bypass deliberately omits work and measures CPU headroom only. The two savings cannot be added. A separate dispatch hook failed to intercept any calls and is excluded. Capture-to-capture variation is also visible between this run and the Studio profiler.

All 14 delivered glass-sheet materials use the same curtain-wall shader with `visionTransmission = 0`. Its opacity expression reduces to 1, and the portable material is opaque. The WebGPU live-material binder enables blending and disables depth writes whenever it sees a continuous opacity output. Three draws both sides separately. [Authored opacity equation](../../crates/engine/src/materialspec/assets/tokyo-office/curtain-wall.material.ts) · [WebGPU opacity binding](../../adapters/three/src/webgpu/materialProgram.ts)

An isolated WebGPU experiment selected exactly those 14 materials by verified archive shader ID, parameters and material identity. Restoring opaque depth-writing for those materials took the overview from 2,168 to 1,964 draws. In four alternating warmed route laps (control, opaque, opaque, control), pooled movement averaged 31.4 FPS for the control and 31.0 FPS for the opaque trial. The 99th-percentile absolute RGB difference was zero for all three views. There were 116 changed pixels out of 380,800 in the overview (largest channel difference 70/255), three at the entrance and zero inside. This isolated pass reduction yielded no measured frame-rate gain. [Paired route](../../generated/tokyo-block-perf/pane-trial.json) · [Image differences](../../generated/tokyo-block-perf/pane-images.json)

Prioritize binding updates shared across objects and coarser facade submissions. Reuse across objects must still update camera-, object-, light- and streamed-texture-dependent inputs at the right time. For alpha classification, the general renderer needs proof that the authored output stays opaque at the bound parameters and must reclassify when those parameters change. The experimental material override was confined to the benchmark.

The [replay script](../../generated/tokyo-block-perf/investigate.mjs), movement traces, six Studio profiles, isolation counts and Chrome CPU profiles are in [the evidence directory](../../generated/tokyo-block-perf/). The earlier [streaming controller attribution](../../generated/lod-phase-three/pacing-review/report.md) measured 0.60 ms combined p95 for mesh and texture selection on this block.
