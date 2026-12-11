# Architecture Markup Language

### Placing game objects

Use `<object>` to place a StudioSpec prefab. Its `src` is a project-relative
file or a catalog key. Position is in meters. Rotation uses degrees. Object
placements also accept a named frame and nonuniform scale.

```xml
<architecture version="1" id="courtyard">
  <object id="west" src="@standard/gates/garden.prefab.json"/>
  <object id="east" src="@standard/gates/garden.prefab.json" position="4 1 0"
          rotation="0 0 90" overrides='{"leaf/hinge":{"travelSeconds":0.25}}'/>
</architecture>
```

An override key is a path from the prefab root through child IDs to a component ID.
Each field in the value replaces one field of that component's configuration.
The two gates share their source and have independent transforms and behavior
state. The compiler expands geometry and static collision for each placement,
and publishes the resolved object data needed in Play.

A generated placement can carry the serialized definition in `prefab` in place
of `src`. Level Builder also saves its generator request in `build` for further
edits. Compilation uses the saved definition. Relative model paths in an inline
definition resolve from the AML project. To supply a hand-authored physical
proxy, set the prefab's geometry collision component to `{"enabled":false}` in
the placement overrides.

AML is the XML interchange format for architectural scenes. LevelSpec can
publish an AML draft as XML, and SuperSpec reads the same format from authoring
tools and handwritten files. Use `.aml`; the same document can
use `.xml`. SVG is a drawing/export format. The package root and normal CLI inputs
accept `<architecture version="1">`, not SVGX.

The [XML schema](../schema/aml.xsd) defines structural vocabulary. `superspec_aml::architecture::parse`
provides source-linked vocabulary diagnostics. The compiler resolves references,
construction relationships, physical geometry and collision. Native and browser
Wasm validation both support sampled navigation.

SuperSpec uses core AML when `theme` is omitted. Select a shipped theme to
apply its finish, planting and building defaults.

## Start a project

```sh
superspec init projects/my-level
superspec validate projects/my-level/level.aml --json
superspec preview projects/my-level/level.aml
superspec build projects/my-level/level.aml --out generated/my-level --json
```

The CLI's [room starter](../crates/cli/assets/room-starter.aml) contains a slab, perimeter wall, native
circular opening, and spawn. Dimensions are meters and coordinates are
right-handed Z-up. Exporters own axis conversion. Authored linear dimensions are
normalized to millimeters before resolution; transforms and intersections are
not snapped again. Curve approximation, physical clearance, and cleanup are
separate concerns.

```xml
<architecture version="1" id="room" validation="premap">
  <profile id="footprint" points="0 0; 6 0; 6 4; 0 4"/>
  <path id="front" points="0 0 0; 6 0 0"/>
  <assembly id="shell">
    <wall id="wall" path="front" thickness="0.2" height="3"/>
    <slab id="floor" profile="footprint" thickness="0.2"/>
  </assembly>
  <opening id="window" host="wall" shape="circle" center="3 1.5" radius="0.6"/>
</architecture>
```

## Source objects and composition

- Paths use semicolon-separated XYZ `points`, analytic segment children, or
  ordered shared `paths`. Prefix a path reference with `-` to reverse it.
  `line`, `quadratic`, `cubic`, `bezier`, and elliptical `arc` segments are supported.
  Arc angles are degrees. A path's optional `elevation="start end"` varies height
  by plan distance independently of its curve controls.
- Profiles use XY points by default or `dimensions="3"` for constrained height
  surfaces. They support shared `paths`, `<hole>`, XYZ `interior` points, and
  XYZ `<breakline points="…"/>` constraints. Broken loops and crossing constraints
  are errors, rather than automatically repaired connections.
- `<water id="pond" profile="pond-plan" elevation="0.2" material="calm-water"/>`
  uses a horizontal profile, including concave boundaries and holes. Author the
  bed separately. The surface supplies the footprint and elevation to water
  navigation and contributes no solid collision. Declare a material with
  `recipe="@standard/water/calm.material.ts"` and `recipe-mapping="metric"`.
  Pass finish overrides in `recipe-parameters`, such as
  `'{"rippleSpeed":0.04,"flowSpeed":0.08,"flowDirection":90}'`. The heading
  turns from +X toward +Y in degrees. In Super Render, `clarity` is the fraction
  of underwater object color transmitted per metre along the camera ray. At
  0.72 clarity, about 52% remains after two metres. `deepTint` sets the color
  approached with depth (linear RGB in recipe parameters, sRGB in the color
  picker). A local reflection probe supplies the reflected scene where it covers
  the surface. Elsewhere the water reflects the scene sky. For a visual insert in a fountain
  assembly, use `@standard/water/surface.geometry.json` with its `outline` and
  optional `holes` in local metres. For a close-up in a standard glTF viewer,
  set `recipe-texel-density="64"` and `recipe-preview-resolution="768"` on
  the water material. At the default ripple scale of 0.32 m, the 10.24 m
  repeat then bakes to 656 pixels across and preserves narrow painted strokes.
- `<coordinate-frame>` uses a named parent `frame`, XYZ `position`, extrinsic XYZ
  `rotation` in degrees, and dimensionless `scale`. `<datum>` uses an elevation
  and optional parent datum. Slabs can use `datum` plus `offset` instead of an
  absolute `elevation`.
- Definitions contain native elements; instances reference definitions with
  `ref` and a placement. Expanded members retain stable instance-qualified IDs
  and source ancestry. Cycles and expansion-budget violations fail explicitly.
- Groups organize objects. Assemblies compose physical members. Static and
  dynamic collision states remain separate. Explicit booleans require closed
  native operands; visualization meshes and open patches cannot be operands.
- A `<visual-item>` places a registered static mesh resource whose GLB contains
  its finishes. Its `src` names the catalog definition, for example
  `@standard/power/socket.geometry.json`. The placement uses the ordinary
  AML frame and transform. Give it a separate native proxy when it needs
  collision.
- Walls reference paths and support center/left/right alignment, longitudinal
  `base`/`top` profiles, and explicit floor/soffit anchors. Longitudinal profiles
  use `(distance, height, 0)` points and can include vertical steps.
- Openings name a complete host. `center` is longitudinal distance and height
  for a wall, or local X/Z for a collection. Shapes include rectangles, circles,
  ellipses, semicircular arches, and shared profiles. Through-cuts, recesses, and
  notches remain distinct from separate panels, glazing, infill, and frames.
- Slab elevation offsets its profile. Thickness extends below its top. `flat`
  projects a footprint to an absolute elevation, useful for a ceiling over a
  nonplanar floor. Roof/canopy walking coverage is opt-in through `playable`.
- Native boxes/wedges use corner anchoring by default; `anchor="bottom-center"`
  preserves bottom-centered construction. Cylinders and cones use a bottom
  center; spheres use their center. Dimensions, extrusions, and sweeps remain
  editable native objects.
- Stairs/ramps accept `path` plus `width`, or `left` and `right` rails. Stairs
  accept exact `count` or `maximum-riser`. Filled, sloped, and stepped bodies
  retain actual horizontal treads. Native retaining walls describe explicit
  contacts between source paths.

`superspec_aml::architecture::parse` and `serialize` handle the generic vocabulary.
`superspec_profiles::parse` and `serialize` select the shipped source profile;
`superspec_engine::compile` compiles that product profile. Compiled output retains the native
document as `architecture`, per-object `provenance`, and separate physical/render
hashes. Shared review/export backends currently also consume a derived runtime
semantic view; that view is not the authoring source or a geometry compiler.

## Architecture and CAD

The [architecture/CAD study](../tests/fixtures/aml/architecture-cad.aml) demonstrates native
profiled walls, a corner notch, circular aperture, constant-width frame, recessed
panel, hollow bent sweep, profile material partition, and solid subtraction.

`<face-material id="border" host="floor" face="top" profile="border-profile"
material="accent"/>` assigns existing exposed faces. Omit `profile` to assign the
whole selected face family. Selectors are `all`, `top`, `bottom`, `front` (-Y),
`back` (+Y), `left` (-X), `right` (+X), `side`, and opening-generated `reveal`.
On a wall, `front` follows the broad face to the right of its directed path
and `back` follows the broad face to the left, including around curves. End caps
and opening reveals retain their separate assignments. Selectors use the host
frame, including reflection/nonuniform scale. Partition
profiles may have holes and use `projection="xy|xz|yz"` (default XY). They split
render triangles without adding shells or changing collision, navigation, or the
physical hash. Overlapping assignments of different materials are errors.

