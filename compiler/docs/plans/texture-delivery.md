# Rust texture delivery

Phase 6 starts with codec and mip ownership. Published KTX2 files retain their
glTF slots, sampling roles, atlas UVs, alpha behavior and companion file
relationships. Review the staged artifacts before adopting source and game
delivery pins.

## Current owners

| Work | Current owners | Target owner |
| --- | --- | --- |
| KTX2 encode and transcode | `crates/codec/src/ktx2.rs`, `tools/kowloon-export/gpu-texture-codec.mjs` | `superspec_codec::ktx2` |
| Material mip pixels | `engine` authoring area filter, Basis internal mips, `city-texture-lod.mjs` Lanczos, mobile and proxy chart resamplers | Shared role-aware pixel filter used by material authoring and delivery |
| Record bindings and immutable publication | Rust exporter and CLI, separate city stage and receipts | `superspec_export::delivery` and filesystem CLI |
| Chart layout and raster | Rust material receivers and lighting atlas; chart, mobile and block proxy tools | Shared texture delivery packer for compatible charts, with their geometry and UV owner explicit |
| Material baking | Rust authoring, Studio preview GPU bake, headless building bake | Rust material evaluation and publication with a measured WebGPU accelerator |

The ordinary Rust export currently encodes sRGB color with ETC1S and linear
data with UASTC plus Zstandard, quality 75 and effort 2. The city publisher
uses separate color, cutout, emitter, tangent-normal and numeric choices,
including tier-dependent UASTC RDO and ETC1S settings. The optional native
metallic/roughness publisher verifies immutable receipts against a Rust
manifest. The generated codec contract supplies its recipe to JavaScript.
Precomputed textures and shader channels travel through the same
glTF material slots and can be shared between receivers. Determine the role
before selecting a format, especially when one source is bound to multiple
slots. Payload sharing must keep the exact sampling semantics.

## First native slice

1. Expose explicit 2D LDR mip chains through the vendored safe Basis binding.
   Validate complete RGBA8 rows and the expected width and height at each
   level, with both dimensions halving independently, rounded down and
   clamped to one, through 1 × 1. The
   pinned `bu_comp_params_set_image_rgba32` accepts indexed images. With the
   plain 2D texture flag, Basis treats images after index 0 as explicit mip
   levels. The existing Wasm encoder uses the same interface. Keep the
   encoding flags, output validation and error handling in the codec.
   [Pinned Basis API source](../../third_party/basisu_c_sys/vendor/basis_universal/encoder/basisu_wasm_api.cpp)
   [Pinned explicit mip handling](../../third_party/basisu_c_sys/vendor/basis_universal/encoder/basisu_comp.cpp)
2. Move the existing authoring area filter and color table lookup to the
   portable model, where authoring and the exporter can call it. The codec,
   types and geometry remain independent foundational crates. Keep material
   LOD declarations and caching in authoring. Pigment filters in linear light
   with alpha weighting, normals are averaged and renormalized, and numeric
   channels filter independently. Keep the original Studio rounding and
   checks. Compute each level over the original full source footprint,
   including the edge texels of odd-sized images. Validate roles and
   dimensions before reading the image. Add a distinct outward
   publication recipe for the candidate. [KTX transfer function and samples](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html)
3. Stage one Stoa atlas containing pigment, tangent normals and packed
   material properties. Prepare the baseline and candidate from the same
   decoded source and chart coverage. Preserve bindings, transforms, sampler,
   alpha mode, and UV set. Compare levels, DFD transfer functions, per-channel
   error, angle error, cutout coverage and chart-edge contamination. Inspect
   pixel output under identical near and distant game cameras on real GPU
   WebGL and WebGPU with the packed Three adapter. Use Rustwater Station for
   the direct Rust export path. Record decode, raster/filter, encode, cold
   write and verified warm reuse separately.

## Publisher cutover

- Extend the existing immutable native batch adapter with typed recipes, a
  size/worker bound and failure recovery. The key covers the role, filter,
  dimensions, profile, input bytes, and the recipe version. Use the actual
  stored transfer and format and hash the output; payload reuse must verify
  both service metadata and artifact bytes. Keep source image identity,
  artifact identity and placement identity distinct. If the new native
  encoder version yields different bytes, publish them under the new recipe.
