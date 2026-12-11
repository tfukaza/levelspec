# Room performance and the Stoa storefront

## Klali trailer baseline

Use the saved Stoa trailer as the primary mixed-view render benchmark. Its nine
shots take 34.05 seconds of authored camera time. The bird's-eye and service
works shots expose long sight lines. The office, hall and gallery exercise
interior visibility. The later shots add close details, animated actors and the
title. Keep individual shot results alongside the whole-traversal FPS so an
expensive overview remains visible in comparisons. The Tokyo city and Y2K room
routes remain useful for investigating individual regressions.

Run the saved project and look through the same Studio choreography player that
produces the film. For the archived editable trailer on Windows:

```powershell
$env:BROWSER_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
$env:BROWSER_ARGS = '--use-angle=d3d11 --ignore-gpu-blocklist'
pwsh -NoProfile -File tools/perf/with-desktop-gpu.ps1 tools/capture-video.mjs generated/stoa-cinematic/stoa-studio/project.studio.json --draft --draft-packet generated/stoa-east-ground/stoa-ground.packet --ui generated/native-viewer --renderer webgpu --graphics medium --width 1920 --height 1080 --benchmark --saved-look --trials 3 --budget-ms 16.667 --out generated/stoa-benchmark/trailer-webgpu.json
```

Build the native viewer from the revision under test first. The receipt identifies
the draft packet, composition, companions, browser and uncapped launch flags.
Compare first traversals and warm trials separately. For a game-delivery
baseline, run the matching published project without the draft options and
record the build generation. Studio timings cover scene rendering and the
trailer actors. Connected gameplay timing requires a game-client replay.

The first 1080p WebGPU measurement of the trailer draft on the RTX 5060 Ti
(driver 610.88) reached 9.17 FPS on the first traversal and 9.15 FPS on one
warm traversal. Studio High resolved to render scale 1, max texture density
0.5, mesh level offset 0 and a 2048-pixel sun shadow map. All nine warm shots
exceeded the 16.67 ms budget. [Full receipt with per-shot timings and settings](../../generated/stoa-benchmark/trailer-webgpu.json)

| Warm shot | Completed FPS | Median draws/frame | CPU p95 (ms) | GPU p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Bird's-eye | 3.48 | 25,794 | 308.3 | 3.1 |
| East service works | 3.43 | 25,619 | 297.0 | 2.8 |
| West office | 19.63 | 1,037 | 60.4 | 2.0 |
| Steel hall | 10.29 | 5,356 | 108.5 | 2.2 |
| Glazed gallery | 8.36 | 8,238 | 131.9 | 2.7 |
| Team cables and railing | 14.39 | 2,918 | 73.1 | 2.9 |
| First-person | 6.37 | 11,224 | 202.4 | 2.6 |
| Hall crossfire | 14.92 | 2,854 | 73.1 | 1.9 |
| Poster | 7.28 | 10,480 | 153.4 | 3.3 |

In the bird's-eye breakdown, CPU time inside the scene geometry pass averaged
256 ms. The same window-retainer surface appeared in 240 separate draws in
the midpoint diagnostic. Compare the published game's draw counts on this shot
before attributing the editable preview's submission cost to the game.

## Where to spend the next desktop slot

These are the three archived room deliveries from the same four-room publication, using its `tiers/medium` entry (the Studio High pack). The active counts below traverse the default glTF scene roots before camera culling. The per-item counts in the final column include all stored alternatives. Entry sizes exclude companions. These are offline inventories. They identify experiments without attributing milliseconds to any asset. [Pack hashes and item breakdown](../../generated/interior-room-audit/inventory.json)

| Room | Entry MB | Primitives under scene roots | Triangles under scene roots | Lightmap pages | First trial |
| --- | ---: | ---: | ---: | ---: | --- |
| Blue Glass | 32.3 | 2,101 | 70,560 | 10 | The meeting table has 189 stored primitives for 4,320 triangles. Profile render-list and submission time while approaching it. Try grouping its rigid, opaque hardware by compatible finish and lightmap mapping. |
| Sculpted White | 26.3 | 649 | 56,827 | 3 | A single ceramic piece on the end shelf stores 8,064 triangles in two primitives. Test a silhouette- and normal-preserving distant rendition on the entrance approach, keeping close inspection intact. Check whether the pixel error or vertex time justifies shipping another mesh. |
| Media Display Lounge | 117.3 | 1,539 | 389,992 | 14 | The east display has 391 stored primitives. The auxiliary desktop CRT has 71,905 stored triangles. Measure the long wall and the close console view separately. Trial shelf-section batches for CPU submission and a distance-selected CRT mesh if vertex time dominates. |

