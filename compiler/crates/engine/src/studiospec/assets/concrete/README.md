# Standard concrete items

| Item | Default dimensions in meters | Local anchor | Collision |
| --- | --- | --- | --- |
| [`@standard/concrete/wall-panel.geometry.json`](wall-panel.geometry.json) | 2.4 wide × 0.18 thick × 2.7 high | Bottom-left corner of the front face. Width runs along +X and the front faces −Y. | Rectangular bounds |
| [`@standard/concrete/slab.geometry.json`](slab.geometry.json) | 2.4 wide × 2.4 deep × 0.16 thick | Near-left corner at the top datum. The slab extends in +X and +Y and below the datum. | Rectangular bounds |
| [`@standard/concrete/circular-pillar.geometry.json`](circular-pillar.geometry.json) | 0.42 radius × 3.3 high | Center of the foot. The shaft rises in +Z. | Mesh |
| [`@standard/concrete/curved-wall.geometry.json`](curved-wall.geometry.json) | 1.30 inner radius × 0.20 thick × 3.3 high, 90° turn | Foot of the inner face at the start of the curve. It leaves along +X and turns toward +Y. | Mesh |

Geometry controls include pillar radius and height, and curved-wall radius,
thickness, height and sweep. The curved items also expose their segment counts.
The pillar measures its polygonal perimeter and height in meters. The curved
wall measures the inside and outside faces along their own chords and maps the
horizontal faces and ends in planar meters. Both items let the material read
those UV coordinates directly.
The `concrete` slot covers the panel or slab. The curved items expose separate
`curved-concrete` and `end-concrete` slots. The `finish` choice selects an
authored photographic or painterly finish. Wall panels expose `left-foot`,
`right-foot`, and `top-center`. Slabs expose `top-center`.
