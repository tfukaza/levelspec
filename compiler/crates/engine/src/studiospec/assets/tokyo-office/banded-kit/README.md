# Tokyo Banded Corner kit

The catalog key prefix is `@standard/tokyo-office/banded-kit/`. Open a
`.prefab.json` in StudioSpec to inspect the part. Its `.geometry.json` build
input declares the finish slots and mounting datums. The assembled reference and wider variant use
`@standard/tokyo-office/banded-corner.prefab.json`.

| Assembly | Catalog parts | Fitting rule |
| --- | --- | --- |
| Street plinth | `street-registers`, `street-entry`, `street-vestibule`, `plinth-extension` | The precast entry and the independent vestibule move with the east corner. A 4.08 m infill adds frontage ahead of the entry. The vestibule owns its safety marks and embedded drain and tactile seats. |
| Service and loading | `equipment-plinth`, `equipment-louver`, `loading-plinth`, `loading-shutter`, `west-service-plinth`, `west-service-door` | Intake, closed shutter and service door fit their respective wall openings. The extension uses the same end plane as the backed plinth panels. |
| Ribbon and crown | `upper-ribbon`, `upper-run`, `upper-corner` | A rounded corner covers 0.62 m in both directions. Stock runs are 4.08 m with a 1.36 m glazing grid. Fitted ends preserve the grid and the corner shoulders. The capped ribbon carries the 72 m alternate with printed mullions on the same glass plane. |
| Roof | `roof-membrane`, `roof-access`, `roof-fan`, `roof-services` | The membrane fits the plan with a 0.26 m setback. Equipment mounts on its top. The primary fan's curb seat also fits the Framed Window and Dark Ribbon roof units. |

The reference plinth ends at 4.65 m. The first glazed ribbon starts at 5.25 m,
then repeats every 3.20 m. The upper enclosure and roof follow the final ribbon
without stretching. Stock modules on each face and floor share a draw group
and a distance switch. Fitted ends and corners have their own placements.
The stock lobby behind the closed glazing is a visible
vestibule. An authored podium can supply playable rooms below 4.65 m.

The existing Banded Corner ItemSpec is the visual reference. The new kit reuses
its material recipes and catalog companions. The equipment intake uses folded
blades and a plenum, the loading bollards bear on grouted shoes, and the roof
utility run bears on shoes and enters the penthouse through a sleeve.
