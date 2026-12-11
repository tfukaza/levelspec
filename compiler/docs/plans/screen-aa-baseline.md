# Measuring WebGPU antialiasing at Rustwater Station

Before the explicit sample policy, the native published viewer and editable Studio constructed Three's WebGPU renderer with antialiasing enabled. The published adapter inherited four scene samples even if the Low, Very Low or phone profile disabled the display filter. It installed FXAA only when the scene requested display antialiasing. Editable Studio had no FXAA stage in that baseline. [Three r185 scene pass](https://github.com/mrdoob/three.js/blob/r185/src/nodes/display/PassNode.js) · [Three r186 renderer and scene pass](https://github.com/mrdoob/three.js/blob/r186/src/nodes/display/PassNode.js)

## Phase 0

Set `WEBGPU_WASHROOM` to an ordinary baked Rustwater Station GLB. Run the manual driver with the repository's supported Node and hardware browser.

```powershell
$env:WEBGPU_WASHROOM = '<absolute path to the baked GLB>'
$env:BROWSER_ARGS = '--use-angle=d3d11 --ignore-gpu-blocklist'
node tests/browser/published-aa-baseline.mjs
```

The driver uses the published adapter and the same perspective duct view in each arm. It isolates one sample with the display filter off, one sample with it on, and four samples with the current display filter. If an older fixture lacks the display-antialiasing request, the driver adds that request to its temporary copy for all three arms and reports both hashes. No material or raster bytes are rewritten. The receipt counts authored glint materials so a fixture without the current rusted-steel operation can still measure scene AA while leaving glint acceptance pending. A glint comparison needs the ordinary MaterialSpec export of the pipe and duct with their authored masks.

Each arm records its first validated frame, submitted sample counts and color attachments, settled CPU submission and queue-drain timings, and GPU pass timestamps when available. It saves a still and eight matched poses. Adjacent-frame pixel changes include real camera motion and are reported for inspection. Compare the thin lines at the same pose and scale. `AA_RENDER_SCALE=0.6` repeats the measurements at the phone-scale render buffer size on the same device. The iPhone 17 Pro still needs its own native WebGPU measurement for sample and attachment costs.

The first desktop run used hardware NVIDIA Blackwell, Three r186 and a 960 × 640 render buffer. The fixture comes from the current Rustwater Station authored project, exported through the native Studio GLB command and baked with `tools/bake-world-lighting.mjs --resolution 128`. It contains 11 glint material records, including repeated materials. The close duct pose shows the bright seam and thin support brackets. The receipt, input GLB and original lighting companion are in `generated/verification/aa-baseline/desktop-r186/`.

| Mode | Samples submitted | CPU submit median / p95 (ms) | Queue drain median / p95 (ms) | GPU timestamps median / p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| `none` | 1 | 1.0 / 1.2 | 4.0 / 4.9 | 0.262 / 0.262 |
| `display` | 1 | 0.9 / 1.4 | 4.8 / 5.9 | 0.262 / 0.328 |
| `msaa` | 4 | 0.8 / 1.2 | 2.0 / 5.0 | 0.262 / 0.328 |

The extra display target was one-sample RGBA16F in both enabled modes. At the matched still pose it changed 33,377 pixels. Four scene samples with the same display stage changed another 61,215 pixels in its paired comparison. The 24 timed frames per arm and quantized timestamps do not establish a cost ranking. At this size, the RGBA16F scene color attachment alone has a 4.69 MiB single-sample payload. A four-sample color attachment with a single-sample resolve has a 23.44 MiB uncompressed payload before depth and any driver aliasing. The projected cost of an additional mask must include its own resolve, when required.

## Phase 1