- Stoa's current profiles specify legacy ETC1S and UASTC parameter scales.
  The pinned Basis API takes both unified quality/effort and lower-level
  flags and an RDO scalar. Measure representative source pages when translating
  each profile. Match the normal-filter and alpha behavior for those
  sampling roles. KTX2 transfer
  metadata drives the browser sampling interpretation, and alpha pages keep
  the role that the glTF declares. [KHR_texture_basisu](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_texture_basisu)
- Switch the existing production photo atlas paths through the native queue
  first, then migrate the near and distant texture LODs. Verify Medium, Low
  and Very Low via the usual publisher and installed game loader. Diff
  material/image slots, chart placement, Meshopt views and LOD companions.
  Preserve distant residents for a direct before/after timing. Retire the
  JavaScript encoder and its npm dependency after callers and tests exercise
  that same production owner. Keep the browser transcoder for loading.
- Move chart layout and geometry-aware resampling after the codec cutover.
  Capture UV components, chart gutters, repeated-color tint, and full, medium
  and far draw ranges. Replace only the compatible operations together. Keep
  lighting charts, material placement and spatial simplification owned by
  their respective producers. Render both sides of thin foliage and glass
  and compare representative atlas boundaries in the delivered game.
- Bind GPU baking to the Rust-emitted WGSL and Rust-selected receiver and
  field inputs. Compare with CPU output at the same density and seed before
  using it to accelerate previews. The Rust CPU route owns publishing. The
  building publisher can then switch to the Rust CLI using the same source,
  cache and output measurements. Move the remaining procedural textures to
  named MaterialSpec programs as each passes its material and map checks.

## Baseline

