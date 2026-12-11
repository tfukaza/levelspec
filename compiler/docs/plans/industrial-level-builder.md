# Industrial Level Builder

Build an FPS level in SuperSpec Studio by drawing surfaces, paths, walls and
buildings, then walking the result in first person. Use the shipped Standard
industrial catalog and save ordinary World Studio projects with AML as the
editable level source. Start with a plaza because one shape can organize a whole
level. Draw it, connect paths anywhere along its perimeter, and snap a building
frontage to one of its edges. [World Studio projects](../STUDIO-PROJECTS.md)

The first release targets a full editor-authored Stoa Modern Industrial rebuild
and Workshop Loop, an original industrial map with a spiral stair, graded
routes, and a bridge over a spawn bay. The [workstream plan](industrial-level-builder-workstreams.md)
specifies the shared indoor and outdoor tools, procedural plaza furnishing,
and the acceptance checks for both maps.

## Editor layout

```text
 Loading Yard   Save AML   Undo Redo   Validate   Walk
 Orbit   Rectangle   Circle   Snip   |   Ground   Grid 1 m   Stone
 ┌───────────────────────────────────────────────────────────────┐
 │                                                               │
 │                          3D viewport                          │
 │              Draw on the active construction grid             │
 │                                                               │
 └───────────────────────────────────────────────────────────────┘
```

- Draw directly in the **3D viewport** with a compact light monochrome toolbar.
  Orbit the camera for an oblique or overhead view of the same scene. Set the
  active elevation or storey to position the drawing plane, and use cutaways
  to reach interior surfaces. **Walk** starts at a selected marker or a supported
  point in the last accepted scene. Return to editing with the same selection.
- The bottom palette opens a short list of industrial presets for the active
  tool. The inspector shows dimensions, geometry, per-placement overrides and
  the selected object's AML. Validation findings select the relevant object and
  frame the problem in the viewport.
- A **Markers** tool places spawns and objectives on supported surfaces. Select
  two markers to add a route check. A review overlay shows sampled routes,
  collision and clearance findings at their source locations.
- Drag rectangles and click polygon vertices. For a wall or path, click
  endpoints for straight runs, drag a tangent for a curve, or select a corner
  and set a radius. Edit the same handles after placement. Closed outlines use
  these segments too. Start with a 1 m grid and 0.25 m fine snap as adjustable
  editor defaults. Edge, endpoint, and intersection snaps use the exact target
  geometry, even off-grid. Highlight the target and allow a temporary free-draw
  modifier. All placements retain metric dimensions.
- Set height at the endpoints or edit intermediate elevations in a side profile.
  Show run, rise, and grade as the designer drags. Keep the plan fixed when an
  elevation handle moves. Dimension fields support exact input.

## Surfaces and connections

**Plaza** draws a rectangle or closed outline at a chosen elevation. Pick a finish
such as cast concrete, paving or asphalt. The default is a clear surface. A
separate furnished preset can use the existing plaza kit. The same workflow
draws an upper yard or a courtyard with a hole.

**Path** draws a freeform strip with a width, surface and optional curb or edge
treatment. Walkways, alleys, service roads and ramps share this tool. Asphalt is
a surface choice. From any point along a plaza edge, the endpoint snaps to the
boundary and previews the full-width join. The path follows the edge attachment
as the plaza moves. A sloped path meets the plaza at its surface elevation and
uses its side profile to reach the other endpoint. A path crossing another path
at a different elevation remains a separate surface. A same-height intersection
can be joined explicitly. Multiple paths can connect along one plaza edge.

**Building placement** snaps a chosen frontage to the plaza or path edge, aligns
to its local tangent, and previews which side the building will occupy. Offset
and flip controls handle setbacks and the facing direction. Use a one-time snap
by default and offer **Keep attached** for a building that should follow the edge.
On curved edges a straight frontage is tangent at the snap point. Show the rest
of the frontage against the plaza so overlaps and gaps are visible before commit.

An attached path endpoint needs a stable edge reference and a position along
that edge. Prototype storing the position as a fraction of the edge length so it
follows an edge resize. If an edit deletes the edge or leaves too little room for
the path mouth, highlight the affected join and offer reattachment. A snap is
placement input. A join is a relationship with an endpoint, a finished elevation
and a continuous physical surface. Test joins against the actual walkable mesh.