Physical assemblies and booleans preserve exposed source materials. Conflicting
coincident exposed faces are errors; buried contacts and equal materials compose
normally. `material-owner="member-id"` chooses a descendant's material on its
shared exposed regions. Unique exposed faces retain their own materials. A chosen
collection must itself resolve to one material in each shared region. Nested
boundaries use the nearest applicable explicit ownership decision. An explicit
inner `coincident-material="error"` stops an outer retained-face policy.

Alternatively, `coincident-material="retained-face"` explicitly retains each
composed face's existing source contributor and material. Mechanical migration
uses this policy to preserve historical wall ownership. It follows deterministic
face retention for the ordered inputs and installed kernel; changing source order
or upgrading the kernel can change the choice, as with historical compilation.
Choose this policy or `material-owner` on one boundary. It does not suppress
conflicts between authored face-material partitions. Default native behavior is
`coincident-material="error"`.

Wall base/top profiles cover the entire drawn path, including ordered vertical
steps. A base profile and base-floor anchor are alternative base descriptions;
a top profile and soffit anchor are alternative top descriptions. `contact-floor`
asserts actual contact along the complete authored base, including custom profiles
and footprint holes. `fit-floor` only fits the foot locally where the named floor
meets it, preserving optional partial fitting during migration. It does not assert
support. Anchors use actual transformed soffit surfaces, including slab thickness.

Openings are positioned in their host's local coordinates, even when declared
elsewhere. Wall X is distance along the drawn path and Z is height above that path.
A named collection uses local X/Z. Placements and named frames apply in that host
frame. Through-cuts must intersect the host; notches must additionally meet its
projected boundary. Recess depth starts at the negative-Y face plus `offset` inward
and must leave a back web. Opening details use the same host frame with independent
placement and collision. Frame borders are physical profile offsets, including
ellipses and custom profiles, rather than scaled copies of the opening.
Hosted glazing and frames can be attached to visual-only walls. They use the
opening's frame and their own depth and visibility settings.

`<visual-item src="items/workbench.geometry.json">` places mesh geometry from the
scene's companion files. Names such as `@standard/wood/bench.geometry.json`
continue to resolve from the shipped catalog. That geometry is rendered
independently from any physical cover declared in the AML.

A `window` fits a modeled casement into a named rectangular through-opening.
The opening cuts the wall and supplies the dimensions and orientation of the
frame. The opening must fit on one planar face of a wall or box. Supported
widths are 0.4–4 m and heights are 0.4–3 m. The boolean `open` selects the
authored pose and defaults to `false`.
A fully open sash swings 90 degrees about its jamb, carrying the glass and
handle with it. Keep enough space on the swing side of the wall.

```xml
<path id="east-axis" points="6 4 0; 6 0 0"/>
<wall id="east-wall" path="east-axis" thickness="0.24" height="3"/>
<opening id="east-bay" host="east-wall" shape="rectangle"
         center="2 1.6" width="1.1" height="1.3"/>
<window id="east-casement" opening="east-bay" open="true"/>
```

Extrusions retain profile holes. Sweeps use local XY cross-sections with holes and
optional triangulation vertices, transported along an open path before the full
instance transform. Their initial X axis is perpendicular to local Z and the path,
falling back to local X for a vertical path. Corners use miter sections. Reversals,
folded sections, closed paths, and self-intersecting sweeps fail explicitly. Geometry
products and intersection work are bounded before or during allocation.

Authored dimensions are normalized once. Kernel input welding permits only exactly
coincident vertices; a nonzero mesh repair requires authored intent and fails.
Material clipping adds coplanar subdivisions without moving the physical surface.
Atlas input identities merge only source double roundoff (16 × machine epsilon ×
coordinate scale), preserving real vertices even when float32 rounds them together.
After packing, native T-junction UV seams can receive tiny shared-vertex adjustments
bounded by recorded guard movement and float32 precision. Aggregate displacement
stays within 0.125 texel and is recorded in runtime statistics. Source/render corner
attributes and collision geometry do not move. Strict overlap, density, bounds,
and GPU float32 audits remain enforced; genuine folds still fail.
The reviewer exposes source profiles, host/assembly/instance ancestry, contributors,
and exposed materials beside the final scene. Runtime JSON includes a separate
collision mesh so render partitions cannot become physical topology.

### Visual assembly levels

An `assembly-lod` names a host and the descendants a distant representation
covers. The host is a group, assembly, or generated building. Use full scene
IDs for the covered sources and render-only replacement parts. The near
children retain independent detail selection and their original physical and
source ownership.

```xml
<assembly id="entrance">
  <visual-item id="near-jamb" src="jamb.geometry.json"/>
  <visual-item id="distant-frame" src="coarse-frame.geometry.json"/>
</assembly>
<assembly-lod id="entrance-detail" host="entrance" covers="near-jamb">
  <lod distance="30" screen-coverage="0.12" parts="distant-frame"/>
</assembly-lod>
```

The original children form LOD0. Declare up to eight replacements. When set,
distances increase in metres and screen coverage decreases as a fraction of the
viewport height. Omit either threshold throughout the chain to inherit that
project policy. Replacement parts must be static visual items or meshes. An
mesh replacement uses its base rendition with the placement's controls.

A layout can derive the distant set from its actual placements. For example,
the following assembly switches one table and its two chairs together.

```xml
<assembly-lod id="meeting-set" host="meeting-room" covers="table chair-left chair-right">
  <lod distance="18" member-level="1"/>
</assembly-lod>
```

`member-level` accepts 0 through 8. Each child contributes that rendition or
its coarsest available level. Single-level meshes contribute their ordinary
geometry. The compiler combines compatible static primitives using their
placed positions, winding, material and vertex streams. Probe-lit members can
share a draw across placements. Surface receivers retain per-owner partitions.
The near placements, collision and navigation retain their original identities.
Use either `parts` or `member-level` on each level. A wholly derived set that
contains a moving member, a dedicated lightmap, an existing instance batch, or differing visibility
tiers keeps its ordinary children and records a source-linked warning.
When every primitive would still require its own draw, the compiler keeps the
independent levels. A baked delivery also retains the original children when
the requested rendition would replace a canonical lightmap chart. Existing
distant leaf meshes continue to use their ordinary distant lighting.

### Draw grouping

The compiler groups draws automatically and records the result in the
[draw plan](plans/draw-plan.md). State an exception on any element. Children
inherit it.

| Attribute | Meaning |
| --- | --- |
| `batch="auto"` | Default. Static compatible draws merge and repeated prototypes instance. |
| `batch="merge"` | Merge into static cell geometry even where instancing is available. |
| `batch="instance"` | Keep the shared prototype and submit placements as instances. |
| `batch="separate"` | One submission per draw, for parts a game moves, hides or picks alone. |
| `batch-group="name"` | Members merge only with others carrying the same name, and cull, change detail and sort as one object. A geometry resource can state it for all its placements with `"batchGroup"`. |

`dynamic="true"` already keeps an element's draws separate.

## Explicit migration

```sh
superspec migrate tests/fixtures/migration/dust2.level.svgx \
  --out generated/dust2-migration --json
```

Migration creates a new `level.aml`, `migration.json`, and content-addressed
companions. It never overwrites the source or an existing destination. Required
companions are snapshotted before publication; failures remove only a newly
created output directory.

This is mechanical source translation. Sliced circular approximations remain
rectangular slices. Existing wall-network composition boundaries, constrained
surfaces, flight parameters, anchors, route limits, and metadata are retained.
Imported meshes become visualization-only objects; old physical behavior becomes
a separate native faceted or bounds proxy. Rotated primitives keep their authored
anchor, avoiding a second quantization of a derived translation.

The native `superspec migrate` command coordinates the explicit
`superspec_aml::migration` decoder and companion publication. Ordinary compilation
never fetches an asset URL; I/O belongs to the host.