The 20 current city codec and texture LOD tests pass. They cover color transfer,
data channels, cutouts, complete mip chains, resolution tiers, Meshopt view
integrity, retained protected images and publication recovery. The native
metallic/roughness trial encoded 158 Stoa pages in 448 seconds with four workers,
with a 3.07 second verified warm repeat. It measured GPU memory independently
from frame timing. [Native publication evidence](native-pipelines.md#distance-detail-in-the-published-stoa-viewer)

The installed Medium `Arena concrete 11` material provides a representative
triple of base color, normal and packed properties. Its KTX2 images are
2040 × 2048, 1020 × 1024 and 512 × 512, and carry 12, 11 and 10 levels,
respectively. Low `Procedural wall concrete 1` supplies the contrasting
44 × 512 ETC1S pigment, 24 × 256 normal and 20 × 236 properties. The Very Low
entry has no material using all three slots. Preserve its authored slot set.
Measure with the
same decoded source where original pre-encode raster bytes are unavailable.

Use the existing codec and export test targets, the browser material KTX2
fixture and the city delivery test suite. Verify the native and Wasm compiler
paths and record decoded output and GPU upload alongside package bytes before
cutover. Keep the measured atlas pages and trial packs in `generated/`.

## Native codec and export checks

The codec accepts explicit KTX2 levels through the existing Basis bindings.
An independently colored 12 × 20 pyramid retained its supplied pixels and
dimensions down through 3 × 5, 1 × 2 and 1 × 1 in ETC1S and UASTC.
Before and after the interface change, the ordinary color and data encoders
produced identical hashes on the same 44 × 512 Low Stoa pixels. The shared
Rust area filter retained the previous Studio color, data and normal vectors.
A far-corner texel in a 7 × 5 source contributed 44 channel levels to the
corresponding 3 × 2 mip and 7 to the final 1 × 1 level.

Rustwater Station's source has odd receiver image heights. The exporter now
uses core glTF PNG or JPEG at those exact dimensions and encodes aligned
images as KTX2. The same test verifies the original decoded channels when an
older unaligned KTX2 source is converted to PNG. Both native export and the
browser Wasm texture job list choose the same images. The fixture's mixed
506,484-byte GLB matched byte for byte across native, direct Wasm and staged
Wasm export. It contained 21 compressed images and 11 byte-identical PNGs,
including the 64 × 37, 64 × 47 and 64 × 62 source images. The published viewer
drew both texture classes on WebGL and the NVIDIA WebGPU renderer without
browser or GPU errors. The source, both exports and screenshots are under
`generated/phase6-texture-baseline/`.
[Basis extension image dimensions](https://raw.githubusercontent.com/KhronosGroup/glTF/main/extensions/2.0/Khronos/KHR_texture_basisu/README.md#additional-requirements)

## Native city profile trial

The Medium and mobile publishers accept `--cli path/to/superspec-materials`
to encode the prepared atlas pixels through Rust. The CLI supplies the recipe
and profile descriptions. Cache keys use those descriptions, dimensions, and
the exact post-raster pixels. Each cached payload has a verified SHA-256
receipt. The existing publisher tests exercised all three tiers with the
native encoder, including Meshopt views, companion selection, cold and warm
publication, and rejection of a corrupted receipt.

The same-source comparison on the installed Medium concrete pages measured
the following times. Base-level mean absolute errors were 0.1192, 0.0626 and
0.0686 of 255 on the three native pages, matching the previous profile at
that precision. Both LDR modes carried the full mip pyramid. The numerical
maps reported unspecified primaries and a linear transfer, and pigment kept
BT.709 and sRGB transfer. The input pixels were decoded once for both encoder
trials. Those source decodes took 79, 9 and 3 ms.

| Medium texture | Native filter | Native encode | Earlier encode |
| --- | ---: | ---: | ---: |
| Pigment | 190 ms | 43,979 ms | 56,150 ms |
| Normal | 29 ms | 8,029 ms | 11,241 ms |
| Properties | 7 ms | 2,389 ms | 3,062 ms |

The six new KTX2 images loaded at the original texture indices in staged
Medium and Low Stoa. The geometry LOD payloads matched their original bytes.
The Very Low trial retained the original entry digest. The Medium viewer
requested all three new textures on WebGL and NVIDIA WebGPU. Screenshots at
the two-meter cameras matched exactly. At 32 meters the mean full-frame
channel delta was 0.79 on WebGL and 0.61 on WebGPU for Medium, and 0.37 and
0.22 for Low. The renderer completed all tested views without errors. The
candidate, capture scripts, frames and raw comparison measurements are in
`generated/phase6-texture-baseline/`. A full authored publication remains
the gate for selecting the new default codec.

## Mobile atlas placement

The mobile publisher accepts the same native CLI for shelf placement when
`--atlas` is present. Rust evaluates padded cells and returns page dimensions,
chart identities and placement coordinates. The caller supplies the original
chart geometry and gutter policy. The existing mobile fixtures verify UVs,
normal frames, gutter isolation, texture roles and distance levels. A direct
comparison of the published fixture matched every geometry and WebP byte.

The original raw Stoa entry files remain in LevelSpec, with missing source
buffer companions. The comparison uses the current staged deliveries with
the rebaked v2 lighting. Meshopt decoded the original geometry streams and
Basis decoded the delivered source textures to lossless PNG. Both packers
received the same decoded records. Low repacked 71,612 charts and Very Low
36,278, with 30 output pages per tier. Each native entry and every companion
matched the JavaScript stage byte for byte. The Low staging runs took 16.1 s
in JavaScript and 14.3 s with native placement. The Very Low runs took 4.0 s
and 4.2 s, respectively. These single-run timings cover the full staging
step after source recovery.

The published viewer drew the Low and Very Low mobile atlases on WebGL and
NVIDIA WebGPU at two and 32 meters. At the two-meter cameras it loaded the
256 × 1408 Low page and the 128 × 448 Very Low page for the same authored
building. The earlier Medium trial exercises the separate Medium publisher.
The reports, recovered mobile inputs and saved frames are under
`generated/phase6-texture-baseline/stoa-atlas/`.

Mobile chart sampling now uses the same framed native process for a complete
publication. It receives one decoded source page and ordered chart rectangles
at a time. It keeps the fractional footprints, Float32 pigment decode,
12-bit sRGB lookup, coverage and hidden color of the prior sampler. Each frame
bounds input pixels, output pixels and sampled texel visits. Duplicate chart
requests reuse their first result. A 16,000-chart test matched all 863,258
output texels on the data, pigment and alpha paths. With the pipe transfer,
the three native runs took 176–212 ms compared with 248–297 ms in JavaScript.
The 160-chart runs took 5–6 ms through the persistent pipe, compared with
68–90 ms when each source started a new process.
[sRGB transfer and premultiplied color](https://www.w3.org/TR/css-color-4/#color-interpolation)

Fresh authored Low and Very Low produced 43 merged pages each, from 57,500
and 28,733 charts respectively. The native output matched each entry and all
companions byte for byte, including the prepared geometry levels and lighting.
The ordinary mobile publications were 41,038,181 and 15,240,142 bytes. Both
drew at two and 32 meters in WebGL and NVIDIA WebGPU, with the same authored
weathered-steel atlas page at 128 × 640 and 128 × 256. The matching outputs
and hardware captures are under `generated/phase6-texture-baseline/stoa-authoring/`.

The building baker can choose the native receiver layout with
`--atlas-cli path/to/superspec-materials`. It keeps hardware charts in the
same block as before and preserves source chart identity and exact padding.
The freshly baked Stoa building-5 at Low kept all six pages, 1,005,440
texels and 15,266 triangles. The ordinary and native-layout building GLBs
matched at SHA-256
`818e6c000c68b6b921f1fc25d2455d85aef65a45cfbdd1bffbaddae1548cd00f`.
Their bake receipts identify the selected producer so a changed layout can
be checked against its own inputs.

The shared Rust atlas fill extends unsampled texels before image reduction.
It keeps each sampled pixel at its original bytes and matches the existing
push-pull result, including odd edges, skinny images and partial masks.
The pyramid stores four channels from half-size onward. For a 4096 × 4096
page that requires about 85 MiB of pyramid storage, compared with about
427 MiB for the earlier full-resolution color and weight pyramid. The
publisher skips fill for an oversize image it keeps at its original bytes.
Replaying the fresh Low publication with the Rust fill reused all 269
texture artifacts and matched the prior entry and all nine companion files.

## Distant texture filtering

The native city path sizes streamed opaque pigment, tangent normals and
numeric channels with the same role-aware Rust area filter as MaterialSpec.
The near payload and existing texture index pairing stay intact. The Rust
fixture independently checks linear-light color, numeric averages and unit
normals. The packaged city fixture checks unit normals after KTX2 decoding.

The same-source Stoa trial used two distant normal pages from Medium and Low.
Their mean decoded vector-length error fell from 0.00165 to 0.00038 and from
0.00986 to 0.00056, respectively. A Low lettering mask exposed a difference
in the coverage filter. At its authored 0.72 cutoff the existing filter
retained 11 distant texels and the area filter retained seven. The typed area
filter applies to numerical alpha channels as part of the same data vector.

The framed native filter exposes the established premultiplied RGBA8
Lanczos3 coverage sampling for reductions of up to four on each axis.
It matched 150 raw test inputs and all three actual Stoa alpha pages byte
for byte. Stoa's native trial reused the same 1,188 textures and retained
every published byte. Each native page filter took 4.3–12.5 ms including
pipe and queue time, compared with 2.6–3.3 ms for the local Sharp call.
Ordinary KTX2 staging therefore retains the local single-pass filter for
alpha-bearing pigment. The ordinary PNG companion route keeps its own
color space, depth and replay behavior.
[Pinned libvips resize](https://github.com/libvips/libvips/blob/v8.18.7/libvips/resample/resize.c), [fixed-point phases](https://github.com/libvips/libvips/blob/v8.18.7/libvips/include/vips/interpolate.h)

The ordinary PNG companion publisher also accepts `--cli` for shared filtering.
The city publish step accepts the same executable through `SUPERSPEC_CITY_TEXTURE_CLI`
when it prepares ordinary companions. It keeps each admitted full-resolution
image, its glTF bindings and the geometry streams. Translucent pigment, mixed
linear roles and wider source channels use their existing path. The native CLI
advertises a separate filter budget so a 4096 × 4096 source can provide a PNG
companion while the Basis input budget stays at 12 million texels.

A production dispatch audit found that the native area filter admitted every
ordinary companion in the current Stoa sample: 192 Medium, 14 Low and 11 Very
Low. The wider-channel, mixed-role, oversized and translucent source paths
remain available for sources outside that sample and for explicit JS replay.

On fresh authored Medium Stoa, both paths prepared the same 195 texture pairs.
Every near image, material binding and geometry LOD byte matched. The native
companions totaled 59,042,746 bytes and the earlier companions 60,506,643 bytes.
Across eight sampled normal pages the mean absolute error in vector length fell
from 0.000952 to 0.000148. A cold replay through persistent native filters
published all 195 jobs in 40 seconds and reproduced every entry and companion
byte. The first native implementation took 106 seconds with one process per
image. The earlier libvips stage took 71 seconds. Other KTX2 and build work was
running during those separate measurements.

The shared native lane now reports the executable, command, exit status and
native diagnostic when the worker closes during a request. Mobile chart
sampling also reports the authored page and chart range. An atlas failure
aborts both owned workers and preserves the original diagnostic. Tests cover a
worker closing stdin during an 8 MiB upload and exiting after a partial reply.

## Fresh authored Stoa staging

The checked-in Stoa AML compiled for Medium, Low and Very Low. Each tier
baked all 14 authored building prototypes before packing its arena geometry,
lighting and distance streams. The raw entries and their full companions
are under `generated/phase6-texture-baseline/stoa-authoring/raw-*/`.

The atlas and texture comparison processed that same fresh raw Low and
Very Low source through both publishers. It retained identical material and
texture bindings, all 704 and 656 geometry views, geometry provenance,
lighting payloads and shadow parameters. The native packages have the same
reported desktop and phone first-frame texture residency as the baseline.
Decoded channel differences averaged 0.25 levels of 255 over 26 sampled
Low images and 0.58 over 14 sampled Very Low images.

| Stoa tier | Existing package bytes | Native package bytes | Streamed pairs |
| --- | ---: | ---: | ---: |
| Medium | 920,593,971 | 911,366,603 | 139 |
| Low | 29,204,369 | 29,130,153 | 40 |
| Very Low | 10,756,054 | 10,742,538 | 16 |

The fresh native Low and Very Low entries rendered at two and 32 meters on
WebGL and NVIDIA WebGPU. In the staged Klali game with Three r185.1, both
retained the authored first-person arms, network prediction and live shadow
resolution changes. The authored actors drew in 49 and 55 shadow passes,
respectively. Each game requested its expected entry once. The package
reports and viewer and gameplay captures are under
`generated/phase6-texture-baseline/stoa-authoring/`.

Fresh Medium kept all 781 geometry views, the 8,235,047-byte distance payload,
the v2 light field, and the original texture slots in both packages. Across
72 sampled KTX2 images the mean decoded channel difference was 0.094 of 255.
The current release replay reused all 772 KTX2 artifacts and reproduced the
native entry and 144 companions byte for byte. Desktop first-frame texture
residency estimates 11.79 GB, including 10.64 GB from 120 retained core images.

The native Medium entry drew the same authored 4096 × 4096 receiver at two
and 32 meters in WebGL and NVIDIA WebGPU without viewer validation errors.
The packed Three r185.1 Klali route drew six authored players and the local
cloth and skin arms, preserved predicted movement and shadow resizing, and
recorded 51 live actor shadow passes. A first development run logged a
destroyed shadow depth texture during a reload. A second run after Vite
finished optimizing dependencies completed with the same map and adapter.
[Three shadow target issue](https://github.com/mrdoob/three.js/issues/35085)

### Retained Medium texture companions

Removed on 2026-12-12 with the material overhaul: the companion admission keyed on the archived city's surface labels, which no live delivery carries, so `--stream-core`, `--no-streaming` and the label policy went with it. The record below is kept as history.

`city-medium-delivery.mjs --stream-core` uses the ordinary texture companion
admission, role filters and cache receipts for oversized PNG and JPEG pages.
The publisher keeps the full-size encoded images and their glTF texture slots.
Ordinary loaders can still read those near textures. A streaming adapter maps
the eligible slots to quarter-edge PNGs until the camera approaches a receiver.

Fresh authored Medium kept all 756 original texture definitions and image
payloads, and reused its 139 Basis companions. The option published 102 PNG
companions with the exact bytes of the ordinary native filter. The entry,
geometry and lighting checks covered the complete staged delivery. The package
grew from 911,366,603 to 953,586,203 bytes, its eager group went from 690,232,881
to 465,754,147 bytes, and estimated desktop first-frame texture residency went
from 11.79 to 3.32 GB. A replay with the option off reproduced the original
entry and all 144 companions byte for byte.

The authored 4096 × 4096 receiver drew at two and 32 meters on WebGL and
NVIDIA WebGPU. At ready both renderers had requested 559,849,335 bytes. The
separate WebGL hardware runs rose by 11,717 MiB with ordinary Medium and
3,682 MiB with the selected option. Draw and triangle counts matched. The
near WebGL capture matched every RGB pixel. The other three mean RGB
differences stayed below 0.18 of 255.

## Bulkhead reflection authoring

`superspec-materials bulkhead-reflection` generates the catalog's local
annular highlight from its seeded radius and angular fields. MaterialSpec's
quadrant filter reads precomputed luminance, and the casement recipe uses the
same filter with a wrapped sampling domain. The bulkhead's opaque PNG matched
all 589,824 decoded bytes of the shipped companion. Each freshly authored
Stoa tier carries that exact emissive image on the two ceiling bulkheads.
The nine casement maps matched their previous PNGs byte for byte. The NVIDIA
headless metal command produced all four maps and its reflection matched the
direct CLI output in every pixel. The seven native material authoring tests
and the Wasm authoring check passed.
[Kuwahara filters and local variation](https://www.kyprianidis.com/p/pg2009/index.html)

## Default building chart layout

The ordinary building publisher uses the Rust receiver chart planner when
the configured or installed materials CLI advertises that command.
`--atlas-cli PATH` selects a particular executable and `--atlas-cli js`
selects the JavaScript planner for comparisons. The receipt names the
planner executable as part of the producer identity. Pixel evaluation is
selected independently.

The ordinary full-density CPU bake uses the same executable to paint resized
charts when it advertises `paint-receiver-charts`. One framed worker serves a
building's color, normal and data maps. Equal-size charts copy clipped rows
locally. Reduced densities, earlier executables and `--atlas-cli js` use the
local sampler. Both paths keep the original gutters, role defaults and Sharp
encoder settings.

On fresh authored Stoa `building-0`, Medium, Low and Very Low produced
byte-identical GLBs with both chart planners. The three pairs held 19,172,
3,956 and 1,968 triangles in seven, three and three pages. The producer keys
distinguished the two paths and every receipt matched its file. All three
unflagged warm replays reused their output. Oversize and grouped chart
fixtures passed. A separate repeat of the optional checked physical field
bake produced the same complete Low GLB on the RTX 5060 Ti.

## Creeping fig leaf authoring

`superspec-materials vine-leaves` combines four authored vein stamps with the
shared MaterialSpec lattice fields. Pigment and packed roughness retain the
leaf UVs, quadrant palettes and vein antialiasing. `builtin:creeping-fig`
declares both shared images and the leaf's emissive and side settings. The
ordinary vine publisher uses that record for the placed foliage.

The native recipe reproduced all 6,291,456 RGB bytes from the two shipped
images. The authored Stoa vine command produced the same 2,744,512-byte GLB
as the existing Medium, Low and Very Low prototypes, including geometry,
samplers, material records and exact texture payloads.
Ordinary native GLB export also preserved the UV channel, both image roles,
the explicit linear emission, double-sided rendering and outline exclusion.

## Virtual sky panoramas

MaterialSpec authoring generates the virtual sky's four panoramas. Their
keys follow the existing per-material band and brush settings. The shared
quadrant filter wraps longitude and clamps latitude. The Three adapter
decodes and uploads the selected panorama when its first receiver needs it.

All 32,768 RGBA bytes matched the prior runtime generator across the four
settings. A local Node run spent about 34 ms producing all four prior
textures and 0.6 ms decoding them. The generated TypeScript data is 10.6 KB
compressed. The adapter filters captured and editable preview radiance when
the receiver requests it.

The packed Three adapter and the full Rustwater Station hardware suite
passed. The drain's radial reflection brightened 42,891 pixels on WebGL and
43,332 on NVIDIA WebGPU relative to the control material.

## Prepared captured reflection layers

`superspec-materials prepare-reflections CAPTURES_JSON NEW_DIRECTORY` produces
the normal filter for a captured reflection field. `--strong` also prepares
the broader layer. The capture's original sRGB pixels and placement record
remain available to older readers. `pack.mjs --reflections=PATH` selects the
field for a package. Its input key covers the capture, dimensions, filter
version and requested layers. The adapter filters on demand when a selected
layer lacks prepared pixels.

The five authored 128 × 64 Stoa captures matched all 491,520 uploaded RGBA
bytes, including the unfiltered layer. Local preparation of the complete
texture took about 8.5 ms versus 80 ms with live filtering. The capture record
grew from 164,423 to 492,749 bytes, or from 74,771 to 138,660 bytes compressed.
The smaller companion prepares the normal layer while the strong layer can
be evaluated on demand.

The authored compact Low delivery drew the same 115,142 triangles on WebGL
and 228,218 on NVIDIA WebGPU with each record. Both capture pairs matched
every pixel with the same draw counts. A separate raw-package run reached
the receiver and reported one late Chromium buffer-space error.

## Ochre passage plaster

`superspec-materials passage-ochre` combines the passage's authored mineral
tile and crack coverage with the shared MaterialSpec lattice fields. The
plaster palette, packed roughness and relief derivatives reproduced all
18,874,368 RGB bytes across the three 2048 × 1024 maps. The standard library
provides them through `builtin:ochre-passage-plaster`.

The native ItemSpec export bound all three maps to the shipped concrete
corner's front panel. The existing Stoa wall projection supplied the same
metre scale and clamped the three slots. The Medium, Low and Very Low
authored arena bindings loaded the original companion bytes at their new
catalog paths, and each staged raw entry held that same wall material and
its three decoded maps.

## Capability-selected native delivery

The published Stoa KTX2 commands require an installed materials tool that
advertises the requested native delivery commands. They search
`SUPERSPEC_MATERIALS`, beside the configured compiler or Studio, and in the
release build directories. Mobile atlas preparation and PNG publishing keep
their capability selection and JavaScript replay. The same native codec now
reads KTX2 headers and decodes the stored RGBA8 values for lighting and quality
measurement. A warm publication verifies only the fixed header after checking
the immutable receipt. PNG and JPEG lighting inputs use their existing path.

The native reader matched Three's reference decoder at the base, middle and
smallest mip of all 276 Low and 151 Very Low images, and of 53 sampled Medium
images. It read 424,955,748 identical RGBA8 bytes across ETC1S and UASTC. The
implicit native-tool discovery path reproduced the authored Very Low entry
and all eight companions byte for byte. Reading all three mips of the Medium
sample through the native pipe took 2.94 seconds. The in-process Three
reference took 0.78 seconds. Normal KTX2 publication only requests headers.
[Khronos KTX 2 format](https://registry.khronos.org/KTX/specs/2.0/ktxspec.v2.html)

The default native route reproduced the explicit native entry and every
companion on authored Stoa. Medium was 911,366,603 bytes with 144 companions,
Low was 29,130,153 bytes with nine, and Very Low was 10,742,538 bytes with
eight. The native PNG filter replay matched the Medium entry and all 355
companions. The explicit Very Low JavaScript replay matched the portable
entry and its eight companions.

The materials tool beside an explicitly selected geometry CLI also supplies
the atlas-only command. Admission checks the profiles and filtering used to
rescale placed pages. On authored Very Low, discovery reproduced the
explicit native tool's entry and 31 companions across 43 pages and 28,733
charts.

The updated authored Medium with the passage drain and maintenance fittings
completed in 32 minutes 57 seconds with three workers, 365 cold encodes and
405 verified reuses. Its 911,162,323-byte entry and companion set retained
781 physical geometry views, 8,313,747 LOD bytes and 2,585,700 probe bytes
exactly. The entry references 143 companions and 137 streamed texture
pairs.

The optional data-only delivery command shares the codec's artifact recipe
with Node through the generated contract. Its NUL-terminated prefix and
existing content keys reproduced the pre-move fixture digest.

After removing the JavaScript encoder, the ordinary authored publisher
reused all 1,188 verified KTX2 files across Medium, Low and Very Low. All
three entry GLBs, their manifests and all 160 companion files matched the
preceding native route byte for byte. Twelve NVIDIA WebGL and WebGPU
captures matched every RGB value. The JavaScript Very Low atlas-only
route reproduced the 14,804,490-byte entry and companion set over 43 pages
and 28,733 charts. All 106 publisher tests passed with the native texture,
geometry and planting commands enabled.

One Windows Low publish stopped advancing with several child processes
open. A fresh run of the same no-atlas route completed with 424 encodes,
86 cache hits and a 35.4 s texture stage. The cause of the earlier stall
remains undetermined.

A later Low control stopped with both one-shot texture workers and framed
filters idle under Node 24.11.1 (libuv 1.51.0). On the same Windows host, a
two-pipe test of 64 KiB replies stalled after one transaction under that
version and completed all 16 with the official Node 24.16.0 build
(libuv 1.52.1). Both versions completed the smaller native filter replay of
120 framed requests. The fixed runtime completed the full native Low publish in
4 min 52 s. Its 29,200,194-byte entry and companion set matched the listed
content hashes and passed LOD provenance verification. All 113 publisher tests
passed on that runtime with native fixtures enabled.
[Node Windows pipe report](https://github.com/nodejs/node/issues/58135) ·
[Windows named-pipe fix](https://github.com/libuv/libuv/pull/4784)

The fresh authored Stoa probe-filter entry also published with native mobile
atlas and KTX2 staging. Debug and optimized Low materials tools produced the
same 66,123,845 bytes, including all 15 companions and verified LOD provenance.
The optimized Very Low entry and 11 companions totaled 27,677,807 bytes.
Each reduced atlas retained 25 coarse receiver records and one full record.
The earlier Windows pipe error did not reproduce on these runs.

### Encoded PNG input for ordinary companion mips

The ordinary PNG companion publisher can send a small opaque RGB PNG to
the existing native area-filter worker. The worker decodes it under the
portable image budget and uses the same color, tangent-normal or data
resampler as the raw path. The existing publisher still owns PNG encoding
and artifact identity. Prepared RGBA from the KTX2 publisher goes directly
to the raw filter. Old tools and large inputs use the established route.
After reading a complete encoded frame, the worker can request a raw retry.
A real RGB APNG had the same Sharp metadata as a static PNG. The raw retry
preserved its near and far files and left the worker ready for the next
request. Invalid or truncated framing still terminates the worker.

Use the fast path through 2,097,152 source texels for the measured ordinary
PNG workload. Nineteen native-filtered images in the authored Medium Stoa
pack met that threshold. Their input traffic fell from 102,930,160 RGBA
bytes to 20,153,960 PNG bytes. Across 15 alternating, same-worker source
samples, Sharp decode plus raw filter cost 314.1 ms in total. Encoded
filtering took 284.1 ms and returned the same pixels. Larger normal maps
favored Sharp decode. End-to-end cold timings varied with concurrent load
and do not establish an overall publisher speedup.

The final replay produced the same 193 companions at 57,369,955 bytes.
Its entry hash and all 353 referenced files matched the original
publication byte for byte. The measurements and receipt are in
`generated/verification/encoded-png-lods/`.

## Cabinet transfer prints

`superspec-materials cabinet-markings [CLEAN_PRINT_PNG] NEW_DIRECTORY`
applies seeded paper grain and tag-edge foxing to the cabinet's six transfer
prints. The editable SVG sits beside a fixed raster. Its raster was recovered
from the shipped print and the former weathering formula so generation no
longer depends on which fonts the authoring machine substitutes.

The native recipe reproduced all 1,048,576 decoded RGBA bytes. The shipped
Utility Cabinet keeps its reusable `builtin:cabinet-markings` finish. Both
authored Stoa placements and all three staged raw tiers kept the same
cabinet companion pixels.

LevelSpec's existing lens and cabinet launchers still accept an output
directory and an output filename, respectively. They call the native
`ribbed-opal-cover` and `cabinet-markings` recipes. The sibling launchers
reproduced all five native PNG files with a preexisting lens directory and
a custom cabinet filename. Executable discovery also reads recipe names
listed together in native help.
