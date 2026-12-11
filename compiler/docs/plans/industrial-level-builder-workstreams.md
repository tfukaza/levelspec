# Industrial Level Builder Workstreams

The first release has two map targets. Rebuild the full owned Stoa layout in the
editor at the quality of the Modern Industrial reference. Build an original
industrial FPS level that exercises a spiral stair, a bridge over a spawn bay,
graded routes, and a mix of playable interiors and backdrop buildings. Use the
small loading yard to develop individual interactions and the full maps to prove
that those interactions hold up over a complete project.
[Editor and AML plan](industrial-level-builder.md)

## Shared building interface

Keep drawing, orbiting and first-person review in one 3D viewport. The designer selects a ground surface
or storey, draws a footprint or wall run, and paints or places industrial
presets. A yard, roof terrace, and interior floor can use the same slab and
finish tools. Stairs, ramps, and paths use the same endpoint snapping and height
handles. Show the supporting surface and target elevation at the cursor so the
designer can choose between a plaza, a deck above it, and a basement below it.

The inspector changes with the selection. A plaza shows furnishing programs
and clearance zones. A room shows wall and floor finishes, openings, and the
ceiling. Both expose dimensions, dependencies, and generated-part provenance.
Keep the grid adjustable by tool and use the exact location of a snapped edge,
door, or landing. The cutaway, section and visibility controls are editor views.
Hide a roof to inspect a room and keep its physical data available to validation.
Use the shared vector sketch tools to combine footprints and slice out finish
regions. Reuse a drawn region for a furnishing zone or keep-clear area when the
designer assigns that purpose.
[Shared shape tools](industrial-level-builder.md#shape-editing)

## Outdoor environments

**Draw the site first.** Lay down plazas, terraces and service pads at named
elevations. Add retaining edges where the levels meet, then connect them with
freeform paths or ramps. Pick a slab, kerb, freestanding wall or rail from the
palette. Show paving courses and direction in plan so adjacent parcels can
share an origin. Use the same edge snaps to align a building frontage or
establish a path mouth. Foundation and road tools cover the grading this first
release needs through planes, ramps and bounded surfaces.

**Furnish by program and by zone.** Draw a plaza once, then choose **Clear Apron**,
**Loading Yard**, or **Garden Forecourt**. The program fits a layout to the
footprint and approaches. A forecourt leaves the center open and puts trees,
benches and lights along the edges. A loading yard reserves a straight working
aisle and fits container stands, bollards and utility covers around it. The
designer can draw a seating strip or equipment zone, reserve a clear area, and
change density or prop families per zone. Preview paving, routes and furniture
together before applying the layout.

1. Resolve finished surfaces, path mouths and building thresholds. Reserve
   spawn space, walking widths, stair and bridge landings, and designer-marked
   clear zones on their actual level. Check headroom where parcels stack.
2. Fit program zones around those reservations and existing placements. Align
   benches to a kerb or facing edge, align drainage to low edges and paving
   joints where appropriate, and load freight props from the industrial
   catalog. Check a prop's support, full footprint and clearance before placing
   it. Offer a simpler fit when the requested program runs out of room.
3. Let the designer select a generated prop and **Pin**, **Replace**, or
   **Suppress** it. Pinning holds the placement during regeneration. If the new
   layout conflicts with it, highlight the conflict and retain the designer's
   choice. Give generated placements stable identities within their parcel and
   zone. An edit near one gate should preserve valid slots elsewhere. Offer
   **Regenerate zone** for intentional variation. Preserve overrides on reopen.

The shipped plaza kit already covers flat floors, circulation gates, rectangular
keep-clear areas, aligned paving, furniture and planting. Start there with a
furnished rectangle and a second irregular parcel. Use shifted gates, stacked
surfaces, courtyard holes and a rotated imported prop to determine where AML
needs explicit reservation profiles, level references or stable placement
overrides. Persist outlines, connections, programs, seeds and overrides. The
compiler produces the fitted prop positions and their physical contributions.
Check that a seed or density change leaves reserved routes usable and that a
finish-only edit leaves collision intact. [Current plaza kit and floor controls](../AML.md#buildingspec-assets-and-floor-parcels)

Start by feeding explicit keep-clear regions to the existing kit. The current
build expands plaza assets before it surveys procedural frontage. When both
door siting and furnishing are automatic, pass resolved hardscape and authored
obstructions to the frontage survey, then hand its entrance and landing
reservations to the furnishing pass. This gives the door a stable approach as
the furnishing seed changes. Reuse `<shared-edge>` to check physically joined
hosts and `<grade>` where a corridor deforms a terrain host.
[BuildingSpec build order](../../crates/engine/src/construction/build.rs) · [Terrain and contact checks](../TERRAIN.md#composition-and-targeted-validation)

## Indoor environments and vertical circulation

**Draw the shell, then work by storey.** Trace a building boundary and add named
ground, mezzanine or upper floor elevations. Offer a foundation and perimeter
wall preview. Draw partitions with the same wall tool used outdoors. A closed
loop becomes a selectable room for finishes and ceiling controls. Keep each
shared wall as one construction with separately editable faces. The designer can
also draw open partitions, galleries and floor holes. Preview which walls,
openings, and landings will move before changing a storey elevation.

**Give thresholds and openings a host.** Place a door or window on a supported
wall span and show the reveal and clear opening. Use the authored building
region and storey to handle courtyard faces, open galleries, and interior-to-
exterior transitions. Apply the frontage proposals from the main plan. Workshop,
service corridor and glazed gallery presets can suggest finishes and compatible
furniture, wall-mounted lights and service runs after reserving door swings,
stair mouths and circulation. Accept suggestions individually or apply a preset
to the room. Keep mounted items selectable and check that they clear the opening
and the circulation envelope.
[Procedural frontage](industrial-level-builder.md#procedural-entrances-and-frontage)

**Author circulation from its landings.** Pick the start and end surfaces, then
choose a straight, turning, or spiral stair, or draw a ramp. Show each landing,
the run or walking line, grade or riser count, and the proposed cut in the upper
slab. Let the designer confirm the cut and inspect it in section. Rails and
guarding follow the physical flight or deck edges. Editing a supported endpoint
rechecks the landing, clear width and headroom before publishing the result.

| Construction | First AML proof |
| --- | --- |
| Stair with a turn | Connect two native flights with one supported landing. Check matching elevations, tread continuity at the mouths, rail returns and floor-hole support when the upper storey moves. |
| Spiral stair | Start with a curved partial turn using native flights. Expose center, radius, entry angle, sweep, width and rise in the editor. Measure tread depth along a walk line and headroom below the upper slab and other treads. A full or overlapping turn is an explicit stress case. The current flight lowering checks its plan ring for crossed rails. Try contiguous flight segments and check seams before deciding whether shared strip lowering needs a new construction. |
| Graded ramp | Reuse the path and profile workflow. Test an intermediate elevation, a curved portion and a flush landing. Check steep or obstructed segments against the selected game movement profile. |
| Bridge over a lower room or bay | Fit a short steel deck between supported endpoints. Place rail and support geometry where allowed. Check both the full path on the deck and clearance on the route below. Confirm that overlapping plan footprints retain their separate support heights. |

Reuse AML datums, slabs, hosted openings, native flights, assemblies and
enclosures first. Existing `<room>` and `<zone>` volumes can carry context,
while `<clearance require-support="true">` can assert a supported landing.
Prototype a persistent landing or opening-cut relationship when an edit would
otherwise leave an orphaned cut or unsupported stair.
[AML context and clearance](../TERRAIN.md#playable-domains-water-and-metadata) · [AML circulation](../AML.md#native-circulation) · [Flight lowering](../../crates/engine/src/architecture/flights.rs)

## First release map targets

### Stoa Modern Industrial

Use the existing 64 × 64 m Stoa Modern Industrial project as the layout and
visual reference. The map includes a sunken court, two-storey hall and skylight,
bridge, colonnade, raised terrace, eight outdoor floor parcels and 30 spawn
markers. The built-in Industrial Courtyard is a fast reference for concrete,
glazing and lighting with one walkable level. Use the full Stoa project for
whole-map acceptance. [Stoa Modern Industrial](../../../levelspec/projects/klali-stoa-modern-industrial/README.md) · [Industrial Courtyard](../../demos/industrial-courtyard/README.md)

- **Build one complete slice first.** Use the editor to author a sunken plaza,
  a route up into the hall, and a bridge landing. Include paved joins, planted
  edges, at least one fitted industrial frontage, and the hall's glazing and
  mounted details. Compare the court, hall, and bridge at the reference lighting
  profile and tiers. Use the saved lobby, bridge, lane and north-yard cameras
  across the slice and full map. Walk the transitions at player height and
  inspect finish scale, joints, shadows and reflections.
  [Stoa saved cameras](../../../levelspec/projects/klali-stoa-modern-industrial/views.json)
- **Finish the full editor-authored map.** Extend the slice to the complete
  Stoa bounds and documented playable areas. Check heights, openings, supported
  routes, and spawn positions against the reference survey. Retain the authored
  distinction between visual-only façades and playable doors. Open the existing
  project and exercise visual edits and save/reopen too, including its AML and
  companions. Record any geometry that still requires a separate script or
  manual AML change as an editor gap. Review the Stoa delivery on each affected
  tier. [Map update and delivery workflow](../WORLDSPEC-WORKFLOW.md#rebuild-and-verify-the-affected-map)

### Workshop Loop

Build an original split-level industrial works. Put a lower spawn bay beneath a
steel footbridge joining a workshop mezzanine to an upper service terrace. A
spiral stair in the workshop's round service tower reaches the mezzanine. A
curved outdoor ramp rises from the loading plaza to the terrace. The lower path
runs independently through the spawn bay and back to the plaza. Place an
unenterable production hall along the yard edge and give the playable workshop
separate plaza and service approaches.

```mermaid
flowchart LR
    Plaza[Loading plaza] --> Workshop[Workshop]
    Workshop --> Stair[Spiral stair]
    Stair --> Mezzanine[Mezzanine]
    Mezzanine --> Bridge[Steel footbridge]
    Bridge --> Terrace[Upper service terrace]
    Plaza --> Ramp[Curved outdoor ramp]
    Ramp --> Terrace
    Plaza --> Bay[Lower spawn bay]
    Bay --> Lower[Lower service path]
```

Walk the stair and the bridge in both directions, then walk under the bridge
from the spawn bay. Check standing clearance at the spawn, tread and rail
continuity through the turn, and supported landings at both ramp ends. Move the bridge,
change the ramp grade and move the round floor opening in separate edits. Each
edit should refresh affected collision and preserve unrelated routes and
placements. Rerun sampled validation after physical changes. Deliberately add a
low obstruction over a tread and block one landing, then use source-linked
findings to fix both in the editor. Run the same checks after regenerating plaza
props to catch a furnishing layout that blocks circulation. Keep the existing
Dust II fixture as a compiler regression case. [Retained route assertions](../AML.md#delivery-status-and-acceptance)

## Shared acceptance and build order

### Current implementation

The editor can add native construction to an existing AML document and edit
selected dimensions and floor settings while preserving unrelated declarations.
The current tools cover polygonal floors, furnished plazas, building footprints,
straight and quarter- or half-turn circulation, bridge decks with side rails,
and gameplay markers. A first Workshop Loop blockout was drawn from a blank
sketch, reopened from AML, and validated with sampled routes from its lower
spawn to the bridge and across the upper deck.

World Studio and Level Builder share an automatic preview scheduler. The first
pass uses base materials and retains editable geometry and canonical collision.
The same source revision refines its procedural materials in the background.
The Stoa Draft preview compiled and transferred 9,446 objects in 7.3 seconds in
one native browser run. Adding a floor, undoing to the original source, and
reopening the edited AML with its lighting companion succeeded.

The Spiral tool places a full turn as two native flights in one undo step.
Workshop Loop combines that spiral with a steel bridge above a spawn and a
graded curved route. Its saved AML reopened in Wasm. The first-person check
climbed the spiral and crossed the bridge, and a separate walk started on the
lower deck. The published game artifact retained its seven markers and six
sampled routes.

Replaying the initial Stoa site and hall sketch in the current Standard build
downloads the original AML bytes. The reopened sketch remains editable and
passes all seven sampled routes.

The blank-canvas Stoa rebuild now includes the two usable hall storeys, upper
glazed gallery, service lane, perimeter offices, and all 30 surveyed team
spawns. Its AML reopened with the lighting and ItemSpec companions. The gallery
and backdrop preserved the existing collision and seven sampled paths. The
factory revision adds the 32 surveyed wall runs and the 24 missing collision
volumes. A first-person walk followed the new route from an outer north spawn
through the factory gap into the hall. The north elevation adds sixteen
surveyed cladding items, two crossbeams, and sixteen backing and flashing
profiles. Four surveyed column sections and their twenty-four protective
plates, caps and feet replace the earlier visible placeholders. The west
elevation adds eight surveyed cladding items and six backing and seam profiles.
Both revisions reopened with identical canonical collision and all seven
sampled paths. The south elevation adds sixteen surveyed cladding items and
sixteen backing and flashing profiles. Its two new glazed openings change
collision only at the south wall and keep all seven sampled routes connected.
The lower east wall adds sixteen cladding items, a doorway and two fixed
windows. A first-person check crossed the doorway into the lower lane. The
upper gallery uses thirteen surveyed courtyard-window runs and twenty-five
surrounding construction and service details. Replacing the gallery's
placeholder glazing preserved the canonical collision and sampled paths.
The courtyard planting revision places eight surveyed beds and twenty-six
surveyed trees, shrubs, and lawn patches through the editor. Seven route points
keep their AML validation and Walk behavior, while the game manifest contains
the thirty surveyed gameplay spawns.

The west court replaces the narrow ramp placeholders with all three surveyed
flights. The editor keeps the span IDs, uses thirty-two native collision steps
per flight, and adds the forty-eight visible treads separately. The saved AML
reopened in Wasm and passed all seven sampled routes in both compiler hosts.
Native and Wasm export identical canonical tread geometry, within 0.5 mm of
the original collision survey. First-person tests crossed the north and south
stairs at X = -22 m and reached the upper landings.
The west court uses the shared plaza kit over its hidden foundation. The
editor saved the surveyed plaza with an explicit zero-degree paving angle.
The finish kept all 108 canonical colliders and all seven sampled paths.

The freight-road revision rebuilds the north and south yards and east
colonnade through the Plaza tool. It keeps the complete surveyed centerlines,
including the samples across the shared gates. The paired seam comparisons
match the original asphalt and both painted edges at Y = ±20 m. The map
reopened in Wasm with all seven sampled routes and the same canonical collision.
The next revision uses Indoor to lay the lower hall's continuous painterly
concrete floor and restores the four approaches and landings. The compiled
material, coordinates, and paving alignment match the authored reference.
The finish changes preserve the collision and all seven sampled routes.
The Light tool places all thirteen surveyed panels with the same LightingSpec
template. The two runtime and eleven baked fixtures match the reference's
centres, aims, and parameters. The saved revision reopens in Wasm and
preserves every collider and all seven sampled routes.

The upper-entrance revision restores both north and south balcony decks,
eight guards, and six piers. The sixteen new bodies match the reference
bounds and the existing 108 colliders retain their geometry. Native
shared-edge and supported-clearance checks pass through both upper entrances.
First-person tests crossed both upper doorways and reached the balcony
landings at Y = ±10.38 m while grounded.
The two additional floor-edge reviews describe the lower openings beneath
the restored balcony soffits. All seven existing sampled routes still pass.

The east terrace revision adds two 4 m stair flights, each with 56 collision
treads and 28 independently finished visual treads, plus their stair walls and
end guards. Native collision export keeps all 124 prior collider owners exact.
The added tread elevations agree with the reference within 0.5 mm. The saved
source reopens in Wasm and retains all seven sampled routes. Both first-person
ascents reached the terrace at Z = 3.51 m while grounded.

The upper hall entrance revision replaces the glazed east placeholder with the
surveyed central opening and two unglazed side openings. It adds the west piers
and landing. Native collision confirms the exact east and west support seams.
A first-person check left the upper hall through the east opening and reached
X = 10.63 m on the bridge while grounded. All seven sampled routes still pass
after reopening the merged revision in Wasm.

The west inner stairs connect both ground approaches to the upper landing.
Each flight is 3 m wide, with 56 physical steps and 28 visual treads. Native
comparison preserves all prior collision geometry and verifies both landing
seams. First-person walks reached the landing from both directions. The east
colonnade revision matches the reference bounds of eight piers, four terrace
parapets, and five cover blocks. Its terrace route ends on the approach to the
new cover. All seven routes passed in native and Wasm with all 30 spawns intact.

The bridge deck now accepts an authored finish and solid parapets. The Stoa
bridge matches the reference deck and both parapet bounds through the native
collision export. A first-person crossing reached the east terrace at
X = 25.14 m while grounded. Workshop Loop uses steel railings.

The merged revision assigns the surveyed finishes to the upper hall deck,
east terrace, and gallery roof ring through the saved surface controls. The
downloaded AML reopened in Wasm with all three finishes restored and all seven
sampled routes verified.
The hall route audit found an early placeholder stair that the owned hall does
not contain. The editor removed the span and its path, and the resulting AML
reopened with the surveyed outdoor stairs in place. Native checks preserved all
159 remaining colliders and all seven routes. The ground-to-gallery route now
uses the north west stair.

The next revisions restore the freight-yard and west-court posts, the recessed
court returns, and the two upper-hall cover walls. Removing the temporary hall
cutout restores the full surveyed 63 m³ slab, with 172 other collision owners
unchanged. A first-person walk crossed the restored surface at Y = −6 m. The
gallery roof and lightwell rims use their surveyed concrete finishes.

The office revision keeps the ten generated façades and uses the 17 surveyed
collision volumes. The lower-hall envelope uses 18 surveyed solids, including
the supports on either side of three entrances and four unglazed openings.
Six authored approach guides produce eight automatic office entrances at the
surveyed dimensions and positions, within 0.1 mm. The yard markings and backdrop
finishes complete the merged checkpoint. It retains all 30 gameplay spawns and
passes all seven sampled routes in native and Wasm.

The retired Level Builder reconstruction included the surveyed gallery trim,
planter caps, two solid ground-floor wood
covers, and the corrected benches. The trim adds no collision. The covers are
the only added collision owners, with all 181 previous owners matching. The
saved source reopens in Standard Wasm and passes all seven sampled routes in
both compiler hosts. First-person Walk climbed the northwest stair, continued
across both bridge seams to the east terrace, and reached the south yard in a
separate run. All 58 recorded checkpoints were grounded.
The [current Stoa project](../../../levelspec/projects/klali-stoa-modern-industrial/README.md)
is the authoring source for new builds.

The next east-terrace and hall pass restores two surveyed solid teal returns
and two visual headers. Only the returns add collision. Six sampled paths
remain identical. Route 7 passes around the north return and gains 1.26 m.
A matched hall capture using the saved industrial presentation profile matches
the owned floor, ceiling and planter colors at the sampled points. The restored
header also matches where the previous preview showed the background. Browser
Walk followed the new route around the north return to the south yard, with
all 38 recorded positions grounded. The next finish pass uses the saved wall
and deck controls to restore the yard wall finishes, reveal four already placed
factory skins, and match the gallery sills and power wall. The saved source
reopens with the same collision geometry and all seven sampled route paths.
The latest north-yard preview matches the reference color at all three sampled
points on the corrected near wall and at both cladding control points. The
matched gallery preview also matches both sampled power-wall colors and the
sampled window frame.
The hosted Standard replay placed the two solid teal returns and the two
visual hall headers. Each AML download became the input to the next editor
pass. Applying the final finishes with the saved wall and floor controls
reproduced the released source byte for byte. A fresh Wasm reopen verified
all seven sampled routes.
The exact AML and its saved companion files also reopened in the hosted Wasm
editor for five matched-camera draft comparisons. Identical RGB
pixels accounted for 96.7% to 99.5% of each full frame. The gallery had the
largest mean channel difference at 0.54 on a 0–255 scale.

The owned [Workshop Loop source](../../../levelspec/projects/workshop-loop/scene.aml)
retains the circuit drawn from a blank Level Builder scene. Browser Walk traversed
the spiral, bridge and curved ramp in both directions and started at the spawn
beneath the bridge. The furnished plaza regenerates from its saved program and
density. Walk entered and exited the tool room through its 1.44 m opening. The
exact saved source exports a game with seven markers and six sampled routes
and opens in the delivery viewer. Replaying the original blockout from a new
blank scene in the current Standard build produced the same AML bytes as the
original download. All six routes passed after reopening that file.
The current furnished game's exported collision matches the native build of
its saved source. The same standing capsule completed the full circuit in
both directions, with grounded positions on and beneath the bridge at the
spawn's horizontal coordinates.

The Standard Wasm build runs authoring and traversal from static hosting.
`npm run build:viewer:standard` packages the editor and its Wasm workers in
`generated/rust-editor-standard/`. Serve that directory as a unit and open its
URL with `?builder=1`. The host serves `.wasm` as `application/wasm` and can use
Brotli for the compiler asset. The browser acceptance runs under a nested mount
without cross-origin isolation or a native API. It covers background preview
refinement, AML download and reopen with a companion, validation, and compressed
GLB export. Construction and placement keep an outline visible until the current
geometry arrives. Production tier publication uses the native publisher.
The hosted editor can refine a scene with an authored material when its optional
precomputed pigment page is missing. A scene that explicitly calls for that
page reports the missing asset. The tested serial compiler is 18,922,140 bytes,
or 4,696,257 bytes with the static test server's Brotli compression. The
complete hosted editor workflow passed in installed Chrome as well. The
hosted editor also reopened the corrected Stoa revision and completed four
keyboard and mouse Walk routes with 96 grounded checkpoints across the
northwest stair, bridge, south yard, and east-yard detour.

The earlier columns checkpoint loaded all four published tiers in the WebGL
delivery viewer. The Very Low and Low game bundles measured 14,117,673 and
14,660,813 bytes against a 32,000,000-byte budget each. A walk using the
published collision reached the north hall and crossed the elevated bridge.
The planted checkpoint also loaded all four tiers. Its mobile game bundles
measured 25,622,331 and 26,166,423 bytes against the same limit. The paved
checkpoint's native game export delivered all thirty surveyed spawns and a
standalone visual GLB. The delivery viewer opened the GLB, and Walk crossed
the north and south stairs using the exported collision. The striped road
and hall finishes are later revisions.
The fixture checkpoint published all four graphics tiers and each tier opened
in WebGL. Every tier carries all thirteen fixture definitions, with two runtime
spots exported as punctual lights. Very Low and Low measured 25,182,633 and
25,726,673 bytes against the 32,000,000-byte budget per tier. Medium and High
each measured 989,040,687 bytes with the authored lighting resources.
The later hall-route checkpoint also opened in all four tiers. The Very Low
and Low game files totalled 26,527,988 and 27,068,464 bytes respectively. Walk
with its published collision reached the north hall and crossed the bridge.
The same Very Low checkpoint also rendered in an isolated Klali session. All
15 map requests resolved from the staged bundle, including its game manifest,
collision mesh and deferred assets. That smoke used the server's built-in Stoa
movement layout. The reconstruction's exported collision is tested separately
with SuperSpec Walk.
The later trim checkpoint also exported a portable game and opened in WebGL.
It retained all 30 team spawns and passed all seven sampled route assertions.
Its exported collision supported all four outdoor stair climbs and the bridge.
The trim checkpoint's four production tiers also rendered successfully. The
Very Low and Low game files totalled 28,177,870 and 28,718,962 bytes respectively.
The delivery check also rendered first-person checkpoints on the northwest stair,
bridge, and east-yard route using poses reached by walking the exported collision.
The same check ran in the saved project's Very Low baked viewer. The corrected
source also passed portable delivery. Its game manifest points to a complete
generation, retains all 30 spawns, and passes seven sampled routes. Its exported
collision supports the new detour around the restored return, and the delivered
visual model renders from that viewpoint.

The corrected source published on all four tiers with identical collision and
spawn records. Very Low and Low use 28,204,683 and 28,744,935 bytes within their
32,000,000-byte limits. All four tiers rendered from five matched reference
cameras in WebGL. The delivered collision supported the staircase, bridge and
east-yard detour views in all four tiers using the same first-person poses and
field of view. Installed Chrome also rendered the High tier from those three
poses through hardware WebGPU. Klali loaded each staged tier in a
live two-player session and drew the hall, bridge and street. The client loaded
each map asset from the selected published tier. Traversal on the rebuilt
collision was checked through Walk and the standalone delivery viewer.
The native exporter also consumed the final browser download and its five
companions directly. Both GLBs match the verified portable game byte for byte.
The bundle retained all 30 spawns and passed seven sampled routes. Standing Walk
climbed all four exterior stair flights, crossed the bridge and completed the
38-waypoint east-yard detour on the regenerated collision.

The exact compiler asset served by the Standard build produced the same
collision geometry and sampled path coordinates as the native game publisher
for Stoa and for both the blank-replay and furnished Workshop Loop releases.
Both Workshop Loop collision GLBs were byte-identical. The Stoa collision GLB
from the native publisher also carries the style profile and baked lighting
flags for 87 visual items. All collision records and buffers match.
[Native and Wasm comparison](../../generated/verification/stoa-4333-production/map-collision-parity.json)

| Milestone | Evidence |
| --- | --- |
| Authoring loop | A designer completes the loading yard in the 3D viewport and tests it in Walk. Verify place, snap, resize, remove, undo, save/reopen and companion resolution. Prove a flat furnished plaza and a two-storey room independently. |
| Map slices | Build the Stoa court-to-hall slice and the Workshop Loop vertical crossing. Start from hand-authored AML examples for the new joins, spiral and overrides, then reproduce the same intent through visual tools. |
| Full map quality | Complete the full Stoa rebuild and the original Workshop Loop. Inspect fixed cameras and first-person routes in preview and published tiers. Keep canonical collision, review status and navigation checks independent of graphics detail. Record coverage by feature and visual view. |
| Procedural handoff | A small headless producer emits a second parcel/lot arrangement with the same contracts. Open it in the editor, pin a prop, edit a room or path, reopen, and compile the result through native and Wasm. Verify stable placement identities, equivalent physical output, and source-linked diagnostics for failed cases. |

Keep build and compiler fixtures with their SuperSpec owners. Use LevelSpec for
the authored full maps and integrated acceptance. Keep repeat part and material
reuse measurable and compare near, distant and transition views. Measure edit
feedback, settled preview, and cold and warm generation separately from bundle
size and runtime frame time. Use an explicit movement profile and report sampled
navigation as evidence alongside first-person review.
[Shared LOD directives](../LOD.md#shared-authoring-and-review-directives) · [Testing scales](../TESTING.md)