## Shape editing

Use one vector sketch editor for floors, plazas, building footprints, openings,
and keep-clear zones. It works on the selected floor plane or in an elevation
view for shapes hosted on a wall. Keep the same node and curve controls across
tools. Each host offers operations appropriate to its geometry.

| Tool | Gesture and result |
| --- | --- |
| **Draw** | Drag a rectangle or circle, or click and drag a path with straight segments, arcs and Bézier handles. Click the first vertex to close an outline. Show dimensions or a radius while dragging and let the designer enter exact values. |
| **Add** | The default when drawing over the active floor or plaza. Union the new shape into it and preview the resulting perimeter. The surface keeps its elevation and thickness. Use **New shape** for an independent object. Shapes on other levels stay independent, even when their outlines overlap in plan. |
| **Subtract** | Draw a cutter to trim the outline or create a true hole. Preview the missing floor and the effect on supporting geometry, routes and attachments. Use this for a lightwell, stair cutout or sunken planter. |
| **Nodes** | Select and move a vertex, insert one on an edge, convert a corner to a curve, or adjust a tangent. Snap to grid, vertices, segment midpoints, intersections and edges. Show the active snap target and let the designer temporarily bypass snapping. |
| **Snip** | Draw a straight or curved seam between two vertices. Clicking along an edge inserts a vertex at the snap point. Highlight the resulting faces before commit. Click either face with the material tool to change its finish. A closed seam creates a material island. |

For example, drag a circle across the end of a rectangular concrete plaza to
add a rounded bay. Snip between the two junctions where the arc meets the
straight outline, then click the bay to give it stone paving. The plaza stays one
walkable surface. If the bay needs a drop or a different thickness, use an
explicit **Split into surfaces** command before changing its construction. The
designer can also designate a material region as a furnishing zone or keep-clear
area.

Constrain auto-union to the active sketch on one work plane. For the first pass,
join shapes that overlap in area or share an edge of positive length. A
point-only contact or separate island prompts the designer to keep a separate
shape or adjust the sketch. A material snip must make a valid region. Preview
which segments fail at self-crossings, existing holes, or collapsed edges.
Commit the union, snip or cut as one undo step. When the perimeter changes,
retain valid path mouths and frontage anchors on surviving segments. Inserting
a vertex remaps an attachment to the resulting segment at the same location.
If its segment disappears or the connection becomes ambiguous, surface the
affected attachment and offer reattachment.

### AML shape contracts

