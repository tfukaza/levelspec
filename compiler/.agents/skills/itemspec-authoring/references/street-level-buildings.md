# Street-level building review

Use the [3D Modeling Harness](https://github.com/tfukaza/3d-modeling-harness) for reference provenance and independent review. Apply its comparison workflow to the editable ItemSpec or BuildingSpec and the actual target renderer. Mark which parts of the design come from photographs and which resolve occluded areas.

1. **Check fit from the sidewalk.** Capture the front and both walk-up directions at the game camera height. Check the grade under plinths, steps, doors, risers and landings. Look along jambs, storefront returns, canopy supports and glass edges for gaps, intersecting geometry and coplanar flicker. Use a clay view or cut section to confirm suspicious dark lines. Check visual fit, collision and any playable interior opening separately.
2. **Sketch the unclear join.** Use a dimensioned plan and one section for an uncertain vestibule, stair, shopfront or service entrance. Draw the paving and threshold, jambs and glazing, column or pipe offset, canopy/header support, and the first wall, floor and ceiling visible beyond the glass. Mark exterior and interior and show the clear approach or door travel. Add only the schematic views that resolve a real ambiguity.
3. **Verify material and distance together.** Assign construction roles explicitly to glazing, mullions, cladding, coping, concrete or stone and slip surfaces. Use physical repeat, restrained glass variation, and real edge thickness where it shows. Check a storefront detail and a large facade receiver straight on and at a grazing angle. Walk the near, far and return views in the shipped tier. Use the texture-density checks in `docs/LOD.md` to trace any softness to its source. Preserve construction joints and silhouette as curves and finishes simplify.

Save the diagnostic camera and any useful schematic with the review renders. Note occluded surfaces, inferred construction, and the renderer and detail settings that were checked.

## Corners, panels, and pilasters

The modeler identifies the assembly and looks up a matching built detail or manufacturer's section before revising an ambiguous edge. Give the visible return to one part, keep intentional joints backed, and check aligned facade and slab datums. Make a brief plan or section where two panels or a pilaster and its infill meet. Distinguish a continuous wrap from a deliberate movement or sealant joint.

For a one-piece surround or cast planter, generate or import the connected profile as one reusable ItemSpec part. For variable sizes, regenerate the connected profile from the opening or basin dimensions while preserving wall thickness, edge radii and mounting details that are fixed by construction. For static imports, use authored size variants or verify that a placement transform preserves those dimensions. Keep glazing, a separate sill, gaskets, operable leaves and hardware at their real interfaces. Check the evaluated mesh and a close grazing view for artificial seams, doubled bevels and hidden caps. Verify the opening and attachment after resizing or changing the active geometry level.

For a substantial building, assign a source-first independent junction reviewer. Check both sides of the corner and one grazing view for exposed backing, through-gaps, doubled or misaligned panels, abrupt seam changes and floating supports. Compare the changed junction and a representative repeat in the assembled ItemSpec. See the [construction review workflow in the 3D Modeling Harness](https://github.com/tfukaza/3d-modeling-harness).

For exterior stairs, section the first tread, landing bearing and nearby plinth through finished pavement grade. Carry the step or landing onto a credible support and keep any exposed bottom joint backed. Follow the path from the sidewalk through the first tread and turn. Dimension the clear width between post bases, rail returns and adjacent obstacles. Compare both rails as one installed assembly, including their profiles, rake, finish and terminations. Check round grips in a close lit view and refine both the section and bend subdivisions where facets show. Keep the centerline and mount positions consistent between distance variants. Check the walking collision in the composed level as well as the visible stair.

For Standard Tokyo circulation, start with the [catalog stair](../../../../docs/AML.md#tokyo-catalog-stairs). Fit grade, tread stations, turn landing, and arrival before selecting the body and finish. Cast a continuous shell where the section calls for concrete. Seat thin wearing courses and metal nosings inside the finished profile. Place joints on the wearing course and keep the backing visible only where the section calls for it. Check physical support under an open flight and headroom where spiral turns overlap. Preserve handrail seats and tread heights when simplifying round profiles for distance. If the project already has surveyed collision, compare its walks before replacing the visible stair and preserve the measured offsets between those layers.

For a wall louver, inspect the reveal, blade section and backing from a grazing view. Model the slope and return of the blades, the side seats, and the sill or flashing of the specified louver type. Let the gaps read at close range with credible depth behind them. Check that a separate duct, screen or wall receiver sits behind the visible opening.

Give an intentional panel joint a visible recess or gasket and one readable panel shoulder. Where the style calls for a wider or darker seam, keep its backing and continue its datum around corners. Check the deepest grazing view for light leaks. A rain leader or exposed conduit needs supports and visible terminations at its inlet, wall penetration, cleanout or drain. Seat wall hardware in its backing or opening and keep it clear of door swing and the approach.

Use [embedded fittings and surface markings](#embedded-fittings-and-surface-markings) when a fitting is set into paving or a wall.

## Embedded fittings and surface markings

Author the recess in the ItemSpec or BuildingSpec receiver that owns the paving
or wall. Derive its opening, seat and fitting placement from the same local
datums and dimensions. A flush drain needs a grate and frame seated at finished
grade, a channel with visible depth below, and connected paving at its edges.
A recessed wall fitting needs a real opening with a reveal and the appropriate
fixing, ledge or backing. Use the attachment datum when the fitting is a
separate item. Verify the nominal and a resized repeat with the same rule.

Use a receiver material layer or a decal with the supported depth treatment
for paint, weathering and applied graphics. For a flush inlay, use a common
surface and material boundary where the design calls for a finish change.
When the construction calls for an insert in a seat, model the recess and
bring the insert's exposed face to the adjacent finish level. Check the
export for coincident faces, flicker and decal lift.

Inspect a cut section and the same assembly in the delivered renderer at eye
height and at a grazing angle. Verify the frame and transition elevations,
bearing and first visible backing. Exercise the near and far renditions so a
simpler fitting retains the required opening, grade and silhouette. Check
canonical collision separately for the intended walking surface and playable
openings.

## Glazing and visible interiors

At walking height, model the visible room behind important doors and windows, including the floor, ceiling, side returns, first partitions and recognizable furnishings at believable depths. Give the room an actual opening and clear glazing. Check front and grazing views in the assembled StudioSpec with baked lighting and reflections active. If the room is obscured, check the pane's exported alpha mode and trace the first opaque hit in section from a clear sidewalk camera. Confirm light reaches the room and the delivered pane still reflects the adjacent street at grazing angles. Verify playable collision separately when the room is traversable.

Where people could mistake a clear pane for an opening, place the reference's safety markings on the pane. Set the heights from the finished floor or approach and leave clearance at mullions, gaskets, and handles. Use matte dots or bands with the unmarked field remaining clear. Inspect line continuity, transparency and glare in the baked view. Keep the markings on the relevant pane at the distances where pedestrians need to read it.

For upper-storey glazing, match pane and floor divisions to the reference at the intended view distance. On a unitized curtain wall, align vision and spandrel glass to the documented exterior plane. Align the mullion and transom grid across bays and preserve its actual assembly joints. Put room variation behind those units and check the glass and frame alignment at a return. Use shallow room geometry or camera-responsive interior mapping when the target renderer supports it. Use a stable distribution of lights, shades and room layouts across bays. Keep frame rhythm and quiet occupancy variation in the portable fallback and verify the distance transition with camera motion. See the [interior guidance in the 3D Modeling Harness](https://github.com/tfukaza/3d-modeling-harness) and the shared LOD directives in `docs/LOD.md`.

## Painterly polish in StudioSpec

Use **Painterly street-level polish** in the 3D Modeling Harness skill's
`references/building-frontages.md` after the construction review. Align the
glazed opening in the ItemSpec shell with the modeled first-floor room and
the window grid above. Put weathering on the relevant receiver or finish
layer and verify it survives the ordinary StudioSpec bake and export.

For MaterialSpec, tune the concrete edge controls on the building's binding,
check the sheen at the actual gameplay distance, and compare direct and bounced
lighting. For specular materials, check both the local reflection probe and
the filtered environment fallback. Compare matching frontal and oblique views
in the published baked StudioSpec scene.

Give concrete, metal and glazing the edge response appropriate to each finish.
Check a narrow physical gleam at walking distance and its screen-space width
from across the street. Paint a subtle shoulder along an appropriate panel
seam when the reference needs more separation. Keep the streaks and chips
local to believable causes such as a sill end, wet plinth joint, or exposed
arris. Use a patchy receiver layer or a flush decal for shallow wear, and
model a recess where material loss changes the silhouette or near-view depth.
Inspect these details under both sun and shadow so the building still reads
as maintained.

Trace upper-surface grime to a real source such as a drip lip, coping seam,
roof hatch or equipment foot. Put the overlay on the receiving soffit, fascia,
roof membrane or wall. For rotated parts, verify the transformed anchor and
normal in the asset's common frame. Compare the baked stain with a nearby
clean area under matched lighting.

For a landing or coping that turns a corner, compare the same span on the two
exposed faces before an adjoining part covers the return. Measure the bevel and
baked edge mask in metres, then compare each highlight against the stone beside
it at the same camera. When the profiles match but one edge reads wider, tune
the directional sheen on that finish and check the matched front and walk-up
views again.

For stippled walls and noisy metal, render a matched diagnostic with direct
shadows disabled, then restore them for delivery. Trace a shadow fault to the
cast filter, local chart density, or actual blocking geometry. A narrow trim
course may need a finer lightmap than the surrounding tower. On specular
surfaces, keep broad, shallow relief and review the normal map and filtered
capture separately. Use soft tonal bands where a painterly reflection needs
clearer value steps. Compare a flat face, its edge, and a distant repeat.

For a full building polish, scope each independent review round to one assembly
on one building. Rotate through structure, walking-height fit and lit delivery
across the rounds. Ask for structural and clearance findings before finish
notes. Record the part, view and visible consequence, fix the findings and
have the reviewer recheck the same camera and one representative repeat when
a shared part or rule changed.
