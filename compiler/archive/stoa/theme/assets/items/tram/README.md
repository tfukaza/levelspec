# Stoa 08 double-decker tram

Open `stoa-08.item.json` as the Ultra source entry. Its default `doorPose` is
`boarding`. Set it to `travel` for closed doors on both decks. Both poses share
the meshes and PBR materials in one static GLB. The root composes eight parts:
body and glazing, running gear, driver equipment, saloons, stairs, roof equipment,
fixed door operators and movable door leaves. Each child item can also be
inspected on its own. The item declares the two thresholds and the contact shoe as named
attachments in metres, Z up. Its collision intent is visual only.

From this directory, check the native model with SuperSpec Studio.

```sh
superspec-studio inspect stoa-08.item.json
```

The animated gameplay export is the input to
`../../../archive/tram/item_poses.py`. To republish after modeling changes,
pass the animated GLB and `stoa-08-ultra.glb` as the two arguments. The publisher
reads the open and closed translations from the four door tracks. The ItemSpec
importer loads the selected static scene for editing and export.