The frozen deliveries have zero glTF GPU instance nodes. A conservative scan found zero pairs with matching geometry, material and receiver keys in their active trees. Repeated-looking chairs alone do not establish runtime compatibility. Try preserving a common prototype before export, or combining distinct compatible geometry while preserving each receiver's UVs, source ID and bounds. Three.js supplies instancing for shared geometry and a separate batched-mesh path for different geometries with matching material and attribute layout. [Blue Glass scan](../../generated/interior-room-audit/blue-glass-active.json) · [Three.js InstancedMesh](https://threejs.org/docs/pages/InstancedMesh.html) · [Three.js BatchedMesh](https://threejs.org/docs/pages/BatchedMesh.html)

Blue Glass records 251 bake-only spotlights and no runtime spots in this delivery. Those fixtures add no per-frame spot shadow renders. Reception and the display lounge each record two shadow-casting runtime spots. Check whether a stationary view rebuilds their shadow maps, then move a door or caster and verify that its shadow updates. Three.js renders shadow casters from each shadow-casting light, which makes invalidation frequency as important as the number of fixtures. The packs already have captured regional reflections. Measure probe binding, sampling and any planar pass separately before proposing dynamic cube captures. [Reception scan](../../generated/interior-room-audit/sculpted-white-active.json) · [Display lounge scan](../../generated/interior-room-audit/media-display-lounge-active.json) · [Three.js shadow rendering](https://threejs.org/manual/pages/shadows.html) · [Unity reflection probe refresh costs](https://docs.unity3d.com/es/530/Manual/RefProbePerformance.html)

For a curved ceramic or CRT, meshoptimizer's attribute-aware simplifier can weight normals and UVs during reduction. Test the result under motion at grazing angles, especially where the glossy CRT rim carries a bright highlight. Record the GPU time and geometry bytes alongside the transition images. No FPS improvement has been measured for these candidates. [meshoptimizer simplification](https://meshoptimizer.org/#simplification)

## Four-room trial status

| Trial | Matched High result |
| --- | --- |
| Graphic Pop lamp shells | The doorway submitted 222 fewer draws on each backend. At the shelves, matched wax animation reduced the WebGPU difference to 188 of 2,073,600 pixels with a channel difference above 8. [Visual results](../../generated/y2k-interior-perf/results/graphic-pop/webgpu-visual-rigid-batch/results.json) |
| Blue Glass table hardware | Both backends submitted 37 fewer draws at the doorway and seating views. Across eight 1080p image pairs, three WebGL pixels and zero WebGPU pixels differed by over 8. [Room handoff](../../generated/y2k-interior-perf/performance-handoff.md) |
| Media Display east shelf | The join removed 25 visible draws in the shelf view on both backends. All five WebGPU image pairs matched exactly. On WebGL the doorway and shelf views matched exactly, and one floor-view pixel differed by over 8. [WebGL](../../generated/y2k-interior-perf/results/media-display-lounge/webgl-visual-shelf-join/results.json) · [WebGPU](../../generated/y2k-interior-perf/results/media-display-lounge/webgpu-visual-shelf-join/results.json) |
| Sculpted White ceramic | Every chart-preserving trial retained the original triangle count. The variants with fewer triangles crossed baked UV boundaries. Keep the original ceramic. [Mesh trial](../../generated/y2k-interior-perf/ceramic-study/audit.json) |

These comparisons measure the prototype packs. Use the [indoor performance handoff](../../generated/y2k-interior-perf/performance-handoff.md) for pacing, the resolved profile, package hashes and decisions on adoption.

### Uncapped WebGPU room results

The RTX 5060 Ti ran Studio High at native 1920 × 1080. Each trial completed the same 960 camera poses after a full untimed traversal. The ranges show both trials, with control and candidate order reversed for the second pair. The GPU queue drained before the timer stopped. These scenes ran without gameplay actors.

| Trial | Original FPS | Candidate FPS |
| --- | ---: | ---: |
| Graphic Pop lamp shells | 123–133 | 138–142 [receipt](../../generated/y2k-interior-perf/results/graphic-pop/webgpu-throughput-rigid-batch/results.json) |
| Blue Glass table hardware | 152–162 | 155–165 [receipt](../../generated/y2k-interior-perf/results/blue-glass/webgpu-throughput-table-join/results.json) |
| Media Display east shelf | 140–144 | 139–145 [receipt](../../generated/y2k-interior-perf/results/media-display-lounge/webgpu-throughput-shelf-join/results.json) |
| Media Display earlier CRT switch | 140–145 | 140–141 [receipt](../../generated/y2k-interior-perf/results/media-display-lounge/webgpu-throughput-crt-distance/results.json) |
| Sculpted White original ceramic | 379–404 | Original retained [receipt](../../generated/y2k-interior-perf/results/sculpted-white/webgpu-throughput-control/results.json) |

Graphic Pop improved in both orders. Blue Glass and the Media Display shelf each reversed their FPS ordering between trials. Moving the CRT switch closer produced no repeatable speedup. The 60 Hz pacing runs remain useful for finding display stalls.

## Stoa storefront diagnosis

At the saved `court-office-entry` view, the opaque door rails and mullions disappeared while the glazing and safety dots remained. The archived compiler log shows the emitted line `}#define STANDARD`. GLSL ES requires a preprocessor directive to begin on a line with only whitespace before the hash. The fragment failed compilation before the GPU could draw those materials. The original run logged six shader-failure messages. The same-pack, newline-only replay logged zero, as did the rebuilt viewer. Other driver warnings remained. The current source has the newline and its focused shader suite passes all five tests. [Original diagnostics](../../generated/stoa-court-office-check/frames-before-webgl-office.json) · [Single-change replay](../../generated/stoa-court-office-check/frames-newline-only-webgl-office.json) · [Restored frame](../../generated/stoa-court-office-check/frames-after-webgl-office.png) · [GLSL ES §3.4](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf#page=19)

One material ID beginning `cce41545` appears in both this failure and the three-building High failure. The driver messages distinguish them. Stoa reported invalid GLSL at a source line. The city pack reported a link error exceeding 16 active fragment texture units. Fixing the join restored Stoa. It cannot free sampler slots in the city shader. Record the viewer revision, GLB hash, backend, material ID, compile/link status and driver log before comparing FPS. Keep the generated shader with line numbers on diagnostic runs. A shader failure invalidates the run even if Studio reports ready. [Three-building driver messages](../../generated/tokyo-block-perf/current-high-check/webgl-lighting.json)

The Tokyo control exercised the same overview from zero through six fixture shadows. Its 13 sampled color programs all linked through four shadows. Three failed at five and seven failed at six. The heaviest linked program used 12 fragment samplers before adding fixture shadows. Each separately bound fixture depth map consumed one more unit on the 16-unit device. [Driver sweep and reflected uniforms](../../generated/tokyo-facade-review/sampler-audit/before/tokyo.json)

The WebGL fallback now budgets fixture-shadow samplers per material. With the same High pack, six requested shadows and the same RTX 5060 Ti overview, all 13 sampled color programs linked. Receivers used four, five or six fixture shadow maps according to their other bindings. The fixture lights continue to illuminate the scene. All three facades reappear. [Before](../../generated/tokyo-facade-review/sampler-audit/before/tokyo-unchanged.png) · [After](../../generated/tokyo-facade-review/sampler-audit/after/tokyo-unchanged.png) · [Effective bindings by program](../../generated/tokyo-facade-review/sampler-audit/after/tokyo.json)

The production fallback also passed the hash-matched Stoa court-office entry with default shader warm-up. All 23 sampled programs linked, both fixture shadows fit and the black rails and mullions are visible in the doorway. [Doorway image](../../generated/tokyo-facade-review/sampler-audit/after/stoa-unchanged.png) · [Driver receipt](../../generated/tokyo-facade-review/sampler-audit/after/stoa.json)

## Benchmark isolation

Use the default `--throughput` measurement for uncapped FPS. Chrome starts with its frame-rate limiter and GPU VSync disabled. The measured loop samples the frozen camera route independently of the display, queues at most three frames, then waits for the GPU to finish the last frame before reporting frames divided by elapsed time. A `--paced` run measures display cadence separately. For room routes, supply time-spaced `keyframes` with camera position, target and vertical FOV so each variant renders identical views.

The published-city runner writes `valid: false` at startup. It sets `valid: true` only after every requested view has rendered, the expected backend and resolution have been confirmed, and the error checks have passed. It checks WebGL link status outside the timing loop and records the driver's link log even if the viewer reports ready. A rejected WebGPU pipeline also invalidates the run. Read the validity field before comparing any timings in the receipt. Inspect matched screenshots for visual errors a driver cannot detect.

The indoor owner takes the first desktop slot, Tokyo Building the second. Run the entire comparison, including warm-up, through `pwsh -NoProfile -File tools/perf/with-desktop-gpu.ps1 <script.mjs> <arguments>`. The wrapper uses a Windows session-wide mutex shared across checkouts, records UTC boundaries and exits with code 75 if occupied. It serializes cooperating foreground benchmarks. Check for unwrapped GPU jobs and competing CPU bakes before starting and record background load during each run. If a competing job starts, discard that trial and repeat it. Confirm the previous owner released the slot before beginning the next series. [Benchmark wrapper](../../tools/perf/with-desktop-gpu.ps1) · [Indoor handoff](../../generated/y2k-interior-perf/performance-handoff.md)
