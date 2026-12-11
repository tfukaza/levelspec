# Architecture Markup Language

AML is the XML interchange format for architectural scenes. LevelSpec can
publish an AML draft as XML, and SuperSpec reads the same format from authoring
tools and handwritten files. Use `.aml`; the same document can
use `.xml`. SVG is a drawing/export format. The package root and normal CLI inputs
accept `<architecture version="1">`, not SVGX.

The [XML schema](../schema/aml.xsd) defines structural vocabulary. `superspec_aml::architecture::parse`
provides source-linked vocabulary diagnostics. The compiler resolves references,
construction relationships, physical geometry and collision. Native and browser
Wasm validation both support sampled navigation.

The Standard distribution uses core AML when `theme` is omitted. Use the
[Kowloon Archive distribution](../README.md#kowloon-archive) for the legacy
implicit theme, explicit Kowloon scenes, and the `<city>` and `<dressing>`
extensions described below.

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
- A `<visual-item>` places a registered static ItemSpec whose GLB contains
  its finishes. Its `src` names the catalog definition, for example
  `@standard/power/socket.item.json`. The placement uses the ordinary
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
`superspec_profiles::parse` and `serialize` select the shipped Kowloon profile;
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
Selectors use the host frame, including reflection/nonuniform scale. Partition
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

`<visual-item src="items/workbench.item.json">` places an ItemSpec from the
scene's companion files. Names such as `@standard/wood/bench.item.json`
continue to resolve from the shipped catalog. ItemSpec geometry is rendered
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
checks; native proxies are independently checked. Runtime JSON version 4 and
native export metadata version 3 remain independent of AML version 1.

The [phase 5 cutover record](../../levelspec/docs/reviews/aml-phase5.md) records the native API retirement,
export/lighting checks, independent reviews, and remaining acceptance limits.

Paper wall decals can be authored as `<poster>` children of `<dressing>`, independently of wall finish recipes. See [poster placement and the shared atlas](DRESSING.md#paper-posters-on-walls).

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
  <visual-item id="liner" src="@standard/concrete/wall-panel.item.json"
      position="0 2 0" parameters='{"finish":"Photographic"}'/>
  <foliage id="tree" role="courtyard-tree" position="3 4 0"/>
  <foliage id="grass" src="@standard/grass/painted.grass.json"
      position="3 4 0" width="3" depth="2"/>
</architecture>
```

Select a factory wall run with `src="@standard/industrial/factory-wall-run.item.json"`
on a `visual-item`. Supply `length`, `depth` and `height` in metres through
`parameters`. Local +X follows the run, +Y faces the visible services and
Z=0 is the base. Set `services` to `none`, `auto` or `pipe`. `auto` uses the
given `seed` to select eligible bays. `trimTint` can match nearby wayfinding.
Use a separate physical wall for collision, including the original wall with
`visible="false"` when changing the appearance of a surveyed map.

```xml
<visual-item id="service-wall" src="@standard/industrial/factory-wall-run.item.json"
    position="0 0 0" rotation="0 0 90"
    parameters='{"length":12,"depth":0.5,"height":3.2,"services":"auto","seed":4}'/>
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
preview and production bakes, and reports an error if a receiver exceeds the
atlas allocation budget. Use metric mapping for world-space texture density.
Item `parameters` uses the choices and
units declared by its ItemSpec. Explicit item parameters take precedence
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

### BuildingSpec assets and floor parcels

Select a site generator with `building-spec` on `<architecture>`. Its
`.building.json` file maps AML element types to child assets. A placement's
`src` overrides that mapping. The default site delegates floors to the plaza
kit and buildings to the scene's existing building policy. The industrial site
delegates buildings to the industrial office kit. Ordinary groups and assemblies
pass their site's mapping down to their children.

```xml
<architecture version="1" id="quay" theme="modern-industrial"
              building-spec="@standard/industrial-site.building.json">
  <floor id="loading" program="industrial" circulation="crossing" path-width="5"
         points="0 0; 35 0; 39 5; 39 19; 30 23; 0 23" gates="0 7; 39 16" seed="7"/>
  <floor id="court" src="@standard/plaza.building.json" program="garden"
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
to the zero-based edge that faces the approach. BuildingSpec favors explicitly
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
BuildingSpec clips asphalt and edge paint to each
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
BuildingSpec connects each opening to the perimeter walk's centerline graph.
An angled opening can bend into the walk after a short straight approach.
The red paving and its edge paint follow the same rounded outline. The aisle
reserves ground before furnishings, planting and freight bays are fitted.

To author a kit, copy a shipped asset into the AML project. A version 1
BuildingSpec declares its `format`, `version`, AML `input`, and native
`generator`. The `compose` generator supports `architecture`, `group`, and
`assembly` inputs and selects child generators from `subAssets` by element name.
Child asset references resolve relative to the owning asset. The `plaza`
generator binds its named placement slots to ItemSpec and TreeSpec entries.
Keep replacement props within the slot's footprint. Its finishes accept shared
`builtin:` materials or RGB hex colors. The `industrial-office` generator selects
the industrial façade policy for a building even in a plain Standard scene.
[Shipped BuildingSpec assets](../crates/engine/src/buildingspec/assets/)

The floor slab and raised kerbs supply walking geometry. Parked equipment,
bollards and furniture have local collision proxies sized to their slots.
Paint, drain strips and paving joints are visual surfaces. Sampling a route
through the resulting scene uses the ordinary AML navigation validator.

### Procedural buildings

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

BuildingSpec generates collision from the occupied volumes up to their roofs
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
[mid-rise office fixture](../crates/engine/src/buildingspec/fixtures/mid-rise-offices.aml).

The [office fixture](../crates/engine/src/buildingspec/fixtures/office-frontages.aml)
contains the two reference elevations. The [campus fixture](../crates/engine/src/buildingspec/fixtures/industrial-typologies.aml)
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
material for the native concrete slabs and walls. The round pier ItemSpec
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
To add props independent of a building, use ItemSpec placements in a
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

## City layouts

The root's optional `theme` selects the compiled-in scene adapter. Documents
without one use Standard in the Standard distribution and Kowloon in the
Kowloon Archive. Standard uses authored layouts and registered placements.
Older `sci-fi-industrial`, `industrial-photographic` and
`industrial-painterly` selectors and `@sci-fi-industrial/…` asset keys remain
accepted for existing projects.

A top-level `<city>` places reusable ItemSpec props with the shipped Kowloon
profile. Open the [corner avenue compiler fixture](../crates/engine/src/worldspec/fixtures/corner-avenue.aml)
in the AML editor or run `superspec preview crates/engine/src/worldspec/fixtures/corner-avenue.aml`.

```xml
<architecture version="1" id="promenade">
  <city>
    <avenue id="paving" position="0 0 0.105" length="32" width="8.2"/>
    <tree id="median" position="4.5 -4.1 0.315" count="4" step="7 0 0"/>
  </city>
</architecture>
```

Each placement requires a unique source `id` and a world-space XYZ `position`.
Optional `heading` rotates the local axes counterclockwise about +Z in degrees.
For a row, `count` includes the first placement and `step` is the world-space XYZ
displacement between neighbors. A layout may expand to 1,024 placements per
document, subject to the scene geometry limits.

| Element | Local anchor and controls |
| --- | --- |
| `building` | Lot origin at pavement height. Supply a footprint or let the lot use its default 9.8 × 7 m rectangle. Kowloon derives architectural and appearance choices from the seed. See [building footprints and overrides](#building-footprints). |
| `road` | Near starting corner at road surface. `length` extends along +X and `width` toward −Y. |
| `sidewalk` | Starting corner at paving height on the wall side. The strip runs along +X with its kerb toward −Y. Accepts `length` and `width`. |
| `pillar`, `wall` | Closed concrete member with its lower corner at the placement. Width follows +X, depth +Y, and height +Z before heading rotation. Defaults are 0.5 × 0.5 × 3 m for a pillar and 4 × 0.28 × 2.2 m for a wall. Each member has its own metric concrete finish and shares the washroom weathering recipe. |
| `procedural-wall` | Standalone windowless concrete wall. Uses the same local axes as `wall` and dresses the −Y face with service pipes, wires and paper posters. `seed` selects a repeatable arrangement. Set `dressing="false"` for a plain weathered wall. |
| `pipe-run`, `duct-run` | Sweeps a circular pipe or rectangular duct along local XYZ centerline points, for example `points="0 0 0; 0 0 2; 4 0 2"`. Pipe `radius` defaults to 0.055 m. Duct `width` and `height` default to 0.32 and 0.22 m. Elbows follow the polyline, with sleeves or flanges on straight runs. |
| `avenue` | Starting corner at paving height. A pedestrian strip extends along +X, with its median halfway across its `width` toward −Y. Accepts `length` and `width`. |
| `tree` | Trunk foot. The Kowloon theme supplies TreeSpec bark levels, illustrated foliage and a shadow proxy. Trees and shrubs accept a uniform `scale` from 0.05 to 5, default 1. Scaling preserves the root position. |
| `shrub` | Root position for a low illustrated shrub. Supports the same heading and row controls as trees. |
| `weed` | Root position for a small clump of soft undergrowth and grass blades. The default `variant="mound"` grows against masonry. Use `variant="seam"` for a lower broken line of growth. The long axis follows local +X so `heading` can align it with a joint. Supports the tree placement and uniform scale controls. |
| `grass-field` | Places a painted lawn patch at its local origin. Supply its ItemSpec-compatible GLB companion with a relative `src`, e.g. `src="planting/court.glb"`. The asset carries the metric footprint, rolling ground relief, tuft atlas and grass pigment. Heading and row controls apply to the whole patch. |
| `lamp` | Post foot. Optional `banner="true"` hangs a cloth banner. The arm points toward local −Y. |
| `wall-extraction-grille` | Centre of the rear wall flange. Width 0.696 m, height 0.390 m and projection 0.066 m along local −Y. |
| `passage-sign-lamp` | Backplate centre on the wall. The folded hood projects 0.19 m along local −Y. Allow 0.45 m in width and 0.22 m in height. |
| `passage-drain` | Start of the grate centerline at floor height. `modules` (default 3) extend along local +X, each `module-length` metres long (default 0.8). The mortar bed has `bed-width` (default 0.224 m). The authored floor supplies collision beneath the grate. |
| `passage-stencil` | Center of the wall sign facing local −Y. The default size is 1.5 × 0.5625 m. `left="true"` selects the separately authored left-arrow artwork. The wall supplies collision. |
| `maintenance-station` | Split clamp and inspection marks beside a vertical pipe. The position is the clamp centre. `radius` sizes the rubber seat and `reach` sets the offset to the wall. `mark-x` and `mark-z` locate the marks relative to the clamp. `variant` selects atlas column `0` or `1`. |
| `ceiling-bulkhead` | Centre of the ceiling mounting plate. The oval cast housing measures about 0.33 × 0.24 m. A wire cage protects the warm prismatic lens. Allow 0.16 m below the soffit and 0.37 m from the mount along local +X for the surface conduit. |
| `ceiling-twin-strip` | Centre of the ceiling mounting face. Two cool opal tubes sit beneath folded aluminum reflectors along local X. `length` is 0.4–2.4 m (default 1.2 m). Allow 0.29 m across the housing and 0.12 m below the soffit. With `enclosed="true"`, a continuous ribbed opal cover, gasketed ivory end caps and zinc clips enclose the batten. The enclosed fitting measures 0.272 m across and hangs 0.106 m below the mount. |
| `ceiling-girder` | Start of the upper flange. The beam extends along local +X. `length` is 1.6–20 m (default 4 m). Place intermediate ceiling fixings with `hangerStations="2 0 0; 5 0 0"` and set `soffitGap` to the vertical distance to the soffit in metres. |

These theme props contribute visual geometry. Author AML slabs, walls or collision
proxies independently where the layout requires walking surfaces or obstructions.

For service runs, `supports` accepts one local XYZ offset per centerline segment.
Each offset points perpendicularly from the centerline to its mounting surface.
The generator places clamps and footplates along straight sections. Use
`0 0 0` for an unsupported leg such as a short wall penetration.

### Building footprints

The default Kowloon building uses the shared ItemSpec kit. Supply a `seed` from
0 to 100,000 to reproduce a design, or leave it blank to seed it from the lot ID.
The lot plan selects its height, layout, finish, frontages, projections, balconies
and storefronts. Use `floors` (an exact count from 2–12 or an inclusive range such
as `2-5`), `paint` (hex RGB), or `facade`
(`shophouse`, `verandah`, or `postwar`) to override individual choices.
Use `model="reference-corner"` for the original modeled corner lot, or
`facade-kit="legacy"` to preserve an earlier procedural layout.

`street-sides="1 2"` marks the first two footprint edges as street-facing, with
edge 1 as the primary frontage. Edges are numbered from 1 in footprint order.
Without an override, the theme looks for nearby `road` or `avenue` strips and
falls back to a seeded frontage. `corner="round|chamfer|square"` selects the
corner treatment where two street edges meet. To pin a shop on the primary
frontage use `front-trade="provisions|grocer|greengrocer|hardware|herbalist|roast"`.
`balconies="1:2:on;1:3:2:off"` requests a balcony across edge 1 on the second
storey and suppresses it on edge 1, third storey, second bay. Storeys include the
ground floor. A projecting volume or insufficient clearance can occupy a bay.
Set `start-floor="3"` to start with a third-storey residential facade above
an authored podium or structure. The AML `position` anchors the bottom of the
first emitted floor. A count of four with this start emits storeys 3 through 6.
Ground shops and pavement are omitted on elevated sections.

`graphics-detail` selects authored (0, default), reduced (1), minimal (2), or
Ultra candidate (3). Ultra adds architectural trim, window treatments, façade
fixtures and stronger material weathering. The lot plan and canonical collision
carry across tiers. `variant-budget` overrides the number of stock part shapes
(0–64, with 0 allowing free variation). Defaults by detail are 4, 2, 1 and 64.
On a shared-kit building, `projection="overbuild"` extends every upper storey
over the ground floor on a straight principal frontage at least 6 m wide.
The building seed selects a depth of 1.20 m or 1.55 m.
`projection="cantilever"` projects the first upper storey over the front.
`projection="staggered"` uses the building seed to
project individual upper window bays. Both apply to the first street frontage
when it is at least 6 m wide. Set `projection="none"` to leave the body flush.
Select the verandah with no projection for a
continuous balcony around a rounded street corner.

`<city><building>` places the shipped `kowloon-building` ItemSpec. Supply
`footprint` in counterclockwise local XY metres in place of `width` and `depth`.
Trace a C or H as a single
concave outer loop. An O-shaped building has one or more `<hole>` loops for
open courtyards. The ItemSpec kit generates facades and parapets on the inner
edges and leaves the courtyards open through the roof.

| Shape | Example `footprint` in local metres |
| --- | --- |
| C | `0 0; 8 0; 8 2; 2 2; 2 6; 8 6; 8 8; 0 8` |
| H | `0 0; 2 0; 2 3; 6 3; 6 0; 8 0; 8 8; 6 8; 6 5; 2 5; 2 8; 0 8` |

```xml
<architecture version="1" id="courtyard-building">
  <city>
    <building id="tenement" position="0 0 0" floors="3" seed="6"
              footprint="0 0; 16 0; 16 14; 0 14" ground-shops="false">
      <hole points="4 4; 4 10; 12 10; 12 4"/>
    </building>
  </city>
</architecture>
```

Use `ground-shops="false"` for a residential ground floor and `pavement="false"`
for a building on an existing deck. Boundaries must be simple, with at most 64
corners across the outer loop and all holes. Holes can use either winding and
must clear each other and the outer loop. Allow room for the inset roof and use
courtyard edges at least 0.3 m long. Facade spans can be up to 30 m long. The
authored reference corner uses its own footprint. Use native solids for gameplay
collision.

For standalone ItemSpec projects, use the same `footprint` coordinates and pass
the inner loops as the `courtyards` parameter. Older scenes with building rules
under `<dressing>` can migrate their lots to city placements using this syntax.