Keep the outline and seams as editable metric geometry in AML. Try analytic
`<path>` segments, `<profile>` loops and holes, and projected `<face-material>`
partitions on a native slab. Reference the same boundary in neighboring regions
where current AML supports it. A material snip should leave the canonical
collision and physical hash unchanged. A through-cut changes the physical
surface and triggers fresh checks for affected routes. An explicit split creates
independently editable solids and rechecks contact where they meet.
For a BuildingSpec plaza, prove that a region can bind to the generated paving
receiver without becoming another slab. Prototype an explicit region binding
if the existing face selectors cannot express it.
[AML source geometry](../AML.md#source-objects-and-composition) · [AML face materials](../AML.md#architecture-and-cad)

Start by saving the resolved vector outline and partition profiles. Preserve
surviving arcs and Bézier spans as editable curves. Treat an editable history of
the original boolean operands as a later contract if designers need to resize
the original circle after union. Keep tessellation derived and use the shared
geometry kernel for committed intersections and topology. The editor overlays
may approximate a drag while native and Wasm agree on the saved result.

## Buildings and stairs

| Tool | Authoring behavior |
| --- | --- |
| **Building mass** | Draw a footprint and choose height, storeys and an industrial kit. The compiler generates the mass and façade. Use it for backdrops and buildings with inaccessible interiors. |
| **Editable building** | Draw a boundary with optional courtyard holes, then set storey elevations. Offer to create an editable foundation, slab and perimeter walls from the outline. Choose whether to populate each later storey. Openings, interior walls and stairs are individually selectable. A boundary can also be placed over existing construction. |
| **Foundation / Floor** | Draw a slab or pick a building outline. Set top elevation, thickness and finish. Show the edge and underside in section. Define raised pads at a datum and use explicit retaining edges where needed. Floor openings leave space for stairs and lightwells. |
| **Wall / Opening** | Draw a wall run, choose its thickness, height and style, and place doors or windows on supported spans. Show exterior and interior faces in the inspector. A freestanding concrete wall uses the same drawing tool and its own finish preset. |
| **Stair / Ramp** | Pick supported start and end elevations, then drag the run. Preview width, steps or grade, landings, headroom and any floor cut before applying the edit. Auto style might use concrete and painted steel inside and galvanized steel outside. The designer can choose a style or pin the current one. |
| **Bridge** | Pick two supported endpoints and preview the span, width, clear opening below and side rails. The first preset is a short straight steel footbridge. Deck and rails provide canonical collision, and the steel components carry the visual treatment. |

The editable building boundary gives each storey a region for resolving context.
Classify wall faces independently against that region at their storey. A wall
along a courtyard hole gets an outdoor face toward the court. An interior
partition has interior faces on both sides. A setback lets an upper terrace
remain outdoors even when it sits above an enclosed ground floor. In the first
pass, resolve the face of a boundary wall from its relationship to the authored
edge. Detect partial overlaps and ambiguous crossings and show which span needs
to be split or overridden. Wall path reversal and footprint winding must preserve
which physical side receives the exterior finish.

For stairs, resolve context from the flight and both landings. Show **Interior**,
**Exterior**, or **Transition** in the inspector. A flight crossing a threshold
starts with a transition preset or an explicit choice for the whole flight.
Theme defaults choose finishes and details. Any proposed change to treads, clear
width, rail collision or openings appears as a physical edit and invalidates the
affected navigation result. Building boundaries can inform future generators
without depending on their output to tell which side is outside.

## Procedural entrances and frontage

Let the approach determine where the door belongs. Modern Industrial already
surveys surrounding paths and paving to choose a frontage and fit a door into
a clear span. It can fit a door near the end of one façade and place the interior
stair clear of it. Extend that survey to recognize an exact path attachment and
a shared corner approach between two façades. [Modern Industrial frontage](../AML.md#modern-industrial-subthemes) · [Existing frontage tests](../../crates/engine/tests/modern_industrial_frontage.rs)

| Site condition | What the building could generate |
| --- | --- |
| One path ends at a wall | Center the door on the path attachment, even when it falls between regular façade bays. Fit a local infill panel or portal around the opening. If the path approaches at an angle, fit a landing while keeping the authored path endpoint. |
| Two walkable approaches meet at a building corner | Fit one diagonal or recessed entry facing the shared arrival space, with an optional wraparound canopy. Start with an exposed convex corner. Reserve enough space for the threshold and a clear walk around the corner. If the kit cannot fit the corner, preview the best usable doorway on either face. |
| A plaza meets one long face | Face the plaza and align the entrance to how people arrive. Use a path mouth or a clear approach between planters when available. A broad, evenly accessible edge can use a central bay and a shallow covered apron. |
| A public plaza meets the front and a service path meets the rear | Give the plaza a glazed personnel entrance and use the rear approach for a steel service door or loading opening. Require a primary or service designation before generating multiple entrances. |
| The approach rises to a raised floor | Fit a landing and, when the author enables it and the setback has room, a short ramp or stair. Show the grade or clearance issue if the threshold cannot be reached. An overhead path on another level is a separate approach. |
| A path leads through to an inner courtyard | Suggest a matched pair of portals and reserve a passage through the building. Use this as a later test of explicit through-route intent and a genuinely playable interior. |

In **Auto**, show the proposed door and its approach arrow while placing the
building. Explain the selection in the inspector, for example **Corner entry ·
plaza wraps both sides**. **Follow path** binds the entrance to a specific path
endpoint. Place that endpoint against the authored footprint first, then derive
the doorway and landing from the attachment. **Pin to wall** fixes the entrance
to a building edge and position. **Off** closes the frontage. For editable
buildings, preview the proposal and let the designer accept it as an editable
opening or keep the link live. A blocked explicit attachment should report the
conflicting object and show repair options. An inferred entry can choose another
usable bay. A generated backdrop can have a visible closed portal. A playable
entrance requires a physical opening and supported interior and exterior landings.

Prototype the shared rule in three steps. Resolve path ends, plaza boundaries,
storey elevations and nearby obstacles. Then rank feasible candidates by explicit
attachment, continuity of the walkable approach and clearance. Compare a corner
with the nearby single-face options. Use stable edge or corner references for
ties. Finally, reserve the threshold, landing and any interior entry space before
fitting façade modules, stairs and props. Seed variety in finishes and details
after siting the door. Small edits that preserve the selected approach should
keep the doorway in the same bay when it still fits. A later site generator can
start from access points, place buildings along them, and fill in paths or plazas
around the reserved entries.

Carry three reference cases into the loading-yard study. Use the same workshop
with one off-center path, with a plaza wrapping a corner, and with one approach
blocked by a wall or raised onto a separate deck. Move the path endpoint, resize
the lot, and add a rotated imported obstruction. Verify the door and landing in
the assembled scene, then walk the actual opening and check the sampled route.
For the corner option, verify that the native opening and collision follow the
generated recessed or angled portal. Check the threshold in the delivered tier
as well as in Studio.

## AML contracts to exercise

Start each tool with its smallest hand-authored AML example. Compare what can be
expressed, reopened and edited with the current vocabulary against the gesture
the designer expects. Promote a missing relationship when its meaning survives
save and reopen and would be useful to a procedural producer. Treat the rows
below as proposed semantics. Choose XML spellings after the examples agree.

| Authoring case | Current AML starting point | Contract to prove or add |
| --- | --- | --- |
| Editable sketch geometry | Analytic `<path>`, shared and reversed paths, `<profile>` loops and holes | Preserve line, arc and Bézier controls through edits and serialization. Keep edge references stable when neighboring vertices change. Define split, delete and reverse behavior for referenced edges. |
| Shape unions and snips | Shared profile boundaries, holes and `<face-material>` partitions on native hosts | Save editable curved boundaries and nonoverlapping finish regions. Prove a render-only snip on both a native floor and a procedural plaza before adding new AML syntax. |
| Building mass | `<building>` with rectangular or polygonal footprint and courtyard holes | Try shared analytic profiles for curved massing and frontage selection. Establish how façade modules fit a curved edge and report when a kit cannot fit it. |
| Editable building | Groups, datums, slabs, walls, assemblies and face materials | Give storey regions and courtyard holes explicit meaning. Exercise wall-side bindings and auto versus explicit styles through the same compiler for handwritten and generated levels. Groups alone provide organization. |
| Foundations, slabs and plazas | Native `<slab>` and profiles, including holes and nonplanar profiles. Procedural `<floor>` supports horizontal parcels and a bare preset | Reuse existing surface declarations where they suffice. Establish how a connector addresses a bounded edge and how surface ownership resolves at the seam. |
| Freeform graded paths | XYZ and analytic paths, native ramps, and BuildingSpec road parcels with XY centerlines | Prototype a corridor with an analytic plan, elevations measured by plan distance, width and optional curb offsets. Keep generated mesh samples derived. Start with piecewise-linear grade and test curve plus grade together. |
| Plaza and path joins | Shared source geometry. Existing `<connection>` asserts a mouth for navigation | Prototype a construction attachment to a surface edge. Resolve the mouth, grade, clipping and common support once in the shared compiler. Preserve navigation assertions as their own declarations. |
| Contextual entrances | `<building>` frontage and entrance controls, site survey and hosted openings | Try explicit approach roles and endpoint links, a stable corner or edge reference, and the choice to follow or pin. Keep generated portal geometry derived from those inputs. |
| Doors, stairs and bridges | Hosted openings, native stairs and ramps, slabs, enclosures, and ItemSpec visuals | First compose a bridge from existing parts. Promote a span or endpoint attachment only if the second example exposes a recurring need. Openings currently require a planar host face. Use straight portal spans in curved runs and test fully curved openings separately. |

Current paths support a start/end elevation and ramps can retain intermediate
elevations. Use these to prove a curved climb before fixing the corridor profile
contract. A graded strip needs a consistent physical section through curves,
landings and joins. Test tight curves where the inner offset folds back, sloped
approaches that meet horizontal landings, and a path that passes under a bridge.
Keep tessellation tolerances in the geometry contract, away from the snap grid.
[AML reference](../AML.md#source-objects-and-composition)

## Source and preview

- Keep AML as the durable source. The editor may hold a command history, open
  tool and camera state. Geometry, topology, theme choices and attachments travel
  with AML so another producer can reproduce the scene. Keep viewport preferences
  in Studio settings. Save the AML and its companions through the existing World
  Studio project format.
- Use source-linked edits against the same AML draft as the text view. Preserve
  unrelated XML, comments and supported declarations that lack a visual control.
  Group each gesture and its dependent changes into one undo step. Reparse typed
  source edits before applying more visual edits. Pick generated parts via their
  provenance and edit the declaration that owns them.
- Draw immediate sketch overlays during drags. Send revisions through the shared
  compiler and renderer, ignore stale results, and keep the last accepted scene
  visible with source-linked findings if compilation fails. Show which revision
  Walk and Validate are using. Save and reopen preserve the source even when an
  in-progress draft has findings. Navigation runs on demand against accepted
  canonical collision and reports sampled evidence separately from compile status.
- Keep construction rules in shared AML admission and engine stages so native,
  Wasm, and procedural producers resolve the same input. BuildingSpec and the
  selected theme own façade fitting and contextual kit choices. Studio owns
  gestures and project state. Catalog keys identify finishes and parts. Export
  consumes the shared scene model. Prove legacy AML and existing Courtyard
  projects alongside any additive syntax. [BuildingSpec and StudioSpec ownership](building-studio-spec.md#ownership-and-handoff)

## Demo sequence and acceptance

Use a small industrial loading yard as a built-in editor demo and as a checkpoint
on the way to the [two full map targets](industrial-level-builder-workstreams.md#first-release-map-targets).
Draw a rectangular plaza, snap a two-storey workshop to one edge, and put a
backdrop building on another. Give the workshop a foundation, a playable upper floor, a straight
portal in a wall with a curved return, and an indoor stair. Branch paths from
different points on the plaza, including two connections along a single edge.
Make one path curve uphill to a service yard and cross above a lower walkway
with a short steel bridge. Add an outdoor stair and a freestanding concrete wall.

1. **Draw and reopen.** Start with a plaza built from overlapping shapes, a
   snipped paving region, a flat path connected flush to its edge, and a
   backdrop building snapped to face it. Add straight walls, polygon slabs and
   a basic opening to exercise 3D editing, Walk, undo and AML inspection. Save and
   reopen the map with stable selection targets and companions. Compare the
   material-only snip with an actual cutout and exercise recovery.
2. **Connect the site.** Add exact edge snaps, path attachments, curves, and
   the elevation profile. Move, resize and reverse a plaza edge with two path
   joins, test an off-grid connection and verify a clean seam at walking height.
   Move an attached frontage, then try the same tools on a curved plaza.
3. **Build a playable interior and crossing.** Add storey regions, face and
   stair style resolution, floor cutouts, and the bridge preset. Walk from a
   courtyard spawn through the workshop door and up the stair. Walk the outdoor
   climb, the bridge deck and the separate route below it. Move the building
   boundary across a stair and check both Auto and pinned styles. Include an
   invalid join and a too-tight curve to exercise diagnostic recovery.
4. **Prove the authoring contract.** Have a small headless producer write a
   second yard with a different seed, dimensions and edge arrangement. Open it
   in Studio, edit a path and an opening, save, and compare the resolved
   relationships, canonical collision and source-linked findings from native
   and Wasm. Verify game delivery from the same revision on each affected tier.
   Keep compiler fixtures with their owners and integrated consumer acceptance
   in LevelSpec. [Testing scales](../TESTING.md) · [Map delivery workflow](../WORLDSPEC-WORKFLOW.md)

Prototype the direct-path door after site connections work. Try the corner portal
as the second entry case once editable walls and landings work. Carry both into
the producer comparison.

For generated façades and bridge components, verify joins, material scale and
clearance at eye level. Try a second span just across a module-size boundary,
and confirm a small edit retains unchanged parts. Measure pointer feedback and
settled preview independently. Attribute cold and warm costs to compilation,
material work, packet transfer and GPU upload and check reuse in the actual
delivery. Use the shared Test Scene for focused rendering checks and the yard
for the end-to-end editing and play loop. [Shared LOD directives](../LOD.md#shared-authoring-and-review-directives)

Keep the first release focused on local, desktop editing and first-person
traversal. General terrain sculpting, multi-user editing, traffic simulation and
game rules can be scoped after the level source and construction contracts have
been exercised.
