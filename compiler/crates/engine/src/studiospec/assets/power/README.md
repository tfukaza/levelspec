# Industrial power items

The courtyard items use the original socket and plug-body GLBs, including
their origins and placement transforms. These items are render-only and use
the scene's collision proxies where needed.

| Item | Selectable metal slots | Molded rubber slots | Stock accents |
| --- | --- | --- | --- |
| [`courtyard-socket.geometry.json`](courtyard-socket.geometry.json) | Guards, satin hardware and the flared receiver | Charcoal seal | White mounting plate, safety pull, contacts and insulator |
| [`courtyard-plug-body.geometry.json`](courtyard-plug-body.geometry.json) | Cast aluminum, gunmetal and three polished octagons | Compressed gasket, graphite body and fold recess | Slate bracket webs, contact pins and covers |

Use the plug body with a separately authored cable. The jacket starts at
local X = 1.164 m at the stock scale, or 0.79152 m at the Stoa study's scale
of 0.68.

The courtyard items select their street rendition at 8 m and their distant
rendition at 22 m. The GLB scenes share vertex buffers. Street views retain
the socket's lifting jaws and the plug's clamp. Distant views retain the
mounting plate, receiver, housing and cable gland. High and Ultra use the
complete authored assembly at arm's length.

The ordinary `finish` choice binds shared Standard metal recipes.
The rubber uses the [Industrial molded rubber recipe](../../../materialspec/assets/power/molded-rubber.material.ts).
The plug-body source exposes separate material slots for the two clamp octagons
and the armored housing. The Blender bench export tags those three shapes with
aliases of their stock materials.

## Connector source UVs

The [Blender authoring script](../../../../../../archive/kowloon/crates/engine/src/worldspec/themes/sci_fi_industrial/archive/power_connector.py) packs a
primary UV map for each previously unmapped mesh before export. The unwrap runs
on a temporary mesh copy and transfers only the loop UVs. It preserves the stock
positions, normals, triangle order, material slots, transforms, and authored UVs.

Run from the archived industrial study directory with Blender 4.5.3 for the socket and 5.2.2 for the
plug body. The destination can be a scratch directory for comparing the results
before publishing them to `studiospec/assets/power`.

```sh
blender -b --factory-startup --python-exit-code 1 -P archive/power_connector.py -- --asset socket /path/to/scratch
blender -b --factory-startup --python-exit-code 1 -P archive/power_connector.py -- --asset plug-body /path/to/scratch
```

Both exports include `TEXCOORD_0` on every primitive. The new maps cover 11,128
unique socket triangles and 8,080 unique plug-body triangles. The original
authored UVs on 960 socket triangles and 584 plug-body triangles are unchanged.
