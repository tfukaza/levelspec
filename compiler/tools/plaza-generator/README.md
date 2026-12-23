# Plaza Lab

From the repository root run `npm run plaza` for live reload or `npm run build:plaza`
for a single offline file at `compiler/generated/plaza-generator/index.html`.
The editor also serves `/plaza.html` during `npm run dev`. In Level Builder
select a plaza or draw at least three corners with the Plaza tool, then choose
**Study outline in Plaza Lab**. This opens a copy of the footprint, elevation,
program and density. Editing the copy leaves the original level unchanged.

Choose a demo, import an SVG or parcel manifest, or **Draw outline** on the
1 m grid. Drag corners to adjust them. Trace the edges of setbacks such as
stair openings as part of the polygon. The stair recess study leaves an
8 × 19 m void with an entrance at the landing. The stairs themselves belong
to the level. The L and four-way studies demonstrate routes around corners.

**Connect entrances** uses one or more garden gates. Add or remove gates,
then click near the outline or use the keyboard sliders to position them.
One walk ends at a landing, two gates get a through walk and additional
gates feed a common junction. A through vehicle lane uses a pair of gates.
Use **No fixed entrances** for either theme and **Bare floor** to clear the
furnishings. Reconnecting restores the current site's entrance positions.

Map studies open at 12 CSS pixels per meter. The drawing scale control also
offers a fit-to-site view. SVG downloads keep a common intrinsic scale in
either view. On map studies, plazas use 2 × 1 m slabs, yards use 2 × 2 m slabs,
and a café table with chairs occupies 1.95 × 1.95 m.

Choose **Lawn & deck** for a grass common beside timber seating, **Grove grid**
for repeated tree groups, or **Angular gardens** and **Rounded islands** for
irregular plots. **Edge gardens** with no fixed entrances leaves room for an
event. **Automatic** uses the seed and the space available. Narrow sites may
only fit perimeter planting. The Furnishings checkbox hides the symbols in
the preview. Downloads always include the full design.

