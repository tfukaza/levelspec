# Baked lighting: architecture proposal

**Architecture proposal from 2026-11-26.** Supersedes the ambient occlusion and
indirect-light parts of the runtime that [lighting-settings.md](lighting-settings.md)
describes. The lighting record stays the single source of truth; this plan adds
what it needs to describe a baked scene and fixes which stage owns each part of
the light.

The [lightmap optimization plan](lightmap-optimization.md) sets the implementation
order for receiver selection, spatial pages, delivery, and the TreeSpec GI handoff.
See the [export guide](../EXPORTS.md#published-static-lighting) for the shipped interface.

## Why

SuperSpec scenes are static. Their lighting can be computed once, offline, to
convergence, and shipped as data that the runtime only reads. Real-time systems
such as Unreal Engine 5's Lumen trade that away for dynamism. They gather a few
noisy rays per pixel and hide the noise with temporal accumulation and screen-space
reuse. The result is fuzzy indirect light, boiling, ghosting, light leaks and light
that pops when its source leaves the screen. None of that cost buys us anything,
because nothing in our scenes moves the light.

Principle: **the bake owns quality, the runtime owns nothing but lookups.** No
screen-space GI, no temporal accumulation, no runtime ray tracing, no stochastic
term anywhere in the shipped lighting path. Every pixel's lighting is a
deterministic function of baked data, the material and the view.

## What exists today (2026-11-26 review)

| Piece | Where | Transport it produces |
| --- | --- | --- |
| CLI baker (Cycles) | `crates/cli/assets/lighting/bake.py`, `crates/cli/src/workflows/bake.rs` | sky direct + sky indirect + lights' indirect, in compiler UV1, EXR pages with mips and a hashed manifest |
| World baker (Cycles) | `tools/world-lighting/bake.py` | sun/sky **indirect only**, a sun shadow mask, short-radius AO; Blender unwrap; a brush filter baked into the data |
| Probe baker (Rust) | `crates/engine/src/worldspec/bounced_light.rs` | **one** bounce into an ambient cube (six directional values per probe), RGB8 ×2; half float since step 0 |
| Runtime sky | `browser/renderer/rendering.ts`, `adapters/three/src/worldSpecLighting.ts` | hemisphere light + `RoomEnvironment` (an indoor studio) as IBL, **no visibility** |
| Runtime AO | `browser/renderer/ambient-occlusion.ts`, `adapters/three/src/cityOcclusion.ts` | GTAO over the whole lit frame; horizon AO after tone mapping |

Defects this plan removes:

1. Three bakers with three different definitions of "indirect light", two of them
   depending on an external renderer (Blender's Cycles).
2. Sky light on receivers is a runtime hemisphere with no visibility, darkened only
   by short-range AO: the "flat ambient + AO" approximation.
3. Bake and runtime use different skies (uniform colour vs. hemisphere + indoor room).
4. Path-traced bounce is multiplied by AO again (double occlusion).
5. Screen-space AO darkens direct sunlight, specular and emission.
6. Probes clip above irradiance 2.0, band in dim light, and have no validity
   (leaks through walls).
7. Instanced and skinned meshes receive no baked GI from lightmaps.
8. Style (brush filtering) is baked into physical data, so a style edit rebakes
   light transport.

## The transport contract

Exitant radiance at a point is split into terms. **Each term has exactly one
owner.** No term is computed twice, and no term is darkened by a stage that does
not own its visibility.

| Term | Owner | Static receiver | Dynamic / instanced receiver |
| --- | --- | --- | --- |
| Sun, direct diffuse + specular | runtime BRDF | analytic sun × **baked visibility mask** | analytic sun × live shadow map |
| Sky, direct | **bake** | lightmap | probe volume |
| All indirect diffuse (sun, sky and emitter bounces, N bounces) | **bake** | lightmap | probe volume |
| Local lights (spot, point, area, emissive), direct + indirect | **bake** (`baked` mode) | lightmap | probe volume |
| Indirect specular | **bake** | reflection volume × specular occlusion | reflection volume × specular occlusion |
| Emission | material | as authored | as authored |

Consequences:

- **AO is not a lighting term.** The baked transport already contains every
  occlusion at lightmap scale. Occlusion survives in only two places:
  - *Specular occlusion*: baked sky visibility (optionally a bent normal) limits the
    reflection volume where the hemisphere is closed.
  - *Sub-texel material occlusion*: the occluder service's `occlusion` plane, at
    the material's texel density, for crevices smaller than a lightmap texel. To
    avoid double counting, its ray distance is capped at the lightmap texel size
    for that receiver, and it multiplies indirect light only.
- **The record's `ambient` and `environment` become bake inputs**, not runtime
  lights, for every receiver with baked data. They remain runtime lights only for
  a scene that has not been baked (an unbaked preview), which is reported as
  such.
- **The sun is the only light evaluated live** on static receivers. That keeps
  highlights crisp and normal maps responsive to the sun. Its *visibility* is
  baked.
- **Mixed lights (later).** A light may be `mixed`: live direct, baked indirect.
  This is the only escape hatch for a light that must change; v1 does not need it.

### Local lights and emitters

Lamps and signs are part of v1. The record's `lights[]`, limited to one sun today,
admits more lights (an additive change):

- `kind`: `directional` (the sun, still at most one), `point`, `spot`, and `area`
  (a rectangle or disc with a side), each with position, colour, intensity, range
  and, for spots, cone angles, in the same units the probe baker's spots use today
  (inverse square with a smooth range cutoff).
- `mode`: `baked` (the default and only v1 mode for local lights): their direct
  **and** indirect light go into the lightmap and probes.
- **Emissive surfaces are emitters automatically.** A sign's emissive material
  lights the scene by its emitted radiance, with no light declared; the baker
  samples emissive triangles as area lights. A per-material `emitsLight: false`
  opts a decorative glow out.
- Specular highlights of baked lights are not evaluated per pixel. Reflection
  volumes are captured after the bake with emitters visible, so a glossy surface
  still shows the sign or lamp reflected in it.
- Night scenes need no special case: a sky of low intensity plus local lights is
  the same transport.

## The sky

One `sky` definition is read by the baker, the reflection-volume capture and the
unbaked preview, so all three agree:

```jsonc
"sky": {
  "kind": "gradient",                 // "uniform" | "gradient" | "image" (catalog HDRI)
  "zenith": [0.55, 0.70, 1.0],        // linear RGB radiance
  "horizon": [0.85, 0.85, 0.80],
  "ground": [0.18, 0.18, 0.14],       // below the horizon, for open edges of a world
  "intensity": 0.65,
  "rotation": 0.0                     // radians about +Z, as environment.rotation
}
```

It replaces `RoomEnvironment` as the reflection fallback. The existing `ambient`
and `environment` fields map onto it during reading (an additive change to version
1: a record without `sky` derives one), so old records keep their meaning.

## Artifacts

Every artifact is keyed by exactly the inputs that affect its pixels
([AGENTS.md](../../AGENTS.md)). Two stages are kept apart so that a style edit
never rebakes light transport:

1. **Physical transport** keyed by geometry, lightmap UVs, albedo (diffuse colour
   only, not normal or roughness), lights, sky and bake settings.
2. **Styled lighting** keyed by the physical artifact plus the style parameters
   (brush filter, painted bands). Optional; a scene without style ships stage 1.

| Artifact | Content | Encoding (ship) |
| --- | --- | --- |
| Surface lightmap | irradiance in compiler UV1, per atlas page, with safe mips | half float; BC6H / ASTC HDR where supported; RGB9E5 fallback |
| Directional lightmap | monochrome L1 SH beside the RGB L0 irradiance, so normal maps respond to indirect light | RGBA8 per page; not read on Very Low |
| Sun visibility | a **signed distance to the shadow edge**, not a coverage mask, so shadows stay sharp at low resolution and the record's softness and noise are applied at runtime | R8/R16, own resolution |
| Sky visibility | open fraction of the sky (+ optional bent normal) for specular occlusion | R8 / RG8, lightmap resolution |
| Irradiance volume | per-volume grid of RGB L1 SH probes, half float, plus per-probe validity | 3D textures |
| Reflection volume | box-projected, GGX-prefiltered cubemap, captured from the baked scene | KTX2 cube, mipped |

The distance-field sun mask (Valve's technique for crisp baked shadows) keeps
shadow edges sharp at any lightmap resolution, and gives the style stage an exact
distance to the edge to shape.

### Style stage

Painted styling is baked. The style stage reads the physical artifacts and the
record's style parameters and writes the artifacts the runtime reads:

- the brush filter and painted bands over the irradiance (today's `brush_filter`
  and `probe_transport.paint`, ported into the Rust baker);
- the `illustration` shadow: softness, spread, maximum softness, wrap and edge
  noise applied to the sun's distance field, and the shadow tint and darkness
  folded into the stored visibility;
- painted bounce marks on probes, so instanced receivers match lightmapped ones.

Because the physical stage is keyed separately, a style edit reruns only this
stage (seconds), never the path tracer. The runtime applies no painted lighting
of its own on baked receivers; the shader-side painted bounce in
`worldSpecBounce.ts` and the shadow style's runtime noise remain only for
unbaked previews and for dynamic objects.

## Volumes: the extensible primitive

A scene's lighting record gains `volumes[]`. A volume is a box with a kind; each
kind registers its bake producer, its artifact schema, its runtime consumer and
the tiers that honour it. A consumer that does not implement a kind reports it
once and continues, as the record's consumer contract already requires.

```jsonc
"volumes": [{
  "id": "arcade",
  "kind": "irradiance",                // registered kind
  "bounds": { "min": [0, 0, 0], "max": [24, 6, 5] },  // Z-up meters
  "blend": 0.5,                        // meters of falloff into neighbours
  "priority": 1,                       // higher wins where boxes overlap
  "spacing": 0.5                       // kind-specific settings
}]
```

Initial kinds:

| Kind | Purpose |
| --- | --- |
| `irradiance` | probe grid for dynamic, instanced and foliage receivers; finer spacing where it is placed |
| `reflection` | box-projected reflection capture; replaces the global studio environment |
| `density` | lightmap texel density override (more texels in a shopfront, fewer on a far roof), like Lightmass importance volumes |
| `interior` | declares an enclosed space: the baker validates that no sky reaches it except through openings, and probes inside reject samples from outside |

Later kinds fit without changing the contract: `fog` (baked static in-scattering),
`emitter` (an area light as a box face), `bakeExclusion`. A scene with no
volumes gets one automatic `irradiance` and one `reflection` volume fitted to its
bounds, which is today's behaviour, made explicit.

## The baker

**One estimator, defined in Rust**, behind the compiler's `authoring` feature, on
the occluder service's BVH (`crates/engine/src/authoring/occlusion.rs`). It is a
generic lighting baker, not a WorldSpec one: it moves out of
`worldspec/bounced_light.rs` to `authoring/lighting/` so that MaterialSpec, ItemSpec
and WorldSpec scenes bake the same way. Filesystem output stays in the CLI
adapter.

- Per-texel cosine-weighted path tracing with next-event estimation for the sun,
  the sky and emitters; configurable bounce count (default 4); Russian roulette
  after bounce 2.
- Deterministic low-discrepancy sequences (Owen-scrambled Sobol), seeded per texel
  from its identity, so native, Wasm and any thread count give the same bytes.
- **Convergence instead of denoising.** Each texel samples until its estimated
  variance falls under a target, up to a cap. Texels that hit the cap are counted
  and reported, and the artifact's status is `converged` or `preview`. A
  chart-aware, edge-preserving filter is an explicit, keyed step for `preview`
  bakes only.
- **Texel validity.** A texel whose rays mostly hit back faces lies inside
  geometry: it is invalidated and dilated from valid neighbours. This is the main
  cure for light leaking under walls.
- **Seams.** Charts are padded, and texels on either side of a UV seam are
  stitched to agree on the shared edge.
- **Probes.** Probes are baked by the same estimator. A probe inside geometry is
  invalid. A probe near a wall is pushed to its open side. Probe lookups weight
  neighbours by validity, and optionally by baked visibility (DDGI-style depth
  moments, precomputed rather than updated).
- Lightmap UVs are the compiler's UV1 (`superspec_export::prepare_lightmap_sized`),
  never an unwrap in Blender.
- **No external software.** Lighting is computed entirely inside SuperSpec: no
  Blender, Cycles or other third-party renderer, as a producer or as a reference.
  Correctness comes from analytic tests (see [Verification](#verification)), not
  from comparison with another renderer.
- **A GPU baker later.** A WebGPU compute backend with the same estimator may
  accelerate bakes. As the roadmap says of material bakes, the GPU output is a
  preview and the CPU result is the reference.

## Runtime

One shader module shared by the Studio viewer, the three.js adapter and the game
runtime (`#render-engine`):

```
diffuse  = albedo/π · E                // E: lightmap, or probe volume for dynamic receivers
         + sun_BRDF · sunVisibility(distance field, style)
specular = sun_BRDF_spec · sunVisibility
         + reflectionVolume(R, roughness) · specularOcclusion(skyVisibility, bentNormal)
         + emission
```

- The hemisphere and environment diffuse terms are off on baked receivers.
- No screen-space AO in the default path. The `horizon` method remains as a named,
  non-physical style effect. It multiplies only the sun's direct term, which is
  what it imitates (contact shadow), never indirect light or the tone-mapped image.
- A dynamic object's own shadow on static ground comes from a live shadow map
  restricted to dynamic casters, combined with the baked mask by `min` (the
  shadowmask approach).
- Instanced, skinned and foliage meshes read irradiance volumes. They never get
  "no GI".

## Tiers

The bake is the same on every tier; tiers differ only in how much of it is read.

| Tier | Reads |
| --- | --- |
| Very Low | lightmap mip 1, no directional term, global reflection only |
| Low | lightmap, distance-field sun mask, global reflection |
| Medium | + directional lightmap, local reflection volumes, specular occlusion |
| High | + full-resolution pages, probe visibility weighting |

Baked lighting is cheaper than today's screen-space passes on every tier, which
serves the iPhone target. Medium's look **will change**: sheltered spaces get
darker and pick up bounce colour, and sunlit corners lose the AO darkening. The
user signed this off on 2026-11-26.

## How this avoids Lumen's failure modes

| Failure | Cause in real-time GI | Here |
| --- | --- | --- |
| Fuzzy, low-frequency GI | few rays, heavy spatial reuse | converged per-texel bake; density volumes; directional lightmaps |
| Boiling, crawling noise | stochastic per-frame rays | no stochastic term at runtime |
| Ghosting, lag | temporal accumulation | no temporal accumulation |
| Light vanishing off-screen | screen-space tracing | no screen-space tracing |
| Leaks through thin walls | coarse distance fields / probes | texel validity, probe validity, `interior` volumes |
| Soft, blurry shadows | low-resolution caches | distance-field sun mask, style applied at runtime |
| Double darkening | AO stacked on GI | one owner per term; AO is not a light term |

The price: moving the sun, opening a wall or adding a lamp needs a rebake. For our
scenes that is the right trade.

## Ownership

- Record (`sky`, `bake`, `volumes[]`, local lights and their `mode`, the material
  `emitsLight` opt-out): `superspec-types`, read in
  `superspec-model`; Rust and TypeScript readers share fixtures, as
  `lighting.default.json` does today.
- Sky presets and HDRIs: `superspec-catalog`. Theme choices (Kowloon's sky,
  default volumes per building kit): `worldspec::themes::kowloon`.
- Baker: `crates/engine/src/authoring/lighting/` (generic; no `worldspec` import).
- File output: the CLI adapter.
- Delivery: the exporter writes artifacts beside the GLB under
  `extras.superspec.lighting`, keyed and hashed as the CLI's manifest already is.
- Runtime: one shader module consumed by `browser/renderer` and `adapters/three`.

## Verification

Behaviour tests with independently derived expectations, no golden images:

- **Furnace tests.** Under a uniform sky, an open plane's irradiance equals the
  sky's. Inside a closed box of albedo ρ lit by an emitter, the irradiance matches
  the analytic series (ρ⁰ + ρ¹ + …) to the bounce count.
- **Leak test.** A sealed room with sun and sky outside has zero irradiance inside.
  With a window, light appears only on surfaces that can see through it.
- **Seam test.** Texels across a UV seam agree within tolerance.
- **Probe/lightmap agreement.** A probe and a lightmap texel at the same point and
  normal agree within tolerance.
- **Term ownership.** For a baked receiver, turning the hemisphere and environment
  off changes nothing; turning the sun off removes exactly the live direct term.
- **Estimator checks.** A single diffuse bounce between two parallel planes and
  between perpendicular planes matches its closed-form form factor; a point under
  an infinite occluding plane edge matches the analytic sky-visibility fraction.
  Doubling the sample budget moves a converged texel by less than its reported
  variance.
- **Parity.** Native and Wasm bakes are byte-identical.
- Scene checks on the washroom (`tests/browser/material-washroom-browser.mjs`) and a
  Kowloon map, in the authored map and the game delivery, for each affected tier.

## Steps

0. **Quick fixes, independent of the rest.** Stop multiplying path-traced bounce by
   AO (`staticLighting.ts`, `webgpu-static-lighting.ts`); store probes as half
   float. Changes baked worlds' pictures slightly (signed off).
   *Done 2026-11-26.* Probe volumes are record version 2 (little-endian binary16,
   36 bytes per probe); version 1 still loads. On the Stoa industrial courtyard
   (native atlas) the old receiver had removed 17% of traced bounce, over half of
   it on 16% of texels; Medium now brightens creases, reveals and contacts, and
   Low and Very Low are unchanged because their AO exponent is 0. On the
   probe-lit Kowloon Stoa and industrial bench, dim irradiance goes from 14 to
   ~7,700 levels; no probe there exceeded the old 2.0 ceiling.
1. **Contract and record.** Document term ownership; add `sky`, `bake`,
   `volumes[]` to the record (additive, version 1) with shared fixtures.
   *Done 2026-11-26*: specified in [the record](lighting-settings.md#baked-lighting-fields-and-term-ownership-2026-11-26);
   `Term::owner` in `superspec-types`; Rust and TypeScript read the same fixtures.
   Nothing reads the new fields yet.
2. **Rust baker, lightmaps.** Sky direct + N bounces into compiler UV1, texel
   validity, seams, convergence status; furnace, leak, seam and estimator tests.
   *Baker done 2026-11-26* in `crates/engine/src/authoring/lighting/` (behind
   `authoring`): Owen-scrambled Sobol paths per texel until the relative standard
   error meets `bake.targetError` or `bake.maxSamples` (then the bake is a
   `preview`); texels whose first rays mostly meet back faces are invalid and are
   filled from their chart; seams are stitched; gutters are filled. Analytic tests:
   open plane, white furnace, half-plane sky visibility, wall over a sunlit floor
   (ρS/2, and no direct sun in the map), sealed and windowed room, texel validity,
   seams, determinism. `superspec-gi --lightmap STAGE` runs it on a native-surface
   stage. On the Stoa industrial courtyard at 1024² with the defaults: 131 s,
   1.7 M paths/s, 332 k valid texels, 152 k invalid (faces buried in other solids,
   such as panel backs against walls; whole buried charts stay black), and 55% of
   valid texels capped at 1,024 paths, so production bakes need a higher cap.
   Not yet: native/Wasm byte parity run (it builds for Wasm), and wiring into the
   CLI `bake` workflow and the exporter, which come with the cut-over.
3. **Runtime cut-over.** Baked receivers read the lightmap; hemisphere and
   environment diffuse off; screen-space AO off by default; `horizon` restricted
   to direct sun. Washroom and Kowloon verified per tier.
   *Receiver done 2026-11-26.* `worldSpecStaticLighting` version 2 is RGB irradiance
   (sky and every bounce) and A open sky; `shadow` stays the sun mask. On WebGL and
   WebGPU it replaces three's hemisphere and environment diffuse (`irradiance`,
   `iblIrradiance`), and A drives Lagarde specular occlusion; material AO maps still
   apply, the atlas has no AO of its own. A version 2 bake under another sun is stale
   and the scene is treated as unbaked (the WebGPU preflight agrees). Version 1 still
   loads. `superspec-gi --lightmap` reads the stage's lighting record (sun, sky, bake
   settings); `bakeWorldLighting(..., { giSource: "lighting" })` writes version 2.
   Stoa industrial courtyard at 2048², defaults: a preview (1.95 M valid texels,
   cap 1,024 paths). It renders on WebGPU (installed Chrome; Playwright's headless
   shell has no adapter) as on WebGL, apart from the unported reflection probes.
   **Re-authoring for an occluded sky.** The courtyard's sky was derived from the
   record's `ambient` (0.78), which the unbaked path applies unoccluded everywhere;
   baked, the median sky view out of the sun is 0.18. Its record now states its sky
   (the hemisphere gradient at intensity 4) and exposure 1.5, fitted from separate
   sky and sun bakes; matching the old shade with sky alone would have needed a sky
   brighter than the sun. The illustration shadow style also darkened all light in
   shade by `darkness`, which stood in for occlusion over the unoccluded fill; over a
   version 2 atlas it keeps its tint's hue and drops the darkness (painted strokes keep
   the authored tone). Result on the wall-cables view: shaded floor 81 against 78
   before (8-bit), soffits under the galleries darker (they see less sky); WebGL and
   WebGPU within 2 levels, and Low and Very Low match Medium. Not yet: `horizon`
   restricted to the sun (it is only off on baked scenes), the CLI `bake` workflow and
   the exporter, and the washroom and Kowloon checks (Kowloon is probe-lit and
   unaffected).
4. **Local lights and emitters**: `point`, `spot`, `area` lights and emissive
   surfaces in the record and the baker; verified on a Kowloon street with signs.
5. **Sun visibility as a distance field** and the **style stage** (brush filter,
   painted bands, illustration shadow), baked.
6. **Irradiance volumes** (RGB L1 SH, validity) replacing the ambient cube;
   instanced, skinned and foliage receivers use them.
7. **Reflection volumes and specular occlusion**, replacing `RoomEnvironment`.
8. **Directional lightmaps** (monochrome L1) **and `density` volumes.**
9. **Retire every Blender dependency** once its scenes bake through the new path:
   `tools/world-lighting/` (`bake.py`, `probe_transport.py`), the CLI's Cycles
   workflow (`crates/cli/src/workflows/bake.rs` and
   `crates/cli/assets/lighting/`: `bake.py`, `calibrate.py`, `lightmap_io.py`),
   and the ambient-cube probe baker. The CLI's `bake` command keeps its name and
   manifest shape and runs the Rust baker.

## Research addendum: clean results and small delivery (2026-11-27)

**Status: proposed additions, not yet scheduled.** A survey of shipped baked
pipelines (Call of Duty, The Last of Us, Unity, Bakery, Frostbite) against this
plan. The plan already matches production practice on term ownership, texel and
probe validity, the distance-field sun mask, monochrome L1 directional lightmaps
and box-projected reflections. The additions below close the remaining gaps. None
of them needs external software.

### Clean results

| Addition | Where | What it fixes |
| --- | --- | --- |
| **Least-squares seam stitching**: points along every split UV edge, one error term per point from both sides' *bilinear* lookups, the whole system solved in the least-squares sense (The Last of Us, SIGGRAPH 2013) | step 2, replaces pairwise stitching | seams that still show under bilinear filtering; no runtime cost |
| **Filtered-result fitting**: solve texel values so the *filtered* lightmap matches the estimated irradiance, rather than storing point samples (Activision, "Hemispherical Lighting Insights", 2024) | step 2, after convergence | blur and leaks at a given resolution; lets pages be smaller |
| **Chart padding by sampling filter**: at least 2 texels for bilinear, 4 for bicubic | lightmap UV packing | bleeding between charts |
| **Bicubic lightmap sampling** on Medium and High; bilinear on Low and Very Low | runtime shader module | bilinear "diamond" blockiness; allows half-resolution pages |
| **Normalized reflection volumes**: divide each capture by its own diffuse irradiance offline; at runtime multiply by the receiver's irradiance (lightmap or probe) (Black Ops II, Infinite Warfare) | step 7 | reflections too bright in dim corners; fewer captures needed; reflection leaks |
| **Hemisphere/cone occlusion of probe SH** for normal-mapped receivers (Activision 2024) | step 6 | probe light leaking where a normal map faces into a wall |
| **Preview-only filter**: an edge-avoiding à-trous filter guided by normal, position and chart identity, written in the baker | step 2, `preview` status only | noise in capped texels without an external denoiser |

### Small delivery

Approximate cost of one 2048² page with mips: RGBA16F ≈ 42 MB, BC6H or ASTC
HDR 4×4 ≈ 5.6 MB, ASTC HDR 6×6 ≈ 2.5 MB, then Zstd on disk.

1. **Ship KTX2 with Basis Universal UASTC HDR** (4×4, or 6×6 where quality
   allows). One file transcodes to BC6H on desktop and ASTC HDR on Apple GPUs, and
   it is Zstd-compressed by default. The runtime picks the target from WebGPU's
   `texture-compression-bc` / `texture-compression-astc` features, with RGB9E5 as
   the uncompressed fallback. This settles the open decision on the shipped HDR
   format.
2. **Separate luminance and chroma**: L0 brightness at page resolution, colour at
   half or quarter resolution. Indirect colour varies slowly; a stylised scene does
   not show the loss.
3. **Lower page resolution, detail from elsewhere**: material occlusion and normal
   maps carry sub-texel detail, bicubic sampling hides the texel grid, and `density`
   volumes spend texels where the camera goes.
4. **Probe-lit small parts**: bolts, cables, clutter and foliage read irradiance
   volumes rather than taking atlas space (a probe is 36 bytes).
5. **Sparse probe bricks**: store probes only in bricks near geometry, at several
   densities (as Unity's Adaptive Probe Volumes do), instead of a uniform grid that
   is mostly empty air.
6. **Vertex-baked irradiance** as an option for already dense meshes: no UVs, no
   atlas space.
7. **Small reflection captures**: with normalization, 128² prefiltered cubes (or
   octahedral maps) suffice; the roughest lobes can use the probe SH alone.
8. **Later, to watch**: learned irradiance volumes (Activision's Neural Light Grid,
   SIGGRAPH 2024; Coomans et al., "Real-time Rendering with a Neural Irradiance
   Volume", 2026) are far smaller than grids and leak less, at higher
   implementation cost.

### Proposed order

1. Least-squares seam stitching and filtered-result fitting in the baker (step 2).
   Verified by the existing seam test plus a test that a bilinear lookup across a
   seam agrees on both sides.
2. Bicubic sampling on Medium and High, and 4-texel chart padding.
3. KTX2 UASTC HDR delivery with half-resolution chroma, through the exporter.
4. Normalized reflection volumes (step 7).
5. Sparse probe bricks and SH hemisphere occlusion (step 6).

With filtered-result fitting and bicubic sampling, the Stoa courtyard bake (55% of
valid texels at the 1,024-path cap) can move to a lower page resolution and spend
the same paths on fewer texels, which serves both convergence and delivery size.

### Sources

- Iwanicki, [Lighting Technology of The Last of Us](https://discmaster.textfiles.com/file/16678/SIGGRAPH%202013%20-%20Disc%201.iso/content/talks/20-284.pdf), SIGGRAPH 2013 (seam stitching)
- Iwanicki and Sloan, [Precomputed Lighting in Call of Duty: Infinite Warfare](https://research.activision.com/publications/archives/precomputed-lighting-in-call-of-dutyinfinite-warfare), 2017; [Rendering of CoD IW](https://www.activision.com/cdn/research/2017_DD_Rendering_of_COD_IW.pdf)
- Lazarov, [Black Ops II physically based shading notes](https://blog.selfshadow.com/publications/s2013-shading-course/lazarov/s2013_pbs_black_ops_2_notes.pdf), 2013 (environment map normalization)
- Roughton, Sloan, Silvennoinen and Shirley, [Hemispherical Lighting Insights](https://research.activision.com/publications/2024/05/hemispherical-lighting-insights), 2024
- Iwanicki, Sloan, Silvennoinen and Shirley, [The Neural Light Grid](https://research.activision.com/publications/2024/08/Neural_Light_Grid), 2024; Coomans et al., [Real-time Rendering with a Neural Irradiance Volume](https://arxiv.org/abs/2602.12949), 2026
- Unity, [Adaptive Probe Volume artefacts](https://docs.unity3d.com/Manual/urp/probevolumes-troubleshoot-artefacts.html) and [HDRP lightmap fidelity](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.0/manual/lightmapping-improve-visual-fidelity.html) (validity, virtual offset, chart padding)
- Binomial, [Basis Universal](https://skia.googlesource.com/external/github.com/BinomialLLC/basis_universal/+show/HEAD/README.md) (UASTC HDR, KTX2)

## Research addendum: small props and receiver classes (2026-11-27)

**Status: proposed, not yet scheduled.** Today `superspec_export::prepare_lightmap_sized`
unwraps every visible mesh into one atlas page with 2-texel padding, so every
prop gets its own charts however small, and a scene that needs a second page
fails. Shipped engines light only large geometry with lightmaps and light
small parts more cheaply.

### What other engines do

- Call of Duty: Infinite Warfare lightmaps only the big base geometry; its 2024
  course describes three baked layers (lightmaps, surface light probes, a probe
  grid).
- Unity lightmaps only the most detailed LOD; lower LODs use probes. Reusing
  LOD0's lightmap region for lower LODs is not built in, and Unity staff suggest
  copying LOD0's lightmap index and scale/offset instead.
- Unity's terrain can bake one probe per tree instance and light the tree from
  it. Grass and detail meshes take no lightmaps.
- Small props lightmap badly. Below roughly 8×8 texels a chart is mostly padding:
  a 4×4 chart with 4-texel padding occupies 12×12 texels, about 9× its useful
  area.

### Receiver classes

Each mesh gets a class at bake time. The rule is automatic: the chart size it
would get at the page's texel density (under about 16 texels per side means it is
small). Authors can override the class with `density` volumes or a per-item hint.

| Class | Storage | Lighting | Notes |
| --- | --- | --- | --- |
| **Own charts** (today) | charts + padding | best for large flat parts | for large parts only |
| **Cluster charts** | same texels, less waste | as own charts | a prop's charts are packed next to its host's, so a cluster (shopfront, signs, vents) is one contiguous region and can load or drop as a unit |
| **Borrowed host texels** | none | good with directional lightmaps (step 8), evaluated with the *prop's* normal | the prop's UV1 points into its host's charts near the contact. Sample just outside the prop's footprint so its own contact shadow on the host does not darken it |
| **Per-instance probe** | 36 B per probe (RGB L1, half float); two for a vertical gradient | smooth, no contact detail | does not need directional lightmaps, so it can come first |
| **Per-vertex** | a few bytes per vertex per instance | good on dense meshes | no UVs, no padding |
| **Probe volume** (step 6) | shared grid | coarsest | the fallback for everything |

### Two layers for repeated items

The light inside an item does not depend on where it is placed: its
self-shadowing, crevices and bounce within the item. Bake that **once per ItemSpec
asset**, in the item's own texture space, and share it across every instance.
With the few shared variants per part type the procedural budget allows, a whole
city's vents, AC units and pipes carry a handful of these bakes.

The world's light on an instance comes from its class (a probe or borrowed host
texels). Contact darkening against the wall or floor it touches comes from a
per-instance, per-vertex sky visibility (one byte per vertex). A prop that is not
lightmapped stays in the baker's BVH as an occluder, so its shadow on the host is
still in the host's lightmap.

### Tiers

The bake produces every representation a prop qualifies for. The cheap ones
(probes, borrowed coordinates) cost bytes. Lightmap pages are split per cluster,
which also removes the one-page limit, and a tier downloads only the pages it
reads.

| Tier | Large parts | Medium props | Small props |
| --- | --- | --- | --- |
| High | own charts, full resolution | own charts | borrowed host texels + item bake |
| Medium | own charts | borrowed host texels + item bake | per-instance probe + item bake |
| Low | own charts, mip 1 | per-instance probe + item bake | per-instance probe |
| Very Low | lightmap L0 only | probe volume | probe volume |

Medium's look may change for this (decided 2026-11-27).

### Proposed order

1. Receiver classification at bake time, and per-instance probes for small props
   (no dependency on directional lightmaps).
2. Item-level self-lighting baked once per ItemSpec asset, plus per-instance
   vertex sky visibility.
3. Cluster-packed pages and loading lightmap pages per tier.
4. Borrowed host texels, after directional lightmaps (step 8).

Verification: a borrowed-texel prop and a probe-lit prop agree with an
own-charts bake of the same prop within tolerance on flat-lit surfaces; a
non-lightmapped prop still shadows its host; Low downloads no page it does not
read.

### Sources

- Iwanicki and Sloan, [Precomputed Lighting in Call of Duty: Infinite Warfare](https://research.activision.com/publications/archives/precomputed-lighting-in-call-of-dutyinfinite-warfare), 2017; [Hemispheres course notes](https://advances.realtimerendering.com/s2024/content/Roughton/SIGGRAPH%20Advances%202024%20-%20Hemispheres%20Presentation%20Notes.pdf), 2024
- Unity, [LOD and baked GI](https://docs.unity3d.com/2021.3/Documentation/Manual/LODForBakedGI.html); [forum: lower LODs using LOD0's lightmap](https://discussions.unity.com/t/how-to-make-the-lower-lods-use-the-lightmap-of-the-highest-one/1531404); [terrain settings (per-tree probes)](https://docs.unity3d.com/Manual/terrain-OtherSettings.html); [terrain grass](https://docs.unity3d.com/2022.3/Documentation/Manual/terrain-Grass.html)
- Epic, [Volumetric lightmaps](https://dev.epicgames.com/documentation/en-us/unreal-engine/volumetric-lightmaps-in-unreal-engine); [forum: lightmap artifacts on small meshes](https://forums.unrealengine.com/t/lightmap-artifacts-with-small-mesh-sizes/460951)

## Decided (2026-11-26)

- **Baker: SuperSpec's own, in Rust.** No external software handles lighting,
  including as a reference.
- **Lamps and signs are in v1.** See [Local lights and emitters](#local-lights-and-emitters).
- **Painted styling is baked into data.** The style stage's output is what ships;
  see [Style stage](#style-stage).
- **Medium's look may change** for this plan (steps 0 and 3 onward). Signed off by
  the user.
- **Directional encoding** (left to the implementer; chosen here):
  - *Lightmaps*: L1 spherical harmonics with an RGB L0 term (the irradiance) and a
    **monochrome** L1 term (three luminance-weighted direction coefficients). Two
    textures per page: L0 as half-float RGB, L1 as RGBA8 (three coefficients
    normalised by L0, plus one spare channel). Normal maps respond to indirect
    light at about two thirds the memory of full RGB L1. Coloured bounce from a
    single direction (a red sign on a white wall) keeps its colour through L0;
    only its colour *variation with direction* is lost, which a stylised scene does
    not show.
  - *Probes*: full RGB L1 (twelve coefficients), half float. Probes are few, so the
    extra accuracy costs little, and moving or instanced objects in coloured light
    keep the colour's direction.
  - Reconstruction uses the non-negative L1 evaluation (Geomerics' form), so a
    strongly directional texel never rings to negative light on the far side.
  - Very Low reads L0 only. That is exactly today's non-directional lightmap, so
    the tier costs nothing extra.

## Open decisions

None blocking. To settle while building: the shipped HDR texture format per
platform (BC6H, ASTC HDR, RGB9E5 fallback; the
[research addendum](#research-addendum-clean-results-and-small-delivery-2026-11-27)
proposes KTX2 UASTC HDR, which transcodes to both), and default `irradiance`
volume spacing for Kowloon.
