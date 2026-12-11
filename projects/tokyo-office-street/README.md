# Tokyo office sidewalk

The sidewalk pass extends the Tokyo office Iteration 8 Studio project. Its
crossing connects two curb ramps with yellow molded warning and guidance tiles.
The Silver Slab and Banded Corner entrances use the same 300 mm catalog tile.
Stainless posts flank the crossing, and two round cast-iron covers sit in
paving recesses. Worn thermoplastic on the zebra stripes and lane dashes lets
asphalt show through the paint.

From the sibling SuperSpec checkout, stage the pass into a separate Studio
folder and build its lighting and visual tiers.

```powershell
node ../levelspec/projects/tokyo-office-street/stage-sidewalk.mjs `
  generated/tokyo-office-review/Tokyo-Office-Iteration-8-Final `
  generated/tokyo-office-review/Tokyo-Office-Sidewalk
npm run lighting:publish -- generated/tokyo-office-review/Tokyo-Office-Sidewalk/project.studio.json --ultra
```

Open the staged `project.studio.json` in World Studio. The saved sidewalk views
cover the walking approach, crossing, and insets. The Silver and Banded views
show the warning strips alongside their entrance drains and glazing dots.

Dots indicate a warning, and bars run in the direction of travel. The crossing
placement is an authored interpretation of these details for the office scene.
[Tokyo tactile paving guide](https://kokoro.metro.tokyo.lg.jp/barrierfree/block.html)
· [MLIT road design guide](https://www.mlit.go.jp/road/road/traffic/bf/kijun/pdf/02-7.pdf#page=17)

## Pocket park

The companion park has an open approach between a pair of cast-concrete planters.
Dark steel guards protect the inner planting edges, and timber benches and a
steel bin serve the seating court. The reusable Kurume azalea plants at soil grade
in the beds or on the planter’s defined planting attachment. The neighboring
Screened Service building provides the Tokyo office context.

```powershell
node ../levelspec/projects/tokyo-office-street/stage-pocket-park.mjs generated/tokyo-pocket-park
npm run lighting:publish -- generated/tokyo-pocket-park/project.studio.json --ultra
```

Open the generated `project.studio.json` in World Studio. The AML owns the path,
beds and planting. `pocket-park.items.json` places reusable catalog items. The
saved cameras cover the walk-up, seating court, planters and planted edges.

The path and seating layout draws on Tokyo's neighborhood greenways. The
azalea beds use the spring colors in the Rikugien photographs. The arrangement
is authored for the office scene. [Shibuya Greenway](https://www.city.shibuya.tokyo.jp/kankyo/sasazuka/tamagawa/tamagawajosui_saiseibi.html)
· [Rikugien azaleas](https://www.tokyo-park.or.jp/park/rikugien/news/2022/50220.html)