**Construction AML** downloads the fitted 3D parcel. Its walking floor, road, bays,
paint, walkways, paving and furnishings use the measured layout shown in the
plan. The standalone tool and Level Builder share this generator. A fitted
parcel opens as ordinary editable AML and exports to SuperSpec with the level.
SVG retains the plan annotations and JSON records the metric fit.
[AML floor controls](../../docs/AML.md#construction-profiles-and-floor-parcels)

**Diagonal loading yard** reproduces the east frontage of the 88 × 44 m truck
terminal with an oblique freight lane. Fitted bays export the equipment footprint
as `workPad` and the surrounding concrete as the region polygon. Contiguous
bays share slab courses. Short paint runs mark their entrances, while the exposed
taper can carry safety hatching. Each hatch stroke has two metric endpoints
and a width in the plan JSON. Staff walks and seating terraces can follow
angled walls and planters. A walk's `drainLine` gives the channel alignment.

At an inside freight-road bend, the fitted service floor can extend beyond the
equipment grid and follow the curved road shoulder. Its `surface` records the
concrete panel pitch, origin and orientation in metres. A `roadShoulder`
records which ends extend, their clearance from the centreline, and the
approach used to interrupt the road edge paint. The neighboring work pad and
the travel lane stay clear of the fitted hatch strokes.

For an industrial crossing, **Yard use** selects a port cargo apron, freight
handling, utility plant equipment or a machine workshop. Port cargo aprons fit
20-foot container footprints and separate handling equipment by available bay
size. **Floor pattern** selects staggered panels, two-tone bands or a concrete
grid independently of circulation. An open port floor can carry its drains
and joint pattern with the entire surface available for work.

Choose the 88 × 44 m truck terminal to study freight circulation. In an industrial crossing,
**Road layout** can widen the road into a truck parking turnout or carry it
through a rectangular unloading apron. The turnout opens along one side of
the lane. The unloading apron has two road-width openings, a clear through
aisle and space for freight handling beside the trucks. The generator
reserves the fitted court before laying out other bays, utility strips and equipment.
On a constrained parcel the editor reports when only the through lane fits.
The exported route identifies its court, whose record contains its footprint,
openings, aisle and stalls in meters.

**Floor material**
offers asphalt laid in 6 × 3 m passes, 250 × 125 mm fired-clay herringbone,
granite setts and **Striped quay pavers**. The chamfered quay uses the striped
  finish by default. The striped paving fills the ground between the splayed wall
  and the road curb. In an open L-shaped plaza it can fill the wing bounded by
  the inside corner. The surrounding yard uses cast concrete, and working aprons
  keep their own finish. Staggered horizontal stone courses form diagonal grey bands
in a reusable 12 × 4 m tile. Its placement frame and metric repeat are
included in the JSON export. **Floor pattern** controls the larger paving
fields. **Lane alignment** fits a direct connection, a sweeping alignment or an
offset service road to the chosen gates. Tight passages use the direct fit
and the editor reports that choice. **Plot edges** shapes planting
beds, working aprons around existing cargo bays, and seating pockets attached
to staff walks. A seating pocket continues the walk’s paver courses and keeps
a 1.4 m entrance clear beside its bench. A bare open yard keeps
its selected floor finish across the clear working area.
The chamfered quay and recessed dock are additional design studies. The
Stoa presets retain their surveyed footprints.

The JSON exports meter-based decal placements under `decals`. Storage corner
marks, diagonal safety striping, power sockets and bridge grating use named
vector assets. Each standalone SVG contains one definition per used tile or
symbol. Bay extent, rotation, paint placement and numbering are instance data.
The port studies also fit handling aisles, stock or number vacant slots, and
place drain and access covers on the open pad's slab joints.

Run `node tools/plaza-generator/surface-studies.mjs` to regenerate the six
clickable examples in `generated/plaza-generator/industrial-variants.html`
and its side-by-side PNG. Its first three cards use the same North Forecourt
gates and scale. The chamfered quay's AI comparison is part of `compare.mjs`.
Use `node tools/plaza-generator/surface-studies.mjs --truck-courts` for the
three terminal layouts and the side-by-side offloading reference in
`generated/plaza-generator/truck-courts.html`.

The SVG importer accepts one untransformed rectangle, polygon, or closed path
directly under the SVG element. Export the outline with numeric coordinates.
Use a polygon to preserve sharp vertices exactly. Curved paths are sampled and
simplified for routing and drawing, so very small irregularities can be lost.
Routing works within a bounded grid. Very narrow passages can require reducing
the width or moving an entrance.

## Layout rules

Interior layouts align to a long frontage. The grid groups some adjacent
cells, while irregular gardens partition the site by seeded Voronoi cells.
The fitter subtracts the walk area and sets opposing plots back to leave
paved aisles. It rounds narrow tips and fits simple shapes inside awkward
remainders. Planks and table groups share a local axis. Level Builder's
**Fit plaza** writes this fitted geometry into the level. A plain AML
`<floor>` uses the native generator's own grove and verge modules.

The studies draw on the [Floirac tree grid](https://www.baseland.fr/projets/floirac-zac-des-quais/),
[Brunnsparken's planted gathering areas](https://www.arkitekt.se/landskapsarkitektur/brunnsparken/)
and [Kaunas's curving islands](https://www.baunetzwissen.de/beton/objekte/oeffentlicher-raum/platz-der-einheit-in-kaunas-7418523).
The [Port of Mobile terminal](https://www.dcvelocity.com/articles/54666-apm-terminals-to-add-capacity-at-port-of-mobile)
informed parallel cargo rows with service aisles. Warehouse positions face
the lane. A fitted aisle does not establish vehicle turning clearance.

The edge garden layout reserves a connected gathering court beside the main walk. It tests where a seating
terrace and a path can both fit, then scores compatible combinations in a
bounded beam search. The score favors short connections and distinct areas
served on both sides of the promenade. Trees, shrubs and furniture fit within
their assigned room. [Merrell et al. on scoring layout alternatives](https://cs.stanford.edu/people/eschkufz/docs/siggraph_11.pdf) · [NYC DOT on plaza plantings](https://www.nycstreetdesign.info/index.php/landscape/plaza-plantings)

Both themes try to meet the boundary squarely at entrances and use checked
circular fillets where there is room to round a turn. The bounded grid finds a fallback
when an aligned route cannot fit. Yard bays favor straight frontage and
separate zones along the route. [Wybrow et al. on orthogonal connector routing](https://users.monash.edu/~mwybrow/papers/wybrow-gd-2009.pdf)

## Reviewing a drawing against a concept

Run `node tools/plaza-generator/compare.mjs` with the study references in
`generated/plaza-generator/concepts/`. It rebuilds the offline editor, renders
the default seed through the editor controls, and writes paired PNGs under
`generated/plaza-generator/redesign/`. To compare an individual pair, run
`node tools/plaza-generator/compare.mjs reference.png plan.png comparison.png`.

Review the joined image with the concept on the left and the generated site on
the right. The script frames the dark-green parcel outlines at comparable
display sizes and preserves each drawing's aspect ratio. Check whole modules
at thresholds, the phase of joints across open courts, tangent curves at
curbs, and the full footprint of every seat near a walking band.

`node tools/plaza-generator/stoa-sheets.mjs` builds a common-scale contact
sheet for each theme with individual SVG and JSON exports under
`generated/plaza-generator/stoa-samples/`. The annotated HTML sheets link
to each export. To compare the dining, garden and refrigerated-container references
for the West Court, run `node tools/plaza-generator/variant-board.mjs`. It
aligns the two gate markers and preserves the proportions of each illustration.
Run `node tools/plaza-generator/industrial-catalog.mjs` to assemble the four
port blueprint references. The offline gallery links each reference to the
matching generator preset.

## Stoa study footprints

The presets trace floor brushes in
`../levelspec/projects/klali-stoa-modern-industrial/scene.aml`. Each study
uses the surveyed plan dimensions in meters. The generator treats the floor
as a flat design surface and omits interior walls, existing props, railings
and changes in height. West court, East court and Terrace and bridge use
study entrances.

| Study | Source footprint |
| --- | --- |
| West court | 12 × 18 m court and 9 × 4 m connector, brushes 5 and 3 |
| East court | 12 × 40 m court, brush 6 |
| Terrace and bridge | 8 × 24 m terrace and 16 × 3 m bridge, brushes 66 and 65 |
| North forecourt | 62 × 22 m overall, 998 m². Union of north apron 156, central approach 157, stair landing 158 and side landing 159. |
| Lower hall crossing | 38 × 18 m overall, 404 m². Union of central floor 0–1 and ground passages 2–4. Brush 4 overlaps floor 1 by 1 m. |
| Upper arcade | 41 × 24 m overall, 504 m². Union of the hall, west landing, bridge and terrace, brushes 63–66, at elevation +3.5 m. |
| Upper hall floor | 14 × 18 m, 252 m². Brush 63 at elevation +3.5 m, shown as an open floor by default. |

The three compound footprints use the following gate centers in **source AML
XY meters**. The SVG reverses Y for display. JSON export measures each
position from the lower-left of the parcel.

| Study | Gate A | Gate B |
| --- | --- | --- |
| North forecourt | (−25, 13), center of the 12 m stair top at brushes 192/158 | (0, 9), midway between ground hall jambs 385/386 |
| Lower hall crossing | (−19, 0), west passage at the top of stair 38 | (19, 0), east court seam between brushes 4/6 |
| Upper arcade | (−2.625, 9), center of the north balcony opening between jambs 390/391 | (29, 12), center of the 4 m terrace stair at brush 376 |

## Whole Stoa floor atlas

The modern-industrial Stoa project in the sibling LevelSpec checkout can generate a connected floor study from the original 64 × 64 m brush survey. Run this from the SuperSpec checkout with the generator dependencies installed.

```powershell
node ../levelspec/projects/klali-stoa-modern-industrial/floor-atlas.mjs generated/plaza-generator/stoa-atlas 17
```

Open `generated/plaza-generator/stoa-atlas/index.html` to switch between the composite, sunken court, street and upper deck. The circulation overlay shows the proposed walking lines, and **Survey only** reveals the supporting geometry. The folder also contains a vector drawing for each view, a route sheet and a registered survey comparison. The integer seed varies the fitted detailing. To add a side-by-side forecourt art study, pass the path to the existing `concepts/port-freight-apron.png` as the last argument. This atlas is a 2D map study.

The street plan fits a continuous service lane through both forecourts and the east colonnade. Cargo placement and edge striping use the same widened pavement boundary. To compare a revision with both the port concept and a prior result, pass the concept PNG followed by the earlier `street.svg`. The generator writes the three views to `road-revision.png`.

The atlas command accepts `--before-paving PATH_TO_PREVIOUS_STREET_SVG` alongside the freight reference PNG for a registered paving comparison. Pass `--freight-study PATH_TO_CONCEPT_PNG` to compare a full-map AI interpretation with the generated composite. Adding `--previous-freight-study PATH_TO_EARLIER_CONCEPT_PNG` produces a full-site before-and-after sheet.

The atlas also writes `parcels.json`. Use **Import SVG / JSON** in the editor
and select a surveyed piece from the site menu. The Stoa handoff splits 23 floor
brushes into 12 pieces across three elevations. Each piece opens as an independent
outline at its surveyed size. Generate a treatment for that piece and download
its plan JSON to retain its placement. Adding the placement to a local vertex
recovers its AML world position. A common paving origin keeps matching courses
aligned across a seam. Shared floor edges record contact at the same elevation.
Doorways, stairs and freight circulation are visible in the assembled atlas.

### Export a connected parcel map

Pass a metric parcel manifest to the parcel exporter to generate one AML
document for the whole map.

```powershell
node tools/plaza-generator/export-parcels.mjs parcels.json generated/site.aml
superspec glb generated/site.aml --textures png > generated/site.glb
```

Add a `roads` list to the manifest. Each entry has an `elevation` in metres
matching parcel placement Z, a `width` between 2 and 12 metres, and one
`centerline` given as a list of world XY points. Use the fitted road from a
survey or a procedural layout. The centerline runs from the first outer
boundary to the last outer boundary and crosses each receiving floor once.
The exporter finds the shared gates, supplies the curve samples needed to cut
both curbs, and writes the results in each floor's local frame. Internal
paint continues through the seam. Floors at other elevations keep their own
layout. A gap, an overlap, or a run along a parcel edge produces an error
before export.

Set `program`, `density`, `seed`, and `paving` on a parcel to choose its
construction profile. `paving: "quay-stripe"` uses the shared paving datum.
`keepClear` accepts pairs of local XY corners for reserved rectangles. Parcels
without a road use open circulation.

## Construction handoff

The browser generates a version 1 JSON plan before drawing the SVG. Boundary
and region rings omit a repeated closing vertex. Coordinates are in meters
from the lower-left bound of the site, on the right-handed XY ground plane with
Z up. Headings are in radians counterclockwise from +X. The route clearance follows a
round-join, round-cap stroke clipped to the boundary at the entrances. The
physical adapter converts regions and props to AML surfaces and placements.
The walking slab retains continuous collision beneath fitted finishes.
Check navigation in the full level after adding surrounding structures.

In open-area exports, `parameters.circulation` is `open`, `route` and
`perimeter` are null, and `entrances` and `markings` are empty. The parcel
outline still defines the paved area in meters.

With one or at least three garden entrances, `walks` gives the individual
centerlines in entrance order and the `garden-path` region gives the joined
surface. `route` is reserved for a paired crossing. A lawn is a flush
`lawn` region and a `timber-deck` carries its local board pattern.

Each planting region exports its curb width in meters and the runs of polygon
vertex indices on its exposed faces. Raised planters use a 0.18 m curb and
narrow groundcover strips use 0.045 m flush edging. The 0.22 m perimeter
section opens at the gates. The dark ink outside the site is a drawing convention.
Tree footprints describe the planted ground area. The mature crown is drawn
using the exported `crownDiameter` in meters.

Run `npm run test:full -- plaza-generator` to verify the generator and the
browser's import, entrance controls, failure recovery, and downloads.
