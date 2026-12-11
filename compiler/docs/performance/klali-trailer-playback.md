# Klali trailer playback measurements

The public High trailer serves the Stoa camera sequence. Its nine shots span
34.05 authored seconds. Identify a comparison by generation, pack SHA-256,
served viewer, backend, drawing buffer and playback clock. High maps to the
internal `medium` tier. The December 6 public generation was
`21cd4d39-be6f-41c7-a52c-1be3b5b8a243`, pack prefix `8dd338ab`,
viewer `experiments-viewer-r105`. The revised continuous-route experiments
used generation `a6eebd94-4ef5-4a6c-ac87-6e2a9ed7f9ce`, pack prefix
`019751ec`.

The [renderer architecture review](renderer-architecture-review.md) relates the latest function profile, two-host experiments and signed draw evidence to published engine designs. It includes a transfer test for shared geometry and changed placements.

## Shadow cache on ordinary Play

On the RTX 5060 Ti, reusing static shadow depth while redrawing wind-animated
casters raised warmed Play cadence from **0.325 to 1.423 camera updates/s
(4.38×)**. The test used one private r6 viewer serving the original public
pack, one browser, High, the same 1920 × 1010 buffer and the ordinary Play
button for every lap. The cache was available during viewer startup. After
a priming lap with the cache off, only the partition switch changed.
The separate shadow coverage optimization was off throughout.

| Test order | Primary renders | Camera updates/s | p95 callback gap | Click to return |
| --- | ---: | ---: | ---: | ---: |
| Cache off | 26 | 0.315 | 4.43 s | 82.10 s |
| Cache on | 57 | 1.345 | 1.33 s | 42.60 s |
| Cache on | 63 | 1.502 | 0.88 s | 42.13 s |
| Cache off | 25 | 0.335 | 4.12 s | 74.44 s |

Each lap reached both endpoints of every shot. The pooled rate uses the sum
of callback intervals and elapsed time in each arm. The improvement reversed
when the cache was disabled again. Shadow counters recorded depth reuse with
zero unsupported passes or copy failures. The public r105 and private r6
viewers differ, including their header height. The 4.38× comparison applies
to the two r6 configurations. The absolute rate is still far below 60 FPS.
[Private Play summary](../../generated/klali-trailer-60/playback-audit/shadow-ab-1796585269919/summary.json) ·
[Per-frame receipt and cache counters](../../generated/klali-trailer-60/playback-audit/shadow-ab-1796585269919/receipt.json)

## What the clocks measure

Play starts a fresh animation clock for each shot and submits both endpoints.
A stall can extend the running time and reduce the number of poses between
those endpoints. The uncapped throughput benchmark uses one elapsed clock for
the entire film. With up to three submissions in flight, a slow render can
carry that clock past a shot before the benchmark samples it.