## Native circulation

[Circulation constructions](../tests/fixtures/aml/circulation.aml) demonstrate native stairs,
ramps, independent undersides, tapered flights, attachments, and reusable modules.
Flights select a center `path` plus `width` or `width-profile`, or explicit `left`
and `right` rails. Width profiles use local plan distance and width. Paired rails
share normalized plan stations; their mean plan length defines longitudinal
profile distance. Ascending and descending flights retain horizontal stair treads.

Stairs select an exact `count` or an explicit `maximum-riser`, never both. The implicit
maximum is 0.18m when neither is specified; world vertical scale is included.
Placement may translate, yaw, reflect, and scale, but cannot tilt stair treads.
Ramps retain intermediate authored elevations and do not accept stair counts.
Native flights use explicit canopy/roof objects for overhead construction.

Stair `underside` is `filled`, `sloped`, `stepped`, `custom`, or `separate`.
`thickness` controls the soffit offset or individual tread slab thickness.
A stepped solid requires enough thickness to connect successive risers; separate
treads have no implicit wedge. Custom `underside-profile` paths use ordered local
plan distance/elevation samples, including vertical steps, cover the flight, and
remain below every walking top. The reviewer exposes longitudinal walking tops
and custom underside source profiles separately from final geometry.

#### Tokyo catalog stairs

Add `src="@standard/tokyo-office/stair.geometry.json"` to a native stair to use
the Standard Tokyo construction and finishes with its canonical walking
geometry. The stair still accepts a center path or paired guides.

```xml
<path id="entry-axis" points="0 0 0; 0 1.02 0.46"/>
<stairs id="entry" src="@standard/tokyo-office/stair.geometry.json"
        path="entry-axis" width="3.42" count="3" thickness="0.20"
        tread-profile="0.32 0.154 3.42; 0.64 0.307 3.18; 1.02 0.46 2.94"
        parameters='{"treadFinish":"tile","nosing":"metal","jointPitch":0.295}'/>
<stairs id="service-spiral" src="@standard/tokyo-office/stair.geometry.json"
        position="13 3.4 0" layout="spiral" inner-radius="0.56" outer-radius="2.20"
        sweep-angle="270" rise="2.88" count="18" underside="sloped" thickness="0.19"
        parameters='{"support":"center-post","rails":"both","bodyFinish":"steel","treadFinish":"steel"}'/>
```

- `end-width` tapers a center-path flight from its starting `width`.
  Use `tread-profile` for measured treads. Each row gives the tread's ending
  plan station, finished elevation relative to the approach, and width in
  metres. Set the width to zero to retain the guide width. Explicit per-tread
  widths fit straight flights. The profile spans the full flight and owns its
  riser count.
- A spiral starts at `start-angle` (zero means local +X). Positive
  `sweep-angle` turns counterclockwise when viewed from above. `position`
  locates the spiral axis at the approach elevation. Use `rise` for the
  signed change in elevation. A sloped underside connects the treads and
  closes the risers with a continuous helical waist. Use a separate underside
  for an open-riser design. Overlapping turns require a suspended or separate
  underside and sufficient clearance.
- `parameters` selects tread finish, metal nosing, side rails, optional
  spiral center post, and the finish colors. The finished walking elevations
  stay fixed when a finish adds a physical wearing course. Landings, walls
  and retained collision guides are authored independently. Use a native
  stair for explicit CSG operands and other custom solid cuts.
- Use the same entry with `<visual-item>` when a separate, measured proxy
  already supplies collision, as on the Stoa map. In Item Studio the stock
  straight flight starts at the approach center and advances along +Y. The
  generated attachments are `flight/approach` and `flight/arrival`.

The [Tokyo stair courtyard](../crates/engine/tests/fixtures/tokyo-stair/courtyard.aml)
shows a stepped flare, a switchback with a separate turn landing, and a
closed-riser spiral with a center post and a supported arrival.

An `enclosure` names its `host` and opts into `left`, `right`, `start`, or `end`
on a flight, or explicit footprint `loop`/`edge` indexes on a slab, landing, roof,
or canopy. Side direction follows the authored path. `start`/`end` span distances,
signed `offset`, `start-return`, and `end-return` constrain its construction.
Positive offset/returns point toward the selected side. Entrances stay open unless
explicitly selected. Wall/parapet tops follow the continuous guide plus height;
curbs follow treads; optional `top` is an independent absolute local-elevation
profile. Bottoms follow actual tread support. Railings require explicit `rail`
profile children and optional `posts` with positive `maximum-spacing`; gaps remain
physically open. Returns retain the same rail/post construction.

Attachments join the host's physical assembly, creating a boundary when needed,
and inherit its visibility, collision, and dynamic state unless overridden.
Explicit conflicting assembly ownership fails. Openings cut the complete attachment,
including returns. Their coordinate contract is host-local X/Z, like named
collections; it is not distance unrolled around an enclosure.

Connections require valid endpoint references and final physical support. A supplied
`path` must resolve to a nonzero world-space mouth span. An omitted optional path
produces `CONNECTION_UNVERIFIED` during navigation analysis. Paths describe entrance
spans, not movement centerlines. A completely obstructed mouth produces
`CONNECTION_BLOCKED` even when an endpoint route can detour elsewhere; an unverified
sampled crossing remains a warning.

A marker with `kind="waypoint"` supplies an endpoint for a route assertion or
a starting point for Studio's Walk tool. Native builds preserve it in the scene
metadata and omit it from `game.json`'s gameplay markers.

Land route counts share one physical-resource analysis across compilation, CLI
validation and producer publication. Duplicate, reversed, overlapping and contiguous
mouth declarations share capacity; separated mouths and enabled directional ability
links can supply independent resources. A reachable endpoint path establishes at
least one route. Additional verified resources form a conservative lower bound.
`maximumDisjointRoutes`, when present, is an optimistic bound over grouped declared
resources. Flat-domain cuts use native solid sections only when support stays within
the represented elevation and footprint; raised, lowered or undeclared bypasses
keep connectivity optimistic. Missing ownership or contradictory evidence removes
the upper bound. A proven shortage is `PHYSICAL_ROUTE_REQUIREMENT`; an inconclusive
shortfall is `PHYSICAL_ROUTE_UNVERIFIED`, a nonblocking warning. Neither result proves
continuous gameplay reachability. Water route counting retains its existing contract.

With sealed analysis requested, explicit connection and route failures also apply
with dynamic barriers closed. Generic closed-state floor coverage remains a separate
report unless a route/connection requires it. `NAV_HEADROOM` and `NAV_WIDTH` report
measured clearance, blocking source objects, and local inspection bounds. Representative
failures survive the detailed sample cap for every region/reason.

Navigation route reports expose
copied Z-up `path` coordinates for inspection. The reviewer moves through existing
navigation with physical capsule support, step limits, and standing clearance on
bounded movement substeps. It does not add support, widen openings, or change the
player body. Final physical-solid IDs remain independent of face contributors so
boolean and opening surfaces preserve interior collision. Recompilation or physical
mesh replacement invalidates the movement cache. These checks are traversal evidence,
not continuous gameplay physics proof. Recast's existing zero-step slope voxel
limitation remains; physical slope tests isolate that limitation with supplied exact
navigation geometry.

## Delivery status and acceptance

Foundation, architecture/CAD, and native circulation are implemented. The native
[Dust II source](../../levelspec/demos/archive/dust2/scene.aml) uses editable footprints, elevation datums,
and consolidated walls. All sixteen original route assertions retain their
endpoints, player dimensions, minimum route count, and local distance limits;
actual paths replay through the physical inspection walker. Its
[spatial contract](../../levelspec/reference/dust2/README.md) remains the authority for estimated
dimensions and reference evidence. Mechanical migration is tested separately.

The archived [Daiban courtyard](../../levelspec/demos/archive/daiban/scene.aml) contains native apertures,
profiled screens, distinct stair soffits, galleries, planters, rails, recessed
panels, a column, and overhead construction. Four explicitly local routes replay
with unchanged standing dimensions. Its [source packet](../../levelspec/reference/daiban/README.md)
records estimated geometry and reviewed plans/sections. Photographic fidelity
remains on hold: primary camera registration and high/overhead comparisons are
incomplete. Compiler and traversal success do not release that separate judgment.
Historical SVGX studies and frozen reconstruction evidence remain unchanged.