`WebGpuPost` owns the explicit scene pass and runs the named effects in HDR, tone-mapped and display order. The sample policy uses WebGPU's one and four samples. It translates one sample to Three's zero-sample setting. An active effect can request more samples. The graph rebuilds for changed effect membership or sample count, and uniform changes reuse it. The native viewer uses the selected graphics samples for its canvas. An adapter on a borrowed canvas can draw directly when its target already matches the scene samples. A different sample count uses an explicit pass without altering the borrowed renderer. Medium keeps its four samples and its authored display filter. The legacy `aa=off` still disables only display antialiasing. [WebGPU sample count and alpha to coverage](https://www.w3.org/TR/webgpu/#multisample-state) · [Three FXAA's encoded color input](https://github.com/mrdoob/three.js/blob/r186/examples/jsm/tsl/display/FXAANode.js)

The main scene and selected overlap depth pass match coverage. The separate screen-geometry prepass uses one sample for readable depth and GTAO. Its foliage mask still follows the main scene's alpha cutoff. Layers have named defaults, and reads of undeclared layers identify the responsible effect. The dresser applies a material's overrides for the active MRT layout. Existing paint and Kuwahara use their current formats, values and blend rules. Narrower attachments set their format before shader validation. The zero color with opaque alpha is portable to Three r185.1, while different attachment clear values require Three r186. [Three r185 MRT setup](https://github.com/mrdoob/three.js/blob/r185/src/nodes/core/MRTNode.js) · [Three r186 MRT setup](https://github.com/mrdoob/three.js/blob/r186/src/nodes/core/MRTNode.js) · [WebGPU renderable formats](https://www.w3.org/TR/webgpu/#texture-format-caps)

On NVIDIA, all 27 Rustwater images matched the baseline PNGs exactly after the graph cutover. The 96 × 64 graph check on Three 0.185.1 and 0.186.0 drew the one-sample and four-sample scenes with matching selected depth. It also verified an effect-free one-sample resolve on a four-sample borrowed renderer and the matching four-sample direct path. The R16F layer writer produced red byte 191, with byte 0 on the ordinary receiver and at the scene's clear pixel. `--verify-graph` runs these checks with the Rustwater comparison. Set `AA_THREE_PEER` to an installed `three` package and use `--verify-graph-only` for the small compatibility check. Receipts are in `generated/verification/aa-baseline/phase1-r186/` and `phase1-r185.1/`. Native WebGPU Low and Very Low now select one sample from their existing profile. Phone timing and the budget for additional layers still need device measurements.

Use the display stage for encoded-color filtering. Current HDR resolve happens before tone mapping, so resolving four HDR coverage samples does not make a narrow bright lobe behave like a tone-mapped average. Glint softness, halo and breakup belong to the authored material operation. Keep the current values and filter behavior until the still and moving Rustwater comparisons exercise those actual inputs. [Three render output order](https://github.com/mrdoob/three.js/blob/r186/src/nodes/display/RenderOutputNode.js)

## Smooth quality

The `smooth` choice is explicit in the graphics profile and named `aa` links. Existing presets retain their choices. `aa=off` and `aa=on` still change display filtering independently from the scene sample count. Smooth uses four WebGPU scene samples on desktop and one on an explicit phone profile. WebGPU uses the line filter for a camera display-AA request, while WebGL uses its existing `msaa` behavior. An explicit edge blur retains precedence. `--smooth-preview` captures the same Rustwater poses with legacy `msaa` and with smooth filtering on and off.

The stencil filters encoded color at a confirmed stair corner. It tests four axial neighbors, then checks one diagonal color only when the axial edges qualify. The diagonal check identifies a narrow line when the color returns to that of the center. In 24 synthetic bright and dark line images, the three-fetch candidate changed 1,840 pixels and the five-fetch candidate changed 1,048. The six-fetch upper bound preserved every pixel in those images, including neighboring pixels. Its average was 5.011–5.044 color fetches per pixel in the ten oblique step cases, each of which moved closer to the reference with 64 × 64 subsamples per pixel. The aligned step remained unchanged. A declared `keepSharp` layer adds one read and can skip the edge checks. The CPU study and raw receipt are in `generated/verification/aa-baseline/phase2-study/`. [Intel CMAA2 shape classification](https://www.intel.com/content/www/us/en/developer/articles/technical/conservative-morphological-anti-aliasing-20.html) · [WGSL texel loads](https://www.w3.org/TR/WGSL/#textureload)

The NVIDIA WebGPU readback preserved all ten translucent thin-line images and coverage alpha exactly. The five stair cases reduced mean absolute color error by 8.1–60.1% against an independent 32 × 32 coverage reference. The `keepSharp` case reproduced the original pixel values for each stair. The center is evaluated in the original display graph before the offscreen neighbor samples. This keeps its color and alpha independent of Three's RTT clear state. Run the readback with `--verify-line-only`. The receipt is `generated/verification/aa-baseline/phase2-study/screen-line.json`.

The three Rustwater preview arms each submitted four scene samples on NVIDIA at 960 × 640. All nine legacy `msaa` PNGs matched the earlier baseline. The smooth filter changed 718 pixels in the paired still and preserved every one of the 631 sharp luma ridges found in the duct seam. FXAA changed 630 of those ridges by more than one luma byte, with a mean peak reduction of 34.8 bytes. Across eight paired poses, the smooth filter changed at most one duct-seam ridge per pose. These paired-pose differences measure preservation of spatial detail. The captured GPU timestamp medians were 0.262 ms for the original control, 0.262 ms with the new filter off and 0.459 ms with it on. Other publication work overlapped the run. Captures and region measurements are in `generated/verification/aa-baseline/phase2-rustwater/`.

The normal footprint changes only an authored edge glint. The Rustwater pipe
changed 7,363 editable, 7,334 linked and 7,134 packed pixels at the same
four-sample setting on NVIDIA. Unmarked controls matched across modes.
Thirty-six shader integrations held projected cosine-lobe energy within
0.00024% relative error for fixed light directions. Actual pixel energy also
depends on the authored band, mask and facing.

The LAN benchmark's five modes passed in desktop Chrome at 1320 × 2388.
The first scene draws used one sample for `none` and `display`, and four for
`msaa` and both Smooth arms. The Smooth line filter added one full-size
single-sample RGBA16F display target. The same-size FXAA target only
appeared in the FXAA arms. The scene's independent half-size stage ran in
all five. The desktop receipts are in
`generated/verification/iphone-safari-aa/desktop-loopback.log`.

### Physical iPhone Safari

Rustwater Station ran on WebGPU at 100% render scale and 1320 × 2388.
Safari reported 60 FPS callback cadence in all five runs.

| Mode | Scene samples | Scene FPS | p95 frame time |
| --- | ---: | ---: | ---: |
| Single sample | 1 | 59.9 | 17 ms |
| Single sample + FXAA | 1 | 59.9 | 17 ms |
| 4× MSAA + FXAA | 4 | 59.9 | 17 ms |
| Smooth AA | 4 | 59.9 | 17 ms |
| Smooth without display filter | 4 | 59.9 | 17 ms |

All five sustained the measured cadence. In a high-refresh follow-up at
the same resolution and scale, Single sample + FXAA reached 119.9 FPS at
119.4 FPS Safari cadence, with 9 ms p95. The other four modes were measured
at 60 FPS cadence.
[Physical iPhone benchmark receipt](../../generated/verification/iphone-safari-aa/physical-iphone-rustwater.json)
