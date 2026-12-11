# External Stair Block kit

The fixed `@standard/tokyo-office/external-stair-block.geometry.json` supplies
the construction reference. The modular version keeps independent ground
entry, stair approach, facade, external switchbacks, ductwork, roof deck and
detachable plant. All dimensions are in metres. The street is toward local −Y.

| Part group | Placement datum |
| --- | --- |
| Ground base, wall returns, rear entry, service panel, riser base | Building origin |
| Ground stair approach and turn infill | Building origin and 9.53 m east. Both banks share one approach. Separate infills fit the west masonry and east open return |
| Side and rear envelope, front piers, jacket course | Z = 3.02 + 4.25 × course index |
| Switchback and landing | Z = 4.25 × course index. Start landing at local 0.44 m |
| Slim riser continuation | Z = 11.52 + 4.25 × continuation index |
| Roof closure | Final stair course rises 4.51 m. Deck surface is Z = 4.95 + 4.25 × course count |
| Roof chiller | Lower southwest seat at [−6.46, −3.97] or the second seat at [−6.46, −0.53], on the finished deck |

The grade stair uses an 11-riser section and a separate landing. The roof
flight uses 12 risers over the same run. The roof guard bends around the
riser bay so both exit plates connect directly to the main walkable deck.
Boots, horizontal sleeve joints and roof elbows are separate from the repeated
jacket course. LODs simplify round and welded details while keeping the
stairs, roof guard, rail mounts and steps at the same datums.

The canonical source is `@standard/external-stair-block.prefab.json`.
See the [three-variant fixture](../../../fixtures/external-stair/variants.aml)
for fitted stock, cross-kit chiller replacement and an authored Y2K lobby.
