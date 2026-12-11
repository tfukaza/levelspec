# Stoa 08 double-deck tram

The [ItemSpec entry](../../assets/items/tram/stoa-08.item.json) selects the full-detail tram in its boarding or travel pose through `doorPose`. The two static scenes share their mesh and material buffers. The modeling source also exports an animated GLB with four moving door leaves.

## Rebuild

From the repository root, use Blender 4.5 to generate the editable master and animated GLB. Publishing the two static poses uses Node and the repository's installed packages to encode the exterior paint.

```powershell
$tramScripts = "crates/engine/src/worldspec/themes/stoa/archive/tram"
$tramItems = "crates/engine/src/worldspec/themes/stoa/assets/items/tram"
$tramOut = Join-Path $PWD "generated/stoa-tram-ultra"
$blenderDir = "C:/Program Files/Blender Foundation/Blender 4.5"
& "$blenderDir/blender.exe" --background --python-exit-code 1 --python "$tramScripts/build_tram.py" -- --output "$tramOut" --no-render
& "$blenderDir/4.5/python/bin/python.exe" "$tramScripts/item_poses.py" "$tramOut/stoa-08-ultra.glb" "$tramItems/stoa-08-ultra.glb"
```

## Visual references

The pressed body, roof fittings and nickel trim use the industrial connector's broad painted-sky reflections. The Blender export and ItemSpec companion carry the material settings. After compiling a static pose for game delivery, pass the companion and compiled GLB buffers to `publishTramFinish` to restore the settings on their source primitives. Standard glTF viewers show the folded-edge normals, roughness and pigment in the PBR maps. [Game finish publisher](publish-finish.mjs) · [Industrial connector reference](../../../sci_fi_industrial/authoring/connector-finish.mjs)

In a Three.js actor loader, place the tram in the scene and call `createTramReflections(tram, scene, renderer, size)` once. Call the returned `update()` before the main view each frame and `dispose()` when removing the tram. The probe captures six local views at window height with the car hidden. The GPU samples a softened mip level and averages the lowest-variance color sector before roughness prefiltering. Both decks share the result. The staged game uses 128-pixel faces on Medium and 64 on Low and Very Low. [Runtime reflection probe and shadow tint](tram-reflections.mjs)

The side glazing adapts the Kowloon kit's stepped window reveals and sloping sills. Fourteen fixed bays have recessed seals and drained sills. Two diagonally opposite upper bays include a closed hopper with an interior paddle latch. [Window geometry](../../archive/tram/window_details.py) · [Kowloon sash reference](../../../kowloon/assets/items/windows/hosted-window-sash.item.json)

The smoked glass uses a 256-pixel square normal map representing a 3.28 × 2.72 m sheet. Its UVs follow the arc length of the cab windows and travel with the sliding door leaves. Low-frequency roller waves bend the reflected skyline. The pressed exterior uses its existing service normal atlas for broader panel buckling and localized shallow creases. [Glass normal synthesis](../../archive/tram/finishes.py) · [Pressed sheet relief](../../archive/tram/service_wear.py)

The service-wear atlas locates wheel spray at the bogies, short rain trails beneath drains, and polished contact areas on straps and thresholds. Street-level door leaves have more abrasion than the terrace leaves. The ItemSpec companion uses the city publisher's UASTC color profile for this atlas to keep runoff and enamel gradients visible in close-up. [Wear masks and UV mapping](../../archive/tram/service_wear.py) · [Paint encoder](../../archive/tram/encode-service-paint.mjs)

The saloon concept supplied the ferry-and-rooftop upholstery motif, cream identification patch and olive canvas finish. The first-aid pouch uses the local mesh from Tripo's text-to-model task `34eabe4a-51b7-4679-b786-78c257257f75` with Blender-authored fittings, placement, and surface finishes. Rebuilding the tram uses the saved mesh and requires no generation credits. [Passenger seat geometry](../../archive/tram/seats.py) · [Cab safety equipment](../../archive/tram/safety_equipment.py)

The sheet-metal cab desk has a folded front lip. The roof intake uses sloped louvres over a recessed plenum. On the bogie, the inspection lid, gasket and six fasteners sit on a profiled bearing housing. Clay and evaluated-mesh views are part of the [3D modeling harness](https://github.com/tfukaza/3d-modeling-harness) review.

The hardware finishes use the brushed-metal images from the industrial power connector and the oxide sample from the Kowloon rusted-steel study. The brushed finish wraps around cylindrical fittings. Cast iron exposes rough oxide patches, and a machined annulus follows the centre of each brake disc. The timber uses physical board dimensions from the shop atlas. [Industrial connector finish](../../../sci_fi_industrial/authoring/connector-finish.mjs) · [Hardware texture sources](../../archive/tram/hardware_finishes.py) · [Tram UV mapping](../../archive/tram/finishes.py)

- Hong Kong Tramways documents its enclosed double-deck bodies, changes to upper-deck seating and stair widths, and the fare box beside the driver. The photographs of car 120 show the aisle, passenger seats, glazing and handholds at saloon height. [Fleet history](https://www.hktramways.com/en/our-story/) · [Lower saloon](https://commons.wikimedia.org/wiki/File:Lower_deck_interior_of_HK_Tramways_120_(20181020135926).jpg) · [Upper saloon](https://commons.wikimedia.org/wiki/File:Upper_deck_interior_of_HK_Tramways_120_(20181020135915).jpg)
- The Signature Tram's metal body and LED lighting informed the modern finishes. Stoa's tunnel height and two platform levels determine the dimensions, collector clearance and boarding arrangement. [Hong Kong Tramways fleet description](https://www.hktramways.com/en/about-hong-kong-tramways)
- Contemporary light-rail equipment informed the plug doors, brake discs and calipers, and roof collector with a replaceable contact strip. These are design references for Stoa's fictional car. [Knorr-Bremse light-rail equipment](https://rail.knorr-bremse.com/en/us/portfolio/vehicle-types/light-rail-vehicles/) · [Schunk light-rail collectors](https://www.schunk-group.com/transit-systems/en/applications/light-rail)
