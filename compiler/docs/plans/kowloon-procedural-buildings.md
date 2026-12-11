# Procedural Kowloon buildings in Stoa

1. **Connect the lot to the generator.** A `<city><building>` lot supplies its footprint and placement. Kowloon resolves omitted finish, height, architectural family, upper-floor projections, shopfronts, frontage and balconies from a stable seed and uses the shipped ItemSpec kit. Keep explicitly selected reference buildings and existing author overrides. Expose street sides, corners and balcony choices by floor or bay. Infer fronts from authored roads where available. Use the same building plan for AML import, native builds and material baking.
2. **Build and review Ultra in Stoa.** Compare the same views against the supplied tram image and shipped corner reference. Add floor lines, recessed openings, credible overhang soffits, varied window spans and sash divisions, cage grilles, hoods, pipes, balcony supports, decals and receiver-driven weathering. Keep curved balconies and selective second-storey projections. Take cues from Hong Kong street references. Review both tram and sidewalk screenshots before cutting detail. Open Stoa AML with its companions in WorldSpec and stage the candidate in Klali. Check companion requests, repeat builds, reference buildings and collision/navigation. Keep the distribution pin unchanged until review.
3. **Overhaul graphics tiers and emit LODs automatically.** Relabel current Medium as High, current Low as Medium, and current Very Low as Low. Migrate saved selections by their existing meaning. After Ultra is approved, derive Very High, High, Medium and Low from the same seeded building plan. Let parts supply dedicated lower-LOD models or use automatic simplification, according to their silhouette, material and attachment needs. Have the generator and publisher emit the applicable LODs automatically. Update compiler profiles, WorldSpec controls, Klali settings and Stoa artifact routing together. Verify silhouettes, transitions, texture residency, manifest bytes and rendering cost, especially for the cheaper tiers.

Use the [WorldSpec map update workflow](../WORLDSPEC-WORKFLOW.md) for source and delivery checks.

## Phase 2 small props

In the first Ultra candidate, some cage windows hold small plants and laundry, and
some roofs already have aerials. The open verandahs and the frontage above the
tram are the clearest places to make these details visible from below.

### First pass

1. **Potted plant groups.** Put mismatched terracotta pots, rectangular troughs and
   reused tubs by balcony doors and along roof parapets. Pair a tall plant rising
   above the rail with trailing leaves, a smaller pot or a saucer. Reuse the kit's
   rubber plant, pothos and snake plant. [Michael Wolf’s Hong Kong Flora](https://photomichaelwolf.com/hong-kong/hk-flora/) · [Romain Jacquet-Lagrèze’s Concrete Stories](https://www.romainjl.com/concrete-stories)
2. **Laundry and drying hardware.** Use projecting poles on brackets, a folding
   rack on a wide deck or a sagging roof line. Mix bare hardware with a towel
   draped over a rail or a few shirts and sheets on adjacent occupied bays. Reuse
   the existing poles, racks and shaped garments. [Ki Lung Street panorama](https://stefanirvine.squarespace.com/streetline-gallery) · [Kowloon drying poles above traffic](https://gwulo.com/media/52861)
3. **Rooftop aerials.** Rework the existing TV aerial into short and long arrays
   with differing mast heights and headings. Mount some in pairs by a stairhead
   or parapet, with coax drop loops and occasional guy wires. Use a small dish on
   a few roofs. [Apliu Street roof photographs](https://www.dcfever.com/column/read.php?id=2715) · [Concrete Stories](https://www.romainjl.com/concrete-stories)

### Follow-on details

- **Roof utility and storage.** Add a short ladder, tank feed and overflow pipes,
  a coiled hose near pots, or a small corrugated lean-to with a folded tarp and
  weighted corners. Reuse the tank, pipe and hood parts. [Concrete Stories](https://www.romainjl.com/concrete-stories)
- **Window and wall hardware.** Add a few roll-up bamboo blinds or fabric shades,
  projecting hood or sign braces, meter and junction boxes, and short clipped
  conduit that connects to a fixture. Group the busier runs around service bays.
  [Tai Nan Street photo](https://arthistory.hku.hk/HKinTransition/image_detail.php?id=20522) · [Michael Wolf’s Back Door](https://photomichaelwolf.com/hong-kong/back-door/)
- **Doors and shop recesses.** Add small tile number plaques and cage lamps at
  selected entries, stools and stacked crates at shopfronts, and a mop bucket,
  folding handcart or flattened cardboard beside service doors. Keep them clear
  of the walking route. [Mong Kok and Hong Kong service lanes](https://hibberdreports.com/life-in-the-slow-lane-the-unlikely-allure-of-hong-kongs-back-alleys/)

Seed these groups by unit and by usable roof or balcony space. Mix busy and quiet
units on the same facade. Reuse prop meshes and shared materials across building
variants. Review the tram, rounded balcony and east lane views again and add one
roof-level view to check the roof groups.

## Lot controls

Keep the default lot small. Exact controls are for layout decisions an author
needs to repeat. Ranges and omitted choices leave room for variation.

| Authoring need | Current control | Follow-on options |
| --- | --- | --- |
| Fit the source layout | Local footprint and holes, placement and heading, first emitted storey, exact or ranged storey count | Overall height and setback envelope, permitted cantilever reach, clearance over tracks and passages |
| Face the public realm | Inferred or explicit street edges, primary frontage, round or chamfered corner | Per-edge facade role, access or service edge, corner-by-corner treatment |
| Preserve a specific place | Optional seed, facade family, paint, projections and primary shop trade | Allowed families or trades, palettes, occupancy and storefront frontage weights |
| Attach building features | Override balconies by frontage, storey or bay | Storey/bay opening and access requirements, clearance zones, attachment points for authored props |

`start-floor` anchors the numbering and makes the first emitted floor
residential on elevated sections. The placement height remains explicit.
`floors="2-5"` samples an inclusive count from the lot seed.
Resolve any future ranges before meshing so render tiers share the same massing.
