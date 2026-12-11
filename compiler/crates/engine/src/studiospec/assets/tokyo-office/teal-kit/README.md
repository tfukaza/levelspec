# Teal Tower kit

The curtain wall follows the tower’s two curved wings in flat glazing bays. Glazing and pressure covers retain their construction dimensions when the guide bends. The visual kit leaves collision and openings under AML control.

| Catalog item | Role | Placement |
| --- | --- | --- |
| `curtain-wall.geometry.json` | Path-aware facade, with a single complete bay in Item Studio | Local Z starts at the foot of the first course |
| `curtain-wall-bay.geometry.json` | One vision, crown, or clear lobby bay. Opaque upper vision glass shades in a quiet office, a lit office, or a lowered blind. | Origin on the glass plane at the first mullion. Local +X follows the chord and local −Y faces out. |
| `pressure-cap.geometry.json` | Single folded cover for the end of an open run or for a shared corner | On the glass plane, with local +X across the cover. At a corner use the chord tangent bisector and omit the next bay’s start cover. |
| `podium.geometry.json` | Reference entrance and street-level finishes, with a removable stock planter | Same building-local datum as the Teal Tower reference |
| `envelope-course.geometry.json` | Continuous shoulder, crown band, or coping shell from a CCW plan | Local XY coordinates follow the `points` control. Local Z starts at the bottom of the course. |
| `building-block.geometry.json` | Paneled roof penthouse and solid link pieces | Minimum corner. `width`, `depth`, and `height` are meters. |
| `channel-ledge.geometry.json` | Repeated folded slab edge on the recessed link | Origin at the minimum corner of the 4 × 2.5 × 0.23 m ledge |

Seat the glass behind the shared cover at each joint. Use the existing `width` and `height` controls for closure pieces and use the 1.53 × 3.72 m standard bay wherever it fits. The near rendition shows the folded cover. The distant rendition keeps the glass and joint locations and simplifies the cover section. Upper glass shades in office variation while keeping its filtered sky reflection. Clear lobby glass shows the actual AML interior.

The supporting courses and service blocks use a 3.00 × 2.40 m repeating cladding tile. It keeps the 1.50 × 1.20 m panel grid at the same physical scale on the short bands and the full-height link. Those surfaces catch light on their modeled edges.