The [phase 3 review record](../../levelspec/docs/reviews/aml-phase3.md) records scope, checks, review
findings, and limits. [Phase 4 terrain and level metadata](TERRAIN.md) adds
heightmaps, constrained patches, grading, targeted exposure checks, bounded playable
zones, clearance assertions, tiles, and caching. Phase 5 cuts maintained CLI, reviewer, generators, tracing, reconstruction, and
exports over to AML. SVGX authoring APIs and JSON/Python design-plan frontends are
retired; the private read-only SVGX decoder is used only by explicit migration.
Historical studies remain in place and require their recorded revision for exact
compiler replay. [Producer interfaces](PRODUCERS.md) describe the supported native
entry points.
Imported visualization geometry stays excluded from architectural and physical
checks; native proxies are independently checked. The runtime JSON envelope and native export metadata use version 1.

The [phase 5 cutover record](../../levelspec/docs/reviews/aml-phase5.md) records the native API retirement,
export/lighting checks, independent reviews, and remaining acceptance limits.

Paper wall decals can be placed with a geometry decal on a compatible wall part. [Geometry authoring](AUTHORING.md#prefab-and-mesh-workflow)

## Themes, finishes and lighting

Use `theme="standard"` for explicit Standard placements, or select
`theme="standard-photographic"` or `theme="standard-painterly"` to bind
shared assets to scene roles. Both presets accept the same
objects and parameters. Each supplies bindings for concrete, tile, metal and
wood, item finish choices, and the courtyard foliage and lighting.

```xml
<architecture version="1" id="room" theme="standard-painterly"
    lighting-profile="@standard/photographic-day.lighting.ts"
    lighting-effects="@standard/effects/contact-ao.lighting.ts"
    lighting-fixtures="fixture">
  <material id="wall" role="wall-concrete"/>
  <material id="bench" recipe="@standard/wood/photographic.material.ts"
      recipe-parameters='{"roughness":0.5}'/>
  <coordinate-frame id="fixture" position="2 2 3"/>
  <box id="panel" material="wall" width="4" depth="0.2" height="3"/>
  <visual-item id="liner" src="@standard/concrete/wall-panel.geometry.json"
      position="0 2 0" parameters='{"finish":"Photographic"}'/>
  <foliage id="tree" role="courtyard-tree" position="3 4 0"/>
  <foliage id="grass" src="@standard/grass/painted.grass.json"
      position="3 4 0" width="3" depth="2"/>
</architecture>
```

Select a factory wall run with `src="@standard/industrial/factory-wall-run.geometry.json"`
on a `visual-item`. Supply `length`, `depth` and `height` in metres through
`parameters`. Local +X follows the run, +Y faces the visible services and
Z=0 is the base. Set `services` to `none`, `auto` or `pipe`. `auto` uses the
given `seed` to select eligible bays. `trimTint` can match nearby wayfinding.
Use a separate physical wall for collision, including the original wall with
`visible="false"` when changing the appearance of a surveyed map.

```xml
<visual-item id="service-wall" src="@standard/industrial/factory-wall-run.geometry.json"
    position="0 0 0" rotation="0 0 90"
    parameters='{"length":12,"depth":0.5,"height":3.2,"services":"auto","seed":4}'/>
```

The industrial pipe fence follows ordered local XYZ nodes in metres. It rounds
the corners, caps the rails, and spaces upright posts along the resulting route.
Set `tint` to a hex color and adjust `height`, `postSpacing`, and `bendRadius` to
fit the installation. In Level Builder choose **Prop → Industrial pipe fence**,
click the nodes, and choose **Finish route**. Change elevation between nodes to
follow a slope. Use **Asset settings** to edit a saved route and its color.

```xml
<visual-item id="balcony-fence" src="@standard/industrial/pipe-fence.geometry.json"
    position="0 0 3.5"
    parameters='{"nodes":[[0,0,0],[3,0,0],[3,1.5,0]],"tint":"#4d6680"}'/>
```

A material role uses the theme's bound MaterialSpec request. An explicit
`recipe` selects a catalog definition and `recipe-parameters` supplies an
optional JSON object of overrides. `recipe-mapping` selects the coordinate
system that the recipe reads through `surface`. Use `metric` for a projection
at actual world size or `uv` for a source chart authored directly in meters.
For directional finishes on native boxes, `anchored` starts at the placement
origin and follows the longest installed dimension along U and the next longest
along V. Pattern dimensions stay in metres when the box turns or scales.
Metric baking uses square texels at one density across each receiver. The
exported UVs locate each chart in the atlas, so a checker applied directly to
those UVs can jump at chart boundaries.
Set `recipe-preview-resolution` to an integer from 16 to 1024 to change the
preview atlas packing size for receivers of that material. The default is 256.
Use `recipe-texel-density` to request a fixed rate in texels per meter for a
material binding. It takes precedence over preview sizing, applies to both
preview and production bakes. Production and Ultra split eligible oversized
metric receivers into pages at that density. Preview retains its atlas budget.
Use metric mapping for world-space texture density.
Item `parameters` uses the choices and
units declared by its geometry resource. Explicit item parameters take precedence
over theme defaults. A foliage `role` uses the theme's bound TreeSpec, and
`src` selects a catalog key or a file relative to the AML directory,
such as `plants/park-birch.tree.json`. TreeSpec image companions with
`./` or `../` references resolve beside the definition. Include the
definition and its local companions when opening the project in the browser.
A grass patch needs its rectangle's width and depth. Growth, leaf and tuft
shape, pigment, materials, and LODs belong to the referenced TreeSpec.
To adjust wind, select a wind-enabled plant in World Studio and open **Foliage wind**.
Apply saves the changes on that placement in the AML source. Clearing a field
restores the asset's value. `wind-strength` multiplies sway and flutter, from
0 for calm up to 4, with a default of 1. `wind-angle` and `wind-flutter` are
in degrees. `wind-azimuth` is measured from +X toward +Y. `wind-scale` is
gust size in meters, `wind-speed` is gust travel in meters per second, and
`wind-bias` controls how closely gusts follow the specified direction (0–1).

```xml
<foliage id="maple" src="@standard/trees/painterly/umbrella-maple.tree.json"
         position="3 4 0" wind-strength="0.65" wind-speed="1.4"/>
```

A TreeSpec's optional `collision` box follows the foliage placement, including
its translation, rotation and scale. Set `collidable="false"` to use the same
tree as decoration. To place a hidden blocker, set both `visible="false"` and
`collidable="true"`. Grass and trees without a collision box contribute no
collision. Keep nested frames free of shear when combining nonuniform scale
with rotations.

### Construction profiles and floor parcels

Select a site generator with `construction-profile` on `<architecture>`. Its
prefab contains a build-only `construction.generate` component. The component's
`settings.subAssets` maps AML element types to construction prefabs. A placement's
`src` overrides that mapping. The default site delegates floors to the plaza
kit and buildings to the scene's existing building policy. The industrial site
delegates buildings to the industrial office kit. Ordinary groups and assemblies
pass their site's mapping down to their children.

```xml
<architecture version="1" id="quay" theme="modern-industrial"
              construction-profile="@standard/industrial-site.prefab.json">
  <floor id="loading" program="industrial" circulation="crossing" path-width="5"
         points="0 0; 35 0; 39 5; 39 19; 30 23; 0 23" gates="0 7; 39 16" seed="7"/>
  <floor id="court" src="@standard/plaza.prefab.json" program="garden"
         position="0 26 1.2" points="0 0; 22 0; 22 10; 14 10; 14 18; 0 18"/>
  <building id="office" position="42 0 0" width="12" depth="8" floors="2"/>
</architecture>
```

Each floor receives its own local XY polygon in metres. Use `points` or reference
a named horizontal, single-ring `profile`, including one made from shared paths.
Use adjacent floor nodes for different uses, elevations, or courtyards surrounding
an opening. The `material` attribute overrides the base slab finish. Its top is
at the profile height plus `elevation`, and `thickness` extends below it.
Ordinary AML placement transforms the slab, paint, furniture, and plants together.

Use `use="indoor"` for a plain interior slab, `use="pedestrian"` for paved
pedestrian streets and approaches, `use="road"` for a vehicle lane and its
sidewalks, and `use="plaza"` for the furnished plaza kit. An omitted `use`
retains the original plaza behavior. Set the adjoining building's `front-edge`
to the zero-based edge that faces the approach. The site planner favors explicitly
typed pedestrian surfaces when fitting an entrance.

A road uses crossing circulation. Set `sidewalk-left` and `sidewalk-right` in
metres when looking from its first gate toward its second. They default to 1.8 m
and can be zero. `curb-height` is the rise from the road datum to the sidewalk
and defaults to 0.10 m. Set it to zero for flush paving at a surveyed landing.
`crossings` lists parcel-local XY points on straight road segments with sidewalks
on both sides. These locations receive a crosswalk, lowered curb approaches and
tactile studs. `bollards="true"` adds posts on sufficiently wide sidewalks,
outside crossings and `keep-clear` areas. Give joined road parcels enough shared
centerline extension for the sidewalks as well as the asphalt.
Use the building's existing `front-edge` to select the door-facing edge.
The office generator also uses nearby pedestrian floor and sidewalk geometry
to select and place an entrance when the frontage is not pinned.

Choose `industrial` (default) or `garden`. Open circulation is the default.
A crossing takes two boundary `gates` and accepts a gate-to-gate XY
`centerline`. The generator eases sharp waypoints into tangent arcs where the
full road width fits. Fitted arcs use a 2 mm outer-curb chord tolerance and
at most 2 degrees per step. It preserves gate approaches and retains the
original alignment through tight corners and finely surveyed bends. The optional
`path-width` is 2–12 metres. Density accepts
`sparse`, `standard`, or `dense`. An open floor also accepts `none` for bare
paving. A whole-number `seed` controls placement variation.

For a crossing shared with a neighboring floor, fit the full road first. Give
both floors the same road samples and width in their own local coordinates,
including the gate at their common edge and short continuations beyond it.
Extend far enough past the edge for both offset curbs to cross it.
The plaza generator clips asphalt and edge paint to each
floor. The two approaches at a shared gate keep the supplied curve, while
coarse interior corners can be rounded. Exit hold paint marks the end of the
road, so it is omitted at a shared exit.

The [parcel map exporter](../tools/plaza-generator/README.md#export-a-connected-parcel-map)
writes these overlapping centerlines and gates from one world-space alignment.

Set `paving="quay-stripe"` to lay staggered stone in pedestrian frontages.
Its 12 × 4 m repeat uses one shared catalog image. Neighboring pieces can set
`paving-origin="x y"` in local metres and `paving-angle` in degrees to align
their courses to a common survey datum. On bare floors the striped frontage
continues through `keep-clear` areas so entrances retain the same paving.

The industrial floor uses a dark asphalt through lane, pale concrete working
fields, and surveyed joints on its loading apron. Full-size truck stands carry
`P` numbers and hatched head stops. When the truck row cannot fit, a crossing can
paint smaller `S`-numbered container or pallet stands on connected hardstand.
Each staging stand needs an opening and a clear forklift-width route to the road
even when its bay is occupied. To reserve existing stair mouths, columns or a
route between neighboring parcels, supply `keep-clear="0 4; 2 8; 12 0; 15 2"`.
Each pair gives the minimum and maximum corners of a rectangle in parcel-local
XY metres. The planner
clips planting, furniture and work areas around these rectangles. The underlying
walking slab and any explicitly routed through lane continue across them.
Flush utility covers sit on the casting joints of the remaining concrete fields.

The shipped plaza kit plants fitted beds with TreeSpec painted lawn, shrubs and
trees. Each lawn takes its ground shape from the inset soil. It follows the
parcel through clipped and curved beds, including cutouts at road openings.
Tree and shrub placement uses the bed depth and available frontage.

Industrial parcels with a road or pedestrian gates can lay a staff aisle
around the perimeter. An optional
`walk-gates` list gives pairs of local XY endpoints on a parcel edge, such as
`walk-gates="20 2; 20 3.44"`. Adjacent floors can supply the same opening in
their respective frames. The parcel map exporter places these openings where
an exterior frontage continues across an unobstructed seam.
The plaza generator connects each opening to the perimeter walk's centerline graph.
An angled opening can bend into the walk after a short straight approach.
The red paving and its edge paint follow the same rounded outline. The aisle
reserves ground before furnishings, planting and freight bays are fitted.

To author a site profile, copy a shipped prefab into the AML project. Its
`construction.generate` component declares the AML `input` and native build
`generator` in `config.settings`. The `compose` generator supports `architecture`, `group`, and
`assembly` inputs and selects child generators from `subAssets` by element name.
Child asset references resolve relative to the owning asset. The `plaza`
generator binds its named placement slots to model resources and TreeSpec entries.
Keep replacement props within the slot's footprint. Its finishes accept shared
`builtin:` materials or RGB hex colors. The `industrial-office` generator selects
the industrial façade policy for a building even in a plain Standard scene.
[Shipped site profile](../crates/engine/src/studiospec/assets/industrial-site.prefab.json)

The floor slab and raised kerbs supply walking geometry. Parked equipment,
bollards and furniture have local collision proxies sized to their slots.
Paint, drain strips and paving joints are visual surfaces. Sampling a route
through the resulting scene uses the ordinary AML navigation validator.

### Procedural buildings

The Framed Window office generator places a Tokyo office from shared
catalog models in an editable Studio scene.

```xml
<object id="framed-office" src="@standard/tokyo-office/framed-window-office.prefab.json" position="24 0 0"/>
```

Widths start at 14.40 m and allow up to six additional 1.39 m bays. Depths
start at 10.40 m and add up to five 1.30 m plan modules. The entrance stays
at its west-side datum. `floors` counts the two to nine office floors above
the lobby, with a 3.36 m storey pitch. If neither `floors` nor `height` is
set, the seed selects four, five or six office floors. An odd seed selects
the shared recessed entrance drain. Rotate the placement to orient its entry.
Dimension classes keep repeated design parts reusable across placements.

Generated kit pieces use the scene's baked probes. They share local geometry
and finishes by design and physical dimensions, while placements retain
their own transforms, source identities and canonical shell collision.

Construction generators emit ordinary `render.lod` components with near and far model IDs and a distance in metres. Framed Window uses a 150 m terminal shell or a 40 m street-course replacement. Dark Ribbon accepts `terminalDistance` (160 m by default, 0 to omit the shell). Graphics offsets select component detail independently at close range.

The `construction.dark-ribbon` generator uses
1.71 m width increments from 13.66 to 22.21 m, and 1.30 m depth increments
from 16.88 to 22.08 m. It supports three to nine office floors above the lobby
at a 3.25 m pitch. With three office floors its height is 14.84 m. Its ground
entry stays at the original datum.

`construction.banded-corner` repeats Banded Corner's recessed
ribbon glazing and rounded enamel spandrels above a fitted masonry plinth.
Supply `width="32" depth="24"` for the reference footprint. Add up to two 4.08 m modules to either
dimension. The street entry moves with the east corner, and the west service
door and east intake retain their respective mounting datums. `floors` counts
the ribbon courses at 3.20 m intervals, with a minimum of three and six by
default. Seeds 1 and 2 modulo 3 select five and seven courses when neither
`floors` nor `height` is supplied. Overall `height` includes the rooftop masts
and starts at 34.35 m for three courses.

```xml
<object id="banded-office" src="@standard/tokyo-office/banded-corner.prefab.json" rotation="0 0 90"/>
```

The default shell has a recessed approach up to the closed storefront. For an
authored podium with a walkable interior, set `shell="upper-storeys"` and end
the podium at local Z = 4.65 m. The transition band and upper collision start
at that datum. A `<building-membership>` record can give the podium and shell the
same building identity. The [Tokyo construction kit](../crates/engine/src/studiospec/assets/tokyo-office/banded-kit/README.md)
owns the individual pieces and their finish slots. The [variant fixture](../crates/engine/src/studiospec/fixtures/banded/variants.aml)
shows the reference and an extended footprint with a Framed Window roof unit.

#### Author Screened Service Midrise

`construction.screened-service` uses a fixed 9.90 × 10.70 m
structural plan to seat the exterior stair, recessed office bays, bronze
screen and roof bridge. Orient the street face
with a Z rotation. `floors` counts the six to nine standard 3.60 m switchbacks
above grade. The fixed roof flight follows the last standard switchback.
Overall `height`, measured to the ridge, starts at 28.87 m and increases by
3.60 m per added course. With both omitted, the seed modulo four selects
the additional courses. The `roofUnit` setting accepts `west-housing` and
`paired-vents`. Level Builder saves the generated prefab and its build settings
on each object placement.

```xml
<object id="screened-service" src="@standard/tokyo-office/screened-service-midrise.prefab.json"/>
```

The stock entrance is a closed glazed display vestibule. The exterior stair
leads from the street apron to the rooftop. Native stair and landing
collision follows the rendered treads and is independent of visual LOD.
For an authored ground floor, set `shell="upper-storeys"` and end its
structure at local Z = 3.60 m. The first generated landing starts there and
has a walking surface at Z = 3.788 m. Author the lower approach or stair
and use `<building-membership>` to share the building identity. The
[Tokyo construction kit](../crates/engine/src/studiospec/assets/tokyo-office/screened-kit/README.md)
and [variant fixture](../crates/engine/src/studiospec/fixtures/screened/variants.aml)
show the component set and fitted Dark Ribbon roof vents.

#### Author Narrow Stepped Midrise

`construction.narrow-stepped` repeats 3.20 m glazed
storeys beneath a stepped rooftop on a 13.40 × 10.60 m structural plan.
The stock building has eight courses and reaches 34.50 m to the highest
coping. Authors can set `floors` to three or more, or set an exact overall
`height` of 8.90 m plus 3.20 m per course. When both are omitted, the seed
selects eight through eleven courses. The principal entrance faces local
negative Y. Rotate the whole building to suit the street.

```xml
<object id="narrow" src="@standard/tokyo-office/narrow-stepped-midrise.prefab.json"/>
```

For eleven floors and the paired vents, bake a prefab with the [construction plugin](../plugins/buildings/README.md) using `{"generator":"construction.narrow-stepped","parameters":{"floors":11,"roofUnit":"paired-vents"}}`. An AML object may also carry its JSON prefab in the `prefab` attribute. The Level Builder uses this form to keep generated buildings and their editable `build` requests together in a single map. Compilation reads the prefab directly.

The stock portal has a walkable approach and closed glazed doors with a
visible reception. For an open or custom lobby, set the generator's `shell` parameter to `"upper-storeys"`
and build the authored ground-storey structure up to local Z = 3.75 m.
Use `<building-membership>` to assign the shell and ground storey the same
building identity. The [variant fixture](../crates/engine/src/studiospec/fixtures/narrow/variants.aml)
includes a Y2K podium with a playable entry and separate finishes on the
outside and inside of its authored walls.

#### Author External Stair Block

`@standard/external-stair-block.prefab.json` fits twin exterior switchbacks
to a 15.70 × 12.67 m envelope. Local negative Y faces the street. Each
ordinary course rises 4.25 m. A separate 4.51 m switchback finishes at the
roof. Set `floors` to three or more ordinary courses, or set the exact
overall `height` to 7.53 m plus 4.25 m per course. With neither value, seeds
select seven through ten courses.

```xml
<object id="external-stairs" src="@standard/external-stair-block.prefab.json"/>
```

For a ten-course remix, build `construction.external-stair` with `{"floors":10,"roofUnit":"paired-vents"}`. Set `shell` to `upper-storeys` for an authored podium ending at local Z = 3.02 m.
In that mode the lowest generated stair landing is at Z = 4.69 m. Author
its lower connection where street access to the exterior stairs is needed.
Use `<building-membership>` to link the podium and shell. The
[variant fixture](../crates/engine/src/studiospec/fixtures/external-stair/variants.aml)
shows stock, taller remixed, and Y2K lobby configurations.

#### Exchange parts between kits

Framed Window and Dark Ribbon expose `entry-planter` and `roof-main-unit`.
Banded Corner exposes `roof-main-unit` and can take either of their roof units.
Screened Service Midrise's west curb accepts its folded housing or the
Dark Ribbon paired roof vents. Narrow Stepped Midrise's smaller roof seat
accepts its louvered equipment housing or the same Dark Ribbon vents.
External Stair Block accepts those vents at its primary chiller seat.
Set the generator’s `roofUnit` or `planter` parameter to a supported fitting. Each building supplies the mounting position, rear planter clearance, or roof curb bearing. The generated prefab references the selected geometry recipe and its fitted collision.

```json
{"generator":"construction.dark-ribbon","parameters":{"width":15.37,"depth":16.88,"floors":5,"planter":"framed"}}
```

#### Author the curved Teal Tower

`construction.teal-tower` generates the stock prefab `@standard/teal-tower.prefab.json` with two curved office wings and their
recessed link, using flat curtain-wall units on the curves. Start at `width="62"`
and `depth="41.50"`. Add width in 3.06 m increments and depth in 1.53 m
increments. The podium grows at the sides and rear while its street-entry seats
stay fixed. `floors` counts the west office courses above the podium and defaults
to 39. The east wing has two fewer courses. If supplied, `height` is the overall
top of the projecting canopy, 176.44 m for 39 courses plus 3.72 m for each course
added or removed. `solid` supplies the exterior and full envelope collision.
Use `upper-storeys` with an authored, walkable podium. Its shoulder band starts
at local Z = 10.34 m and the office glass starts at Z = 10.98 m.

The same curtain wall can follow a native wall face. `host` names the wall in
the current AML scope, including an instance of a definition. `face` defaults
to `front`, the right of the directed path. Set `back` for the opposite face.
Use `offset` for an outward clearance in metres, or `facade-path` for an
independently drawn guide in the host's local coordinates. The host supplies
the transform, wall height and aperture reservations. Facade placements use
translation and rotation about Z at unit scale. Stop a facade run at a
separate straight portal for a rigid door or window. Author any jamb, sill,
head closure and playable barrier required by a separate glass guide.

```xml
<visual-item id="lobby-glass" src="@standard/tokyo-office/teal-kit/curtain-wall.geometry.json"
             host="lobby-wall" face="front" facade-path="outer-curve"
             parameters='{"glazing":"lobby"}'/>
<visual-item id="office-vision" src="@standard/tokyo-office/teal-kit/curtain-wall.geometry.json"
             path="wing-outline" position="0 0 10.98" parameters='{"courses":12,"courseHeight":3.72}'/>
```

Without a host, `path` supplies the open or closed guide in item-local coordinates.
The run faces to its right and defaults to one 3.72 m course. Hosted runs fit the
host height to the nearest number of nominal courses unless controls specify a
count or course height. Guides and host bounds for the kit are horizontal and
unstepped. `glazing` selects reflective `vision` or `crown` panes, or transparent
`lobby` glazing. Vision panes carry the office shade and room-color variation in
their finish so overlapping wings remain stable from a distance.
Lobby runs use smaller glass modules on tight curves to keep the playable glass
close to the wall. `seed` varies the repeatable office backings.

The [variant lineup](../crates/engine/src/studiospec/fixtures/teal/variants.aml),
[hybrid Y2K lobby](../crates/engine/src/studiospec/fixtures/teal/hybrid.aml)
and [fully authored tower](../crates/engine/src/studiospec/fixtures/teal/authored.aml)
use the same curtain-wall kit. The authored tower uses definitions and instances
for storeys and independent AML architecture for its slabs, walls and roofs.

#### Combine an exterior shell with authored architecture

Framed Window supports three `shell` modes.

| Mode | Generated contribution |
| --- | --- |
| `solid` (default) | The stock exterior and legacy collision. |
| `ground-access` | The exterior, open front entry, cast approach and physical envelope. Author the walkable ground floor and room partitions separately. |
| `upper-storeys` | The upper cladding, glazing, roof and an upper collision volume. Author the entire ground floor, its exterior and its entrance separately. |

In both authored-ground modes the source position remains the original
building ground datum. Put the shell and manual layout in the same translated
or rotated group. In `ground-access`, the native street host is
`<building-id>/front-wall`. Bind its room face with an AML
`<face-material face="back">`. The retained storefront uses
`<building-id>/storefront-aperture`; its FFL is 0.371 m, and the approach meets
the authored floor at local Y = −4.686 m. The inward face is at Y = −4.16 m.
For an open-air wall, assign exterior finishes to both broad faces. Direct the
wall's path so the intended `front` face is to its right.

In `upper-storeys`, author the street wall up to Z = 4.56 m and the side
and rear walls up to Z = 3.61 m, measured from the same ground datum. The
upper collision begins at Z = 3.61 m. The first ribbon fascia caps the glazing
region below that street seam. Both opt-in modes supply their own shell
collision and accept ordinary AML physical objects for the authored ground.

Use a root-level `<building-membership>` to give separate scene objects one
building identity. List exact scene IDs in `members`. A named group or
assembly includes its descendants. Each member can belong to one building.
Membership is recorded in architecture provenance and used by the Low and
Very Low building delivery policies. It leaves placement and collision under
the normal AML rules.

```xml
<building-membership id="showroom" members="showroom-ground showroom-upper"/>
<group id="showroom-lot" position="23 0 0">
  <object id="showroom-upper" src="framed-upper.prefab.json"/>
  <group id="showroom-ground">
    <slab id="showroom-floor" profile="showroom-plan" thickness="0.16"/>
    <wall id="showroom-front" path="showroom-street-axis" height="4.56" thickness="0.4"/>
  </group>
</group>
```

The [Tokyo composition fixture](../crates/engine/src/construction/fixtures/tokyo-office-composition.aml)
shows both modes, native hosted glazing, a Y2K lobby and both kit swaps.

#### Generate a Tokyo Y2K ground floor

In Level Builder, select a Framed Window object and choose **Add fitted ground floor** in **Edit buildings**. This rebuilds the TypeScript exterior with `parameters.shell = "ground-access"` and `context.amlInterior = true`. The object stores one editable `<interior storey="ground">` child. The native and Wasm scene builders fit the semantic frontage, rooms and fixtures at the object’s transform. See the [two-room example](../crates/engine/src/construction/fixtures/framed-ground.aml). Set its `theme` to `graphic-pop`, `sculpted-white`,
or `blue-glass`. The layout travels with the building
placement. Give each member a building-local ID and reserve `exterior` for the
outdoors. An opted-in building supplies its own ground floor, ceiling,
partitions and fitted interior.

Graphic Pop fits stocked ivory casework into clear wall spans and wraps suitable
corners. A paired media worktop can continue the return along a free wall.
Set `casework-display="klali"` on a Graphic Pop `<interior>` to use the mounted
Klali display props on wide showcase tiers with sufficient clearance.
Sculpted White fits a pale blue banquette with a matching curved wall and
ceiling cove. Where there is enough clearance, two counter arcs form a reception
island with opposing staff entrances. Compact rooms use a single wall counter.
Fitted Graphic Pop casework and the Sculpted White banquette shelf place lava
lamps as display accents where the finished shelf has clearance.
Blue Glass fits one conference table per joined commons zone. The top and
paired chair rows resize to the room, with furniture collision derived from
the same dimensions. The fitter keeps the door approaches open, fits opaque
cobalt wall panels along an available span, and adds a desk at a suitable
window where clearance allows. A fitted presentation screen faces the table
from a clear wall. The entrance plaque and wall-scale DotGothic16 lettering
share the same Japanese room number, 1–9, based on the building seed and the
joined meeting room's order. The lettering scales to a clear wall and leaves
the screen, cobalt cladding, doors, and windows unobstructed.

These themes use fitted ceiling panel joints. Blue Glass uses the honed
mineral floor finish, and the other two themes use continuous polished resin.
The construction compiler fits reflection captures to the joined room outlines and gives
Blue Glass meeting rooms priority among generated captures when slots are
limited. Authored LightingSpec captures take precedence where they overlap.
Capture bounds extend beyond the finished floor and glazing so those
surfaces receive the full local reflection. Where the rig leaves reflections
automatic, a background capture can still cover exterior receivers. The
baker follows the profile's reflection setting and fits generated captures
within the renderer's eight-probe budget.

- `<room>` uses a building-local XY `footprint` of orthogonal edges and a
  `role` of `lobby` or `commons`. `ceiling-height` is 2.52–3.60 m above
  the finished floor and defaults to 2.70 m. The room floor meets the existing
  storefront threshold.
- `<join>` connects the rooms named by `from` and `to` along a shared edge
  into one open-plan area. Room contact without a join is a partition.
- A `<door>` or `<window>` between rooms takes `from`, `to`, an XY `at`
  center on their shared edge, and the rough `width` and `height`. A window
  also takes its `sill` height above the finished floor. Windows are fixed.
  Use `open="true"` to place a door in its open pose. An interior door swings
  toward its `from` room. The storefront pair swings into the lobby.
- Use `exterior` as one side and a named `slot` in place of coordinates and
  dimensions for a façade opening. The façade supplies the host, frame and
  exterior appearance. The adjoining room supplies the inward finish.

Bind the lobby door to `storefront-entry`. Fixed sidelights can be named with
`storefront-west-sidelight` and `storefront-east-sidelight`. Extend the lobby
footprint along the front interior face at local Y −4.16 m to cover the slots
it names. The construction compiler fits the threshold between that room edge and the
original storefront. These slots keep their street position when the envelope
grows. Door poses are static authoring inputs.

`<building>` is part of core AML. It describes a building's footprint, vertical
envelope and placement. Put a building directly under `<architecture>` or inside
groups and ordinary assemblies. A building's `subtheme` overrides the nearest
enclosing group's `subtheme`. Subtheme identifiers and defaults come from the
active theme. Buildings also compile as native masses when the scene has no
procedural façade recipe. Courtyard voids carry through the occupied storeys.

```xml
<architecture version="1" id="industrial-campus" theme="modern-industrial" validation="premap">
  <building id="offices" width="16" depth="10" floors="2" seed="6"/>
  <group id="plant" subtheme="service" position="21 0 0">
    <building id="works" footprint="0 0; 16 0; 16 12; 0 12" height="6">
      <hole points="5 4; 5 8; 11 8; 11 4"/>
    </building>
    <building id="annex" subtheme="office" position="0 16 0" width="8" depth="5"/>
  </group>
</architecture>
```

| Input | Meaning |
| --- | --- |
| `width` and `depth` | Rectangle from local `(0, 0)` toward positive X and Y. Choose these dimensions or `footprint`. |
| `footprint` and optional `hole` children | Simple outer loop and contained, non-touching courtyard loops in local XY metres, with either winding. Holes also work with `width` and `depth`. |
| `floors`, `height` | Number of façade tiers, default 1. `height` is the total height and defaults to 3.6 m per tier. |
| `massing` | Overall shape hint on the building. Values are `auto` (default), `stepped` and `split`. A split that cannot fit tries a setback, then a compact footprint. A setback that cannot fit uses the compact footprint. |
| `front-edge`, `seed` | Optional zero-based edge index in the authored outer loop. Rectangles start with the edge along local +X. Modern Industrial can infer the frontage from the site. The default for a bare footprint is its longest edge, with authored-order ties. `seed` defaults to zero and varies the fitted design. |
| `entrance` | Modern Industrial offices fit an entrance by default. Set `false` for a closed office facade, such as a glass wall on a gameplay boundary. This omits the generated door and lobby recess and keeps the designed glazing beside neighboring walls. |
| `position`, `rotation`, `frame`, `scale` | Ordinary AML placement at the base of the building. Group transforms apply to the whole building. |
| `material` | Explicit AML material for the native body. |

The construction compiler generates collision from the occupied volumes up to their roofs
and from physical features such as lobby thresholds. Generated parts have
stable IDs under the building and link back to its declaration. To change what
blocks movement, add one or more `collision-box` children. Together they
replace the building's generated collision. Use distinct IDs within each
building, positive dimensions, and the local position of each box's minimum
corner. Optional rotation pivots around that corner.

```xml
<building id="gatehouse" width="8" depth="6" height="4">
  <collision-box id="west" position="0 0 0" width="2" depth="6" height="4"/>
  <collision-box id="east" position="6 0 0" width="2" depth="6" height="4"/>
  <collision-box id="head" position="2 0 3" width="4" depth="6" height="1"/>
</building>
```

Use **Show collision** in the AML editor or native Studio to compare the boxes
with the building. Check entrances and stairs after changing their clearance.

### Modern Industrial subthemes

Set `theme="modern-industrial"` for painterly finishes and daylight, or
`theme="modern-industrial-photographic"` for the photographic equivalents.
Choose a subtheme on the building or its enclosing group. The primary elevation
follows `front-edge`. All dimensions below are in metres.
Set `collidable="false"` on a background building or on a facade with a separate
gameplay proxy. This turns off collision for the envelope and generated physical fittings.

Omit `front-edge` to fit an entrance to the surrounding site. For example,
`<path id="walk" points="22 0 0;22 12 0"/>` describes a walk beside the
east edge of a 20 × 12 m lot at the origin. A free path indicates intent.
It does not create paving or navigation. Paths used to construct walls or
stairs do not act as streets.

On horizontal lots the generator looks for clear approaches facing a
same-level path within 10 m. It also checks for nearby level surfaces.
It fits the door width to a clear stretch of frontage, allowing 1.5 m
of approach depth. Longer edges win ties. Pinning `front-edge` keeps that
elevation and still allows the entrance to move along it. If no door fits,
the building can have a closed frontage. Check the generated doorway in
Studio, especially near drops and complex geometry. This survey estimates
local clearance. Gameplay access still depends on collision and navigation.

Visible `<visual-mesh src="partition.glb"/>` geometry and independently
placed StudioSpec item meshes participate in the survey at their resolved
transforms. The planner tests nearby triangles so gaps between panels can
remain open. An imported visual can obstruct a door without acquiring
collision. Supply a separate collision proxy for a walkable surface.
Bare AML `visual-item` references, batch-only dressing and objects added
in the viewer are outside this survey. Check those in the assembled scene.

```xml
<architecture version="1" theme="modern-industrial" id="workplace">
  <building id="design-studio" subtheme="office-glass"
            width="36" depth="14" height="8.4" floors="2"/>
  <building id="headquarters" subtheme="office-metal" position="49 0 0"
            width="31" depth="13" height="8.4" floors="2"/>
</architecture>
```

| Subtheme | Building appearance |
| --- | --- |
| `office-glass` | A continuous glazed frontage wraps the corner. Thin horizontal caps mark floor and roof edges. The clear panes expose the columns, stair and furnishings inside. |
| `office-metal` | Broad silver panels frame an off-centre glazed entrance. Dark jambs and a timber soffit give the entrance depth. The secondary elevation has horizontal window bands. |
| `office-ribbon` | Continuous bands of glazing alternate with pale horizontal wall panels. A tall entrance and dark folded end wall break up long office wings. |
| `office` (default) | The seed and frontage select the envelope. Long, multi-storey buildings can also use the ribbon design. An explicit office subtheme keeps its envelope family when the seed changes. |
| `service` | Pale concrete with exposed steel, weathered shutters and pipe runs. |
| `production-hall` | A tall shop floor with high windows, loading doors and raised glazed roof monitors where the footprint has room. |

Modern Industrial automatically considers setbacks and split wings for offices of
six or more storeys. Explicit hints can fit buildings from four storeys upward.
A long, shallow office can step back from its frontage for
the top two floors. A broader site can fit a two-storey podium with two upper
wings, one a storey shorter. The tallest wing reaches the authored height.
Choose the façade family with `subtheme` and request the silhouette independently.
Broad metal fields share folded cassettes on the façade grid. Their major
vertical joints have a 44 mm reveal and rounded metal returns that catch
directional light. The slim framing around glass uses its own dimensions.

```xml
<building id="west-office" subtheme="office-glass" massing="stepped"
          width="54" depth="20" floors="7" height="27.6"/>
```

Occupied floor outlines determine the slab edges, terrace surfaces and physical
exterior. Setbacks and the open space between wings are clear above the terrace.
The entrance recess is open from the street to the glazed doors.
The lobby and office furnishings supply depth for exterior views. A continuous
interior walking route is outside the exterior model. Both forms are in the
[mid-rise office fixture](../crates/engine/src/construction/fixtures/mid-rise-offices.aml).

The [office fixture](../crates/engine/src/construction/fixtures/office-frontages.aml)
contains the two reference elevations. The [campus fixture](../crates/engine/src/construction/fixtures/industrial-typologies.aml)
includes a four-storey ribbon office, a five-storey research building around a courtyard
and a single-storey production hall.

### Industrial Courtyard kits

The shipped AML profile also admits `<industrial-building>` as a direct child
of `<architecture>` for the existing Industrial Courtyard kit and massing kit.

```xml
<architecture version="1" id="industrial-campus" theme="modern-industrial" validation="premap">
  <industrial-building id="hall" kit="courtyard" position="0 0 0"
                       width="18" depth="20" storeys="2"/>
  <industrial-building id="annex" kit="massing" position="23 0 -0.25"
                       width="8" depth="12" height="7" clerestory="west"/>
</architecture>
```

The placement is the local lower-left plan corner. The optional AML `frame`
and `rotation` orient the whole assembly. The optional `material` names an AML
material for the native concrete slabs and walls. The round pier geometry resource
uses the selected theme's finish.

| Kit | Inputs | Generated parts |
| --- | --- | --- |
| `courtyard` (default) | Width and depth of 9–80 m, 1–3 `storeys` (default 2), and a storey `height` of 2.65–5.25 m (default 3.55 m). Placement Z is the ground-floor surface. | Cast-concrete shell and piers, covered galleries and open lightwell, modular glazing, raised garden and foliage, timber bench and wall-mounted power fittings. The upper gallery levels are architectural dressing in this scaffold. |
| `massing` | Width, depth and total height of 1–80 m. Placement Z is the base. `clerestory` selects `west`, `east`, or `both` (default) in local coordinates. | Solid concrete block with visual clerestories when depth and height are at least 3 m. |

Generated collision and visual parts use stable IDs under the building ID.
`modern-industrial` uses the Standard Painterly palette and daylight profile.
`modern-industrial-photographic` uses the same kits with the Standard
Photographic palette and daylight profile. The kits select separate finishes
for walls, floors, galleries, the power wall, garden kerbs, paving and soil.
An explicit `material` on a building overrides its concrete finishes.
Hand-authored surfaces can reuse a finish with a declaration such as
`<material id="ground" role="floor-concrete"/>` and `material="ground"` on
the receiving slab. A role supplies the MaterialSpec parameters, mapping, and
fallback finish. Explicit surface fields override the fallback values, and
`recipe-parameters` override the recipe inputs. Rebuild lighting on existing
Industrial projects to publish the new defaults in their game bundles.
To add props independent of a building, use prefab placements in a
[Studio world composition](AUTHORING.md#asset-imports).

`lighting-fixtures` lists coordinate-frame IDs. Each frame places the
selected lighting profile's fixture template. A box can place the same light
at the center of its underside with `lighting-fixture="baked"` or
`lighting-fixture="runtime"`. Its transform also turns the fixture's aim.
Boxes use the Standard ceiling spotlight when the profile supplies no
fixture template. An individual fixture adds local light to the scene's
existing rig. Modern Industrial ceiling lights use the baked mode.
`lighting-effects` lists
portable effects that replace the corresponding stages of the profile.
Use a catalog key or a project-relative `.lighting.ts` file for
`lighting-profile`. The profile selects the bake resources and the viewer's
screen-space lighting effects. `superspec bake scene.aml --out generated/scene`
publishes all configured bake resources together.
See [LightingSpec](../crates/lightingspec/README.md) for the stage contracts.

## Historical city sources

Migrate city layouts to core AML using authored building footprints, slabs,
plaza parcels, `<visual-item>` and `<foliage>`. See the [v0.1 cutover guide](CUTOVER.md)
and the [historical Kowloon sources](../archive/kowloon/README.md).