In eight existing A/B/B/A route laps, 134 of 349 completion-notice intervals
were under 0.1 ms. Of 72 shot visits, 71 had 1–19 samples and one missed
First Person entirely. The latest first sample in any shot was 2.887 seconds
into that shot. With this sample size a nearest-rank shot p95 equals the
largest observation. Report the sample count and longest stall alongside
whole-lap cadence. For a cost comparison at a particular doorway or cut,
replay the same authored poses in both arms. JavaScript queue completion
includes notification scheduling. Browser presentation traces provide
separate evidence for displayed frames.
[WebGPU queue completion](https://gpuweb.github.io/gpuweb/#dom-gpuqueue-onsubmittedworkdone) ·
[Chromium frame smoothness](https://web.dev/articles/smoothness) ·
[Eight-lap audit](../../generated/klali-trailer-60/playback-audit/route-audit.json)

A synthetic control fed the actual clean-throughput verifier two nine-shot
records of 1,080 frames each. Both averaged 62.5 FPS and passed. The first
had a steady 16 ms interval. In the second, every fourth interval took 58 ms.
Its shot p95 was 58 ms and all eight cuts exceeded the frame budget.
The verifier exposes the difference in its timing details. Read those
details alongside normal Play and a compositor trace when judging smoothness.
[Verifier control and timings](../../generated/klali-trailer-60/playback-audit/smoothness-negative-control.json)

The first Play cadence gate also accepted an isolated hitch. On a 60 Hz
clock with the actual nine shot durations, omitting eight consecutive
updates inside Bird's-eye produced a 150 ms gap. The lap still averaged
59.77 FPS with 16.67 ms p95 and no late cuts. The uninterrupted control
delivered 60 FPS. Report the longest run of missed refreshes when judging
an individual visible hitch.
[Signed-duration control on the initial cadence gate](../../generated/klali-trailer-60/playback-audit/smoothness-negative-control-03fe2b4d3ea9.json)

The revised gate reports the worst missed-refresh streak and its offending
intervals. Its default rejects a gap with two or more missed refreshes.
Rerunning the same input passed the uninterrupted lap and rejected the
150 ms hitch.
[Same control on the revised gate](../../generated/klali-trailer-60/playback-audit/smoothness-negative-control-7bf6d28863f3.json)

In a separate software Chrome control, each interval issued 120 animation
callbacks. The test changed a canvas on 120, 40 and 120 callbacks.
Filtering the `Graphics.Pipeline` event to
`STEP_SUBMIT_COMPOSITOR_FRAME` in the marked page renderer counted exactly
120, 40 and 120 submissions. Including the browser process added one in
the middle interval. Counting `STEP_GENERATE_COMPOSITOR_FRAME` gave 120
in every interval. Display draw-and-swap p95 gaps were 18.1, 50.7 and
18.0 ms. For trailer verification, pair page camera marks with renderer
submission and display swap timing. The calibration used a small headless
canvas. A physical desktop trace is required to investigate actual scanout.
[Chrome control and event counts](../../generated/klali-trailer-60/playback-audit/compositor-control-1796589709156/compositor-summary.json) ·
[Chromium frame trace guide](https://chromium.googlesource.com/chromium/src/+/main/docs/speed/debug-janks.md)

The [Studio playback probe](../graphics-settings.md#viewport-profiler)
records actual Play camera updates without adding submissions or waiting
on GPU fences. Preserve callback intervals across cuts when aggregating a
lap. Divide the number of intervals by the elapsed time from first callback
to last. Also preserve the wall time from clicking Play until control returns
to the viewer.

## Public Play on the RTX 5060 Ti

Chrome 158 used native WebGPU and the normal animation scheduler in a
headless 1920 × 1080 window. The drawing buffer stayed at 1920 × 1016.
The first Play in a new browser took **281.79 seconds** from click to return.
Each shot issued exactly two primary scene renders, at its authored endpoints.
The 17 successive camera intervals had a median of 10.79 seconds and a
maximum of 56.84 seconds. The resulting cadence was **0.063 pose updates/s**.
An immediate repeat in the same browser took **53.75 seconds**, issued 34
poses and reached **0.629 pose updates/s**. Its median interval was 1.53
seconds, p95 2.92 seconds and maximum 2.95 seconds.
These are application-level render observations. Physical screen presentation
would require a compositor or display trace.

These public timings used loopback. An earlier live-host origin check exposed
WebGPU on localhost and on LAN HTTPS with the host certificate accepted.
Plain LAN HTTP exposed WebGL2 only. Record the effective backend and adapter
when comparing a remote viewer's experience with this run.
[Origin checks](../../generated/klali-trailer-60/live-host/qa/origins.json)

During this lap, 85 system samples recorded a minimum of 18 MiB of available
RAM, a median of 6,344 pages read into memory per second and a maximum of
15.53 GiB of dedicated GPU memory in use on the busiest adapter. The Chrome
GPU process grew from 16.96 to 30.83 GiB of private committed memory on the
first lap, then stayed between 30.88 and 30.98 GiB on repeat. These process
figures and the adapter figure measure different resources. Keep resource
pressure in the performance experiment from startup through repeat play.
Time-align process private bytes, adapter usage and paging with each shot.
Compare GPU process usage with its WDDM budget when attributing residency
stalls. System-wide page reads include other processes. A controlled
resource-residency experiment is needed to quantify their contribution. In
particular, the faster repeat still had a higher median of 9,606 pages read
per second. The first-play penalty cannot be explained by that counter alone.
[Windows GPU process budget and usage](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_4/ns-dxgi1_4-dxgi_query_video_memory_info) ·
[Public Play receipt](../../generated/klali-trailer-60/playback-audit/live-1796584717565/receipt.json)

An earlier hardware receipt on this pack counted 19,575 renderer textures,
48,970 geometries and 15,672 materials at its initial published-state
checkpoint, while the texture-page manager counted 343,956 resident bytes
for its own pool. Record both layers when testing a memory optimization.
Changing the page manager alone accounts for only a subset of allocations.
[Published resource counts](../../generated/klali-trailer-60/experiment-2/wind-shadow-r3-hardware/attempt-20261206-085020/receipt.json)

## CPU experiment on published geometry

The benchmark loaded the public GLB and exercised 55,019 material receivers
and 500 geometry choices across five positions in each of the nine shots.
Each of the 45 poses received two matched trials in rotating and reversed
order. Every pass compared selected material IDs, requested material levels
and geometry choices. The shading materials were stand-ins and the city
visibility system was outside this CPU benchmark.

| Material and geometry LOD update | First sweep, mean per call | Final-code sweep, mean per call |
| --- | ---: | ---: |
| Original | 52.43 ms | 40.36 ms |
| Identical-code control | 51.39 ms | 40.14 ms |
| Affine material bounds | 48.72 ms | 38.00 ms |
| Alternative near-plane projection | 50.89 ms | 40.01 ms |
| Both changes | 49.45 ms | 38.48 ms |

An affine transform reaches each world-axis extremum at a known corner of
the local box. Computing those extrema directly saved a median **3.64 ms**
per matched call in the first sweep (70 of 90 pairs faster) and **2.55 ms**
in a repeat with the final finite-box guard (69 of 90 faster). The
identical-code control's median savings were 0.94 and 0.98 ms. All selection
checks matched. The runtime now uses
the affine calculation for finite local boxes, with the original transform
for projective matrices and exceptional bounds. A separate exploratory
detached-receiver filter produced different visible material selections in
33 of 45 observations. It requires a stronger parity test before adoption.
[First CPU sweep](../../generated/klali-trailer-60/playback-audit/matched-bounds.json) ·
[Final-code CPU sweep](../../generated/klali-trailer-60/playback-audit/matched-bounds-final.json)

The independent GPU-side lead was the static/wind shadow partition. In an
earlier same-public-pack hardware test, warmed per-shot completed throughput
rose from 0.256 to 1.253 FPS. That test used an experimental renderer with
the partition switch. Across its four fixed-pose images, 0–6 pixels per image
differed from the reference, by at most one channel step. Reference repeats
differed at 0–3 pixels. The public r105 viewer predates that switch.
[Hardware comparison](../../generated/klali-trailer-60/experiment-2/wind-shadow-r3-hardware/attempt-20261206-085020/shadow-warm-comparison.json) ·
[Fixed-pose images and differences](../../generated/klali-trailer-60/experiment-2/wind-shadow-r3-hardware/attempt-20261206-085020/shadow-fixed.json)

## Color submission on the revised pack

On the first 27-pose hardware replay, stock rendering averaged 518.4 ms
per completed frame (1.93 FPS). Omitting city color draws after their
preparation averaged 417.4 ms (2.40 FPS). Both arms recorded 28 shadow
passes and 28 depth reuses including the editor restoration. Hiding the
city before projection averaged 120.5 ms (8.30 FPS) and recorded zero
shadow passes. This failed the shadow witness. The run ended before its
closing control. An early city omission also changes which color receivers
trigger shadow updates in this viewer.
[Partial diagnostic and activation counters](../../generated/klali-trailer-60/resident-memory/run-resident-memory-frame-floor-on-20261206-205003-922/frame-floor.json)

The next run added a comparison with shadows disabled in both arms.
The normal city averaged 527.1 ms per completed frame and 411.9 ms of
synchronous CPU work. Hiding the city before its matrix traversal and
color projection reduced those to 123.6 and 122.9 ms. This comparison
includes the preparation and drawing of city color objects downstream of
the traversal. The mean CPU difference was 451.2 ms in Bird's-eye, 426.1
ms in East Service Works, and 133.2 ms in West Office, across three matched
poses each. Late color omission still took 410.0 ms of CPU time with just
29 reported draws per frame. Moving the work out of the source traversal
matters even for a design that batches the final draws.
[Matched hardware arms](../../generated/klali-trailer-60/resident-memory/run-resident-memory-frame-floor-on-20261206-210631-889/frame-floor.json) ·
[Per-shot submission times](../../generated/klali-trailer-60/playback-audit/floor-shots-run-resident-memory-frame-floor-on-20261206-210631-889.json)

The direct-post diagnostic changes the destination for the city render.
Five minutes after the last preceding arm, the GPU process had 36.08 GiB
of private committed memory and Windows reported only 692 MiB of free
virtual memory. That snapshot identifies pressure and cannot assign it
to a particular allocation. To isolate postprocessing in a subsequent
comparison, reuse the existing scene pass, multisample attachments, depth,
light outputs and render target. Compare the stock output graph to a
passthrough of that same scene texture. This preserves the material render
context while changing the fullscreen work.

A fresh run with the uniform-buffer pool enabled isolated two more
costs. With shadows off, normal city submission averaged **376.7 ms of
synchronous CPU time**. Hiding the city before traversal reduced this to
**118.8 ms**. Skipping published camera preparation as well reduced it
to **0.35 ms**, with the same 5.1 reported draws per frame in both hidden
arms. Thus 257.9 ms was sensitive to city traversal and downstream color
work, and another 118.5 ms to published view and edge preparation even
when the city was hidden. Stock at the start and end averaged 454.5 and
503.4 ms per completed frame. Their difference bounds the observed drift.
Both held native inventories confirmed 14,395 and 1,773 city-root draws
at Bird's-eye and West Office, zero in the world-omission arm and the
original counts on restoration. A full-quality replacement needs to
address both costs. The omission timings have no city image.
[Pooled run and native inventories](../../generated/klali-trailer-60/resident-memory/run-resident-memory-frame-floor-on-20261206-213011-963/frame-floor.json) ·
[Pooled per-shot timings](../../generated/klali-trailer-60/playback-audit/floor-shots-run-resident-memory-frame-floor-on-20261206-213011-963.json)

Native order also constrains how many commands a different material
representation could remove. The revised Bird's-eye and East Service
holds submitted 13,546 and 14,605 primary draws. An offline model packs
ordinary opaque ranges sharing vertex layout and authored shader structure
and supplies scalar, texture and chart choices through a table. Merging
only adjacent ranges projects 10,804 and 10,785 submissions. Greedily
moving across ranges with disjoint screen or depth bounds at those poses
gives 6,898 and 6,910. Unrestricted reordering projects 2,171 and 2,186.
These are draw-count projections. Moving-pose order, lighting, residency
and native pixel checks still apply.
[Native-order alternatives](../../generated/klali-trailer-60/playback-audit/native-order-projection.json)

The initial indexed-material helper admits front-sided stock materials
with a narrow effect schema. A source scan found zero rows passing even
its partial admission checks in these three holds. Independent blockers
on Bird's-eye included 11,422 opaque rows with double-sided materials
throughout their authored alternatives and 10,086 with a different live
effect shape. The corresponding East counts were 12,381 and 11,127.
All 1,600 eligible West Office rows were double-sided. Signed source
`24787/0` carries `virtualSky`, `reflectionProbe` and `edgeGlint`.
Confirm actual loader and dresser admissions on a real cohort before
extrapolating from the three-quad fixture.

The 27 poses span all nine shots. Within a shot, consecutive selected
poses are a median 1.40 authored seconds and 0.860 m apart. Sampling the
same signed camera curves at 60 Hz gives medians of 0.0167 s and 0.00756 m.
Cuts occupy eight of 26 transitions on the diagnostic tape and eight of
2,051 on the 60 Hz sequence. To measure reuse between neighboring frames,
the companion cases contain 24 successive 60 Hz poses for Bird's-eye,
West Office and the Cables-to-First-Person cut. Each case keeps its eight
lead-in frames in the same call as the measured movement. An editor redraw
between the lead-in and the measured frames could invalidate the state
under test.
[Camera-motion comparison](../../generated/klali-trailer-60/playback-audit/tape-motion.json) ·
[Contiguous replay inputs](../../generated/klali-trailer-60/playback-audit/contiguous-tapes.json)

Two narrower leads use different evidence. In the original pack's source
selection, keeping 128-layer texture banks of matching image dimensions
and sampler state leaves 4,048 and 3,570 opaque groups in those shots,
even allowing arbitrary order. In the revised pack's captured native
order, 582 of 739 two-draw blended rows in Bird's-eye and 563 of 719 in
East resolve to single-winding, exactly axis-planar source triangles.
A trial could skip the culled side for qualified placements while keeping
the original side-specific shader and transparency order. The source
scan does not certify runtime winding, shader deformation or grazing views.
[Original source texture groups](../../generated/klali-trailer-60/playback-audit/packed-material-projection.json) ·
[Revised transparent geometry census](../../generated/klali-trailer-60/playback-audit/blended-pairs.json)

## Reproducing the measurements

### Function profiles

Open the [interactive function report](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/functions.html)
to select first or repeat Play, a shot or one of its lap's slowest poses.
It shows self and inclusive samples, resolved source methods and frozen
bundle positions. The raw profiles below retain the complete call tree.

On a fresh **public r105** Play run at 1920 × 1016, Chrome sampled 100,469
stacks between applying the camera poses and finishing their primary scene
passes. On the sampled warm lap it collected 19,817. The median sampling
interval was 2.51 ms in both. The table counts the fraction of sampled
stacks containing each method. A parent includes its children and each
stack contributes at most once to a row, including recursive calls.

| Public Play | Function | Share of primary-pass stacks | Interpretation |
| --- | --- | ---: | --- |
| First | Three `NodeBuilder.build()` | 78.17% | Shader-node graph construction and translation |
| First | Three `Node.build()` | 76.65% | Recursive work inside the graph, with 21.28% of all samples in the function itself |
| Warm | Three `ShadowNode.renderShadow()` | 67.74% | Includes shadow drawing and application callbacks |
| Warm | SuperSpec `DeclaredLods.frame()` | 27.50% | Selecting level of detail for geometry and materials |
| Warm | SuperSpec `restoreShadowView()` | 20.58% | Restoring the camera selection after shadows calls `geometry.prepareView(camera)` |
| Warm | SuperSpec `meshBounds()` | 10.22% | Transforming mesh bounds for selection |
| Warm | Three `Matrix4.multiplyMatrices()` | 6.93% self | Leaf work across several callers |

Of 5,449 warm samples in `DeclaredLods.frame()`, **4,072 (74.7%)** had
`restoreShadowView()` as an ancestor. All 4,078 restoration stacks were
inside `ShadowNode.renderShadow()`. This identifies the repeated path to
target first. Reusing the selection still requires checking that the shadow
pass preserved the camera-visible geometry and material state.
[Stack intersection counts](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/warm-overlap.json)

Assigning each sampled interval to one category gives a mean **1,358.2 ms**
from applying the camera to the end of its primary pass. Shadow restoration
accounts for 278.5 ms, other work under shadow rendering for 638.3 ms, and
LOD outside shadows for 93.4 ms. Other stacks with an identifiable caller
account for **300.1 ms**. A further 43.4 ms has a V8 runtime state with
no JavaScript caller, including 41.6 ms of garbage collection. Another
4.5 ms fell in sample gaps over 10 ms. The identified remainder ranged from
110.9 ms in West Office to 426.9 ms in East Service Works, averaging
within each shot. Even the work outside the two leading paths deserves an
independent color-pass experiment. The residual is an accounting result.
Removing a pass can change the cost of subsequent passes. Also, the outer
fullscreen object's render call invokes the world pass through a node
callback, so its inclusive samples cannot all be charged to draw encoding.
[Disjoint frame budget](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/remaining-frame-cost.json)

Inside shadow restoration, sampled **self time** per submitted pose was
51.3 ms in `DeclaredLods.frame()`, 46.1 ms in `selectAuthoredLod()` and
38.0 ms in `meshBounds()`. Inside other shadow work the leading leaves
were Three's `Renderer._projectObject()` at 45.4 ms,
`Renderer._renderObjectDirect()` at 39.4 ms, and
`Object3D.updateMatrixWorld()` at 39.3 ms. These estimates cover 36
submitted poses on one warm public lap. A different cost rose on its
slowest pose. V8 reported garbage collection in 294 of 823 samples
(35.7%) during that 2.09-second Cables and Railing render. The profile
records the collection with a root parent, so its allocating caller is
unknown. Use allocation sampling in a separate matched replay to investigate.
[Self time by caller](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/warm-leaves-by-branch.json)

For a staged page, the [Play profiler](../../generated/klali-trailer-60/playback-audit/candidate-play-profile.mjs)
accepts a Playwright page, output directory and an arm with `mode` set
to `cpu`, `allocation` or `control`. Supply the expected shot IDs and
set `inLoop` when the viewer exposes `play-timing`. Its older-viewer
fallback times from camera placement to the next microtask and marks
the last pose, which includes editor restoration. It leaves scene draw
callbacks available to optimizations that check their identity. The
allocation mode retains samples from objects collected during Play and
writes allocating stacks. In a software-browser control it recovered
the deliberately named allocator on both leading stacks. The allocating
function on the live Cables frame still needs a matched capture.
[Allocation control](../../generated/klali-trailer-60/playback-audit/compositor-control-1796589709156/allocation-allocation-sites.json)

The revised High pack also has a GPU budget to meet. With shadow
partition and coverage enabled, four held First Person poses had twelve
GPU timestamp samples. Summing the recorded main, shadow and post passes
exceeded 16.67 ms in eight of the twelve, with a median of 17.72 ms.
These held samples have substantial spread. Measure GPU pass service again
under the winning moving workload before claiming headroom.
[Held native pass receipts](../../generated/klali-trailer-60/first-person-passes/revised/run-hardware-20261206-131855641/fixed-poses/summary.json)

The longest cold primary pass was Bird's-eye, 42.80 s, with
`NodeBuilder.build()` on 86.79% of its sampled stacks. The longest warm
primary pass was Cables and Railing, 2.09 s, with `renderShadow()` on
50.06%. All four laps completed every shot. The warm control, sampled and
second control laps each submitted 36 poses and took 51.65, 51.29 and
51.23 seconds respectively. The close times bound the observed variation
on this run. These samples describe the renderer main thread. GPU execution
needs pass timestamps and native driver stalls need a system trace.
[Cold flame chart](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/first-sampled.cpuprofile) ·
[Warm flame chart](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/warm-sampled.cpuprofile) ·
[Per-function and per-shot counts](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/function-report.json)

The published-scope replay on the **revised** pack isolates a cut at
0.0939 seconds into Cables and Railing. On its first traversal,
`NodeBuilder.build()` accounted for 11,935 ms across 222 calls out of
12,968 ms of instrumented synchronous work. The direct calls to
`GPUDevice.createShaderModule()` and the render pipeline creation APIs
took 1.3 and 2.8 ms respectively. Those API times cover the synchronous
calls and leave asynchronous driver work outside their scope.
[First-cut timings](../../generated/klali-trailer-60/cut-frame-replay/run-published-scopes-20261206-184253-577/cut-cpu-stages.json)

A paired experiment changed traversal in `ContextNode.setup()` and
`LightsNode.analyze()` / `LightsNode.setup()`. The same 222 graph builds
fell from 10,988 to 6,150 ms, with matching held images. This supports a
causal attribution to the combined edits. Their individual contributions
require separate runs.
[Paired timing and image comparison](../../generated/klali-trailer-60/cut-frame-replay/node-graph-queue-20261206-180752-530/comparison.json)

The public cold profile identifies which of those paths ran most often.
Of 78,538 samples inside `NodeBuilder.build()`, 37,325 included
`ContextNode.setup()` (47.5%), 18,191 included `LightsNode.analyze()`
(23.2%) and 868 included `LightsNode.setup()` (1.1%). After accounting for
overlap, at least one of the three was on 64.7% of builder stacks.
[Cold graph caller intersections by shot](../../generated/klali-trailer-60/playback-audit/cpu-play-1796586730002/cold-graph-branches.json)

The same cut warm took 466 ms. Preparing geometry for the primary view
took 138.7 ms, restoring camera selection after shadows took 111.1 ms,
and Three's `updateMatrixWorld()` and `updateWorldMatrix()` together took
73.9 ms across 75,974 calls. Both view scopes contain multiple functions.
[Warm cut timings](../../generated/klali-trailer-60/cut-frame-replay/run-published-scopes-20261206-184253-577/cut-cpu-stages-repeat.json)

For ordinary public Play, append `--cpu-samples` to the hardware command
below. It records V8 stacks on first Play and one warm Play, with the warm
profile bracketed by two unsampled Play laps. Raw `.cpuprofile` files
open in Chrome DevTools **Performance**. Use **Bottom-up** to sort by self
time and **Call tree** to identify the callers. The tool records camera and
primary scene-pass boundaries on the page clock and calibrates them to the
profiler clock. Long gaps between samples need independent evidence before
attributing their full duration to a function.
[Chrome CPU profile import and views](https://developer.chrome.com/blog/profiling-cpu)

### Commands and evidence

Local receipts and scripts are under
`generated/klali-trailer-60/playback-audit/`. `route-audit.mjs` reads the
eight continuous-route receipts. `matched-bounds.mjs` compares the archived
and candidate selectors on the published GLB. `live.mjs` drives Play on the
public loopback origin, verifies the served viewer bytes, active adapter,
bake generation, every shot endpoint and primary scene renders. Its
`--shadow-ab` mode starts a private viewer over the same published project.
Use the desktop GPU lock for either hardware run.

From the repository root on Windows, the public run is
`tools/perf/with-desktop-gpu.ps1 generated/klali-trailer-60/playback-audit/live.mjs`.
Append `--shadow-ab` for the isolated comparison. The live host, frozen
viewer files and published companion assets must be present. Run
`memory.ps1 -Output <sample-directory>` to collect host counters and create
a file named `stop` in that directory to end sampling. The analysis script
joins the browser time origin and clock to the epoch timestamps in
`host-samples/memory.ndjson`. Run
`node generated/klali-trailer-60/playback-audit/analyze-live.mjs <run-directory-name>`
to write `summary.json` alongside the raw receipt.
