use crate::{compile_collision_with_assets, validation::ray_blocked};
use superspec_aml::architecture::parse;

#[path = "../../../tests/support/catalog_asset.rs"]
mod support;

const ROOM_PLAN: &str = r#"
<object id="office" prefab='{"format":"studiospec-prefab","version":1,"root":{"id":"fitted","components":[{"type":"construction.generate","id":"floorplan","config":{"settings":{"input":"building","generator":"framed-floorplan"},"parameters":{"width":15.79,"depth":11.70,"floors":3,"seed":1,"shell":"ground-access"}}}]}}'>
  <interior storey="ground" theme="graphic-pop">
    <room id="lobby" role="lobby" footprint="-6.74 -4.16;3.52 -4.16;3.52 -0.22;-6.74 -0.22"/>
    <room id="commons" role="commons" footprint="-6.74 -0.22;3.52 -0.22;3.52 3.34;-6.74 3.34"/>
    <room id="display" role="commons" footprint="-6.74 3.34;3.52 3.34;3.52 6.13;-6.74 6.13"/>
    <join id="open-display" from="commons" to="display"/>
    <door id="entry" from="exterior" to="lobby" slot="storefront-entry" open="true"/>
    <window id="left-light" from="lobby" to="exterior" slot="storefront-west-sidelight"/>
    <window id="right-light" from="lobby" to="exterior" slot="storefront-east-sidelight"/>
    <door id="commons-entry" from="lobby" to="commons" at="-1.25 -0.22" width="1.35" height="2.20" open="true"/>
    <window id="commons-light" from="lobby" to="commons" at="1.3 -0.22" width="1.30" height="1.10" sill="1.0"/>
  </interior>
</object>"#;

fn expand(
    document: &mut superspec_aml::architecture::Document,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<(), superspec_types::diagnostic::Diagnostic> {
    crate::studiospec::prefabs::expand(document, assets)?;
    super::super::assets::expand(document, assets)
}

fn architecture(plan: &str) -> String {
    format!(r#"<architecture version="1" id="graphic-pop-ground">{plan}</architecture>"#)
}

#[test]
fn generated_room_captures_cover_the_floor_and_glass_after_building_placement() {
    let placed =
        format!(r#"<group id="lot" position="30 40 3" rotation="0 0 90">{ROOM_PLAN}</group>"#);
    let draft = crate::Session::default()
        .compile_draft(&architecture(&placed), 1, &support::catalog_asset, &|| {
            false
        })
        .unwrap();
    let lighting = draft.manifest.lighting.unwrap();
    let captures: Vec<_> = lighting
        .volumes
        .iter()
        .filter(|volume| {
            volume.kind == superspec_types::lighting::VolumeKind::Reflection
                && volume.id != "room-reflection-background"
        })
        .collect();
    assert_eq!(
        captures.len(),
        2,
        "A lobby and the combined meeting area each need one capture."
    );
    assert_ne!(captures[0].id, captures[1].id);
    for point in [
        [-3., 1., 0.371],   // finished room floor
        [1.3, -0.228, 1.5], // lobby-facing partition glass
        [1.3, -0.212, 1.5], // room-facing partition glass
        [-3., -4.76, 1.50], // recessed storefront glass
        [-3., -4.76, 3.60], // storefront transom
    ] {
        let world = [30. - point[1], 40. + point[0], 3. + point[2]];
        assert!(
            captures.iter().any(|volume| {
                (0..3).all(|axis| {
                    (volume.bounds.min[axis] + volume.blend
                        ..=volume.bounds.max[axis] - volume.blend)
                        .contains(&world[axis])
                })
            }),
            "No full-strength reflection at {world:?}."
        );
    }
    let mut document = parse(&architecture(ROOM_PLAN)).unwrap();
    expand(&mut document, &|key| {
        support::catalog_asset(key).map(Into::into)
    })
    .unwrap();
    assert!(document.declarations.values().any(|node| {
        node.kind == "material"
            && node.id.ends_with("/clear-window-glass")
            && node.text("recipe")
                == Some("@standard/tokyo-y2k/blue-glass/vision-glass.material.ts")
    }));
}

#[test]
fn open_doors_fixed_glass_floor_and_rotation_share_the_physical_plan() {
    for rotated in [false, true] {
        let plan = if rotated {
            format!(r#"<group id="lot" position="30 40 3" rotation="0 0 90">{ROOM_PLAN}</group>"#)
        } else {
            ROOM_PLAN.to_owned()
        };
        let scene = compile_collision_with_assets(&architecture(&plan), 1, &|key| {
            Err(format!("Unexpected external asset {key}"))
        })
        .unwrap();
        let transform = |[x, y, z]: [f64; 3]| {
            if rotated {
                [30. - y, 40. + x, 3. + z]
            } else {
                [x, y, z]
            }
        };
        let hit = |a, b| ray_blocked(&scene, transform(a), transform(b));
        assert!(!hit([-1.25, -6., 1.4], [-1.25, -2., 1.4]));
        assert!(!hit([-1.25, -1., 1.4], [-1.25, 0.6, 1.4]));
        assert!(!hit([-1.25, 3., 1.4], [-1.25, 3.65, 1.4]));
        assert!(hit([-4., -6., 1.4], [-4., -2., 1.4]));
        assert!(hit([1.3, -1., 1.6], [1.3, 0.6, 1.6]));
        assert!(hit([-1.25, -4.38, 0.45], [-1.25, -4.38, 0.30]));
    }
}

#[test]
fn changing_a_door_pose_closes_its_actual_aperture() {
    let plan = ROOM_PLAN.replace("open=\"true\"", "open=\"false\"");
    let scene = compile_collision_with_assets(&architecture(&plan), 1, &|key| {
        Err(format!("Unexpected external asset {key}"))
    })
    .unwrap();
    assert!(ray_blocked(&scene, [-1.25, -6., 1.4], [-1.25, -2., 1.4]));
    assert!(ray_blocked(&scene, [-1.25, -1., 1.4], [-1.25, 0.6, 1.4]));
}

#[test]
fn studio_draft_owns_visible_threshold_ceiling_and_fixtures() {
    let scene = crate::Session::default()
        .compile_draft(
            &architecture(ROOM_PLAN),
            1,
            &support::catalog_asset,
            &|| false,
        )
        .unwrap();
    for suffix in [
        "/floor-0",
        "/ceiling-field",
        "/cove-diffuser",
        "/window-glass",
    ] {
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .any(|mesh| { mesh.visible && mesh.object_id.ends_with(suffix) }),
            "Missing visible surface {suffix}."
        );
    }
    let lights = scene.manifest.lighting.unwrap().lights;
    assert!(
        lights
            .iter()
            .filter(|light| light.id.starts_with("fixture-"))
            .count()
            > 15
    );

    // The generated trim follows the installed perimeter. Its installed light
    // contributions use area lobes so they do not project spot cones there.
    let mut document = parse(&architecture(ROOM_PLAN)).unwrap();
    expand(&mut document, &|key| Err(format!("Unknown asset {key}"))).unwrap();
    let washers = document.elements[0].children[0].children[0]
        .children
        .iter()
        .filter(|node| node.id.contains("/cove-wash-"))
        .collect::<Vec<_>>();
    assert!((8..=40).contains(&washers.len()));
    for washer in washers {
        let fixture: superspec_types::lighting::Light =
            serde_json::from_str(washer.text("building-fixture").unwrap()).unwrap();
        assert_eq!(fixture.kind, superspec_types::lighting::LightKind::Area);
        assert!(fixture.intensity > 0. && fixture.aim.unwrap()[2] > 0.);
    }
    let fittings = &document.elements[0].children[0].children[0].children;
    // The six-bay bank has 90 slots, minus nine showcase slots and five doors.
    // The three-column return has 15 slots, minus two doors.
    for (part, cubbies, showcases) in [("casework-bank", 76, 3), ("casework-return", 13, 0)] {
        let parameters = fittings
            .iter()
            .find(|node| node.id.ends_with(&format!("/{part}")))
            .unwrap()
            .text("parameters")
            .unwrap();
        let parameters: serde_json::Value = serde_json::from_str(parameters).unwrap();
        assert_eq!(parameters["flushPlinth"], true);
        let lamps: Vec<_> = fittings
            .iter()
            .filter(|node| {
                node.id.contains(&format!("/{part}-stock-")) && node.id.ends_with("-lava-lamp")
            })
            .collect();
        assert_eq!(
            lamps
                .iter()
                .filter(|lamp| lamp.id.contains("-stock-cubby-"))
                .count(),
            cubbies,
            "Open cubbies in {part}"
        );
        assert_eq!(
            lamps
                .iter()
                .filter(|lamp| lamp.id.contains("-stock-showcase-"))
                .count(),
            showcases,
            "Showcase tiers in {part}"
        );
        assert!(lamps.iter().all(|lamp| lamp.text("src")
            == Some("@standard/tokyo-y2k/furniture/lava-lamp.geometry.json")));
        let colors: Vec<_> = lamps
            .iter()
            .map(|lamp| {
                let parameters: serde_json::Value =
                    serde_json::from_str(lamp.text("parameters").unwrap()).unwrap();
                parameters["palette"].as_str().unwrap().to_owned()
            })
            .collect();
        for group in colors.chunks(16) {
            assert_eq!(
                group
                    .iter()
                    .collect::<std::collections::BTreeSet<_>>()
                    .len(),
                group.len()
            );
        }
        assert!(colors.windows(2).all(|pair| pair[0] != pair[1]));
    }
}

#[test]
fn graphic_pop_showroom_reserves_only_its_mounted_display_tiers() {
    let source = architecture(&ROOM_PLAN.replace(
        "theme=\"graphic-pop\"",
        "theme=\"graphic-pop\" casework-display=\"klali\"",
    ));
    let draft = crate::Session::default()
        .compile_draft(&source, 1, &support::catalog_asset, &|| false)
        .unwrap();
    let ids: std::collections::BTreeSet<_> = draft
        .manifest
        .meshes
        .iter()
        .filter(|mesh| mesh.visible)
        .map(|mesh| mesh.object_id.as_str())
        .collect();
    for model in ["k03", "k09", "k24", "k57", "k86"] {
        let prop = format!("office/interior/commons/casework-bank-showcase-{model}");
        assert!(
            ids.contains(prop.as_str()),
            "Missing mounted display {model}."
        );
        for index in 0..2 {
            assert!(ids.contains(format!("{prop}-spacer-{index}").as_str()));
        }
    }
    let lamps = ids.iter().filter(|id| id.ends_with("-lava-lamp"));
    assert_eq!(lamps.clone().count(), 89);
    assert!(lamps.into_iter().all(|id| id.contains("-cubby-")));
}

#[test]
fn sculpted_white_fits_reception_details_to_the_same_open_plan() {
    let plan = ROOM_PLAN.replace("graphic-pop", "sculpted-white");
    let source = architecture(&plan);
    let scene = crate::Session::default()
        .compile_draft(&source, 1, &support::catalog_asset, &|| false)
        .unwrap();
    let mut document = parse(&source).unwrap();
    expand(&mut document, &|key| Err(format!("Unknown asset {key}"))).unwrap();
    let fittings = &document.elements[0].children[0].children[0].children;
    for part in [
        "curved-reception-wall",
        "fitted-reception-banquette",
        "reception-shelf-lava-lamp",
        "reception-recess-lava-lamp",
        "reception-island-arrival",
        "reception-island-return",
        "ceiling-tray-backing",
    ] {
        assert!(
            fittings
                .iter()
                .any(|node| node.id.ends_with(&format!("/commons/{part}"))),
            "Missing reception fitting {part}."
        );
    }
    assert!(
        !fittings
            .iter()
            .any(|node| node.id.ends_with("/casework-bank"))
    );
    assert!(!fittings.iter().any(|node| {
        node.kind == "face-material"
            && node
                .text("material")
                .is_some_and(|key| key.ends_with("/ruby-lacquer"))
    }));
    assert_eq!(
        fittings
            .iter()
            .filter(|node| node.kind == "visual-item"
                && (node.id.ends_with("/reception-island-arrival")
                    || node.id.ends_with("/reception-island-return"))
                && node.text("baked-lighting") == Some("surface"))
            .count(),
        2
    );
    assert!(
        scene
            .manifest
            .lighting
            .unwrap()
            .lights
            .iter()
            .any(|light| light.kind == superspec_types::lighting::LightKind::Area)
    );
    let collision = compile_collision_with_assets(&source, 1, &|key| {
        Err(format!("Unexpected external asset {key}"))
    })
    .unwrap();
    assert!(!ray_blocked(
        &collision,
        [-1.25, -6., 1.4],
        [-1.25, -2., 1.4]
    ));
    assert!(!ray_blocked(
        &collision,
        [-1.25, -1., 1.4],
        [-1.25, 0.6, 1.4]
    ));
}

#[test]
fn blue_glass_fits_one_resized_table_across_joined_rooms_with_matching_collision() {
    let expanded = ROOM_PLAN.replace("graphic-pop", "blue-glass");
    let (lobby, commons) = expanded.split_once("<room id=\"commons\"").unwrap();
    let compact = format!(
        "{lobby}<room id=\"commons\"{}",
        commons.replace("-6.74", "-5.16").replace("6.13", "4.95"),
    )
    .replace(r#""seed":1"#, r#""seed":4"#);
    let table_size = |plan: &str, expected_number| {
        let source = architecture(plan);
        let mut document = parse(&source).unwrap();
        expand(&mut document, &|key| {
            support::catalog_asset(key).map(Into::into)
        })
        .unwrap();
        let fittings = &document.elements[0].children[0].children[0].children;
        let tables: Vec<_> = fittings
            .iter()
            .filter(|node| node.id.ends_with("/conference-table"))
            .collect();
        assert_eq!(
            tables.len(),
            1,
            "The two joined commons areas share a table."
        );
        let table = tables[0];
        assert!(table.id.contains("/commons/"));
        assert_eq!(
            table.text("src"),
            Some("@standard/tokyo-y2k/furniture/conference-table.geometry.json")
        );
        let values: serde_json::Value =
            serde_json::from_str(table.text("parameters").unwrap()).unwrap();
        let length = values["width"].as_f64().unwrap();
        let depth = values["depth"].as_f64().unwrap();
        let collision = fittings
            .iter()
            .find(|node| node.id.ends_with("/conference-table-collision"))
            .unwrap();
        let [_, _, yaw] = table.vector("rotation", [0.; 3]);
        let [width, height] = if yaw == 0. {
            [length, depth]
        } else {
            [depth, length]
        };
        assert!((collision.number("width", 0.) - width).abs() < 0.001);
        assert!((collision.number("depth", 0.) - height).abs() < 0.001);
        let chairs: Vec<_> = fittings
            .iter()
            .filter(|node| node.kind == "visual-item" && node.id.contains("/conference-chair-"))
            .collect();
        let seats = chairs.len();
        assert!(seats >= 4 && seats % 2 == 0);
        let assembly = document
            .metadata
            .iter()
            .find(|group| group.id.ends_with("/conference-set-lod"))
            .unwrap();
        assert_eq!(assembly.text("host"), Some("office"));
        let members: std::collections::BTreeSet<_> = assembly
            .text("covers")
            .unwrap()
            .split_whitespace()
            .collect();
        assert_eq!(members.len(), seats + 1);
        assert!(members.contains(table.id.as_str()));
        assert!(
            chairs
                .iter()
                .all(|chair| members.contains(chair.id.as_str()))
        );
        let [replacement] = assembly.children.as_slice() else {
            panic!("one far representation")
        };
        assert_eq!(replacement.number("member-level", 0.), 1.);
        assert_eq!(replacement.number("distance", 0.), 18.);
        let panel = fittings
            .iter()
            .find(|node| node.id.ends_with("/blue-glass-wall-0"))
            .unwrap();
        assert_eq!(
            panel.text("src"),
            Some("@standard/tokyo-y2k/blue-glass/wall.geometry.json")
        );
        let floor = fittings
            .iter()
            .find(|node| node.id.ends_with("/floor-0"))
            .unwrap();
        let finish = &document.declarations[floor.text("material").unwrap()];
        assert_eq!(
            finish.text("recipe"),
            Some("@standard/tokyo-y2k/blue-glass/mineral-tile.material.ts")
        );
        assert_eq!(finish.text("recipe-mapping"), Some("metric"));
        let floor_parameters: serde_json::Value =
            serde_json::from_str(finish.text("recipe-parameters").unwrap()).unwrap();
        assert!(floor_parameters.get("roughness").is_none());
        let powder_enamel = document
            .declarations
            .values()
            .find(|node| node.id.ends_with("/ivory-plaster"))
            .unwrap();
        assert_eq!(
            powder_enamel.text("recipe"),
            Some("@standard/tokyo-y2k/blue-glass/enamel.material.ts")
        );
        assert_eq!(powder_enamel.number("roughness", 0.), 0.66);
        assert!(fittings.iter().any(|node| {
            node.kind == "wall" && node.text("material") == Some(powder_enamel.id.as_str())
        }));
        let [x, y, floor_z] = table.vector("position", [0.; 3]);
        let along = if yaw == 0. { [1., 0.] } else { [0., 1.] };
        let fills: Vec<_> = fittings
            .iter()
            .filter(|node| node.id.contains("/meeting-soft-fill-"))
            .collect();
        assert_eq!(fills.len(), 3, "One lighting set over the joined table.");
        for (i, offset) in [-0.48, 0., 0.48].into_iter().enumerate() {
            let fixture = fills[i];
            assert!(fixture.id.ends_with(&format!("/meeting-soft-fill-{i}")));
            let light: superspec_types::lighting::Light =
                serde_json::from_str(fixture.text("building-fixture").unwrap()).unwrap();
            assert_eq!(light.kind, superspec_types::lighting::LightKind::Area);
            assert_eq!(light.runtime, Some(false));
            assert_eq!(light.aim, Some([0., 0., -1.]));
            let [px, py, pz] = fixture.vector("position", [0.; 3]);
            assert!((px - x - along[0] * offset * length).abs() < 0.001);
            assert!((py - y - along[1] * offset * length).abs() < 0.001);
            assert!((pz - floor_z - 2.664).abs() < 0.001);
        }
        assert!(
            fittings
                .iter()
                .any(|node| node.id.contains("/commons/cove-wash-"))
        );
        // The unbroken north wall faces south into this room.
        let [_, _, panel_yaw] = panel.vector("rotation", [0.; 3]);
        assert!(
            panel_yaw.to_radians().cos() > 0.999,
            "The local -Y finish must face the room."
        );
        assert!(
            fittings
                .iter()
                .any(|node| node.id.ends_with("/window-glass"))
        );
        let screen = fittings
            .iter()
            .find(|node| node.id.ends_with("/meeting-screen"))
            .unwrap();
        let screen_parameters: serde_json::Value =
            serde_json::from_str(screen.text("parameters").unwrap()).unwrap();
        let screen_width = screen_parameters["width"].as_f64().unwrap();
        assert!((1.60..=2.35).contains(&screen_width));
        let [sx, sy, sz] = screen.vector("position", [0.; 3]);
        let [_, _, yaw] = screen.vector("rotation", [0.; 3]);
        let [fx, fy] = [yaw.to_radians().sin(), -yaw.to_radians().cos()];
        let sign = fittings
            .iter()
            .find(|node| node.id.contains("/commons-entry/meeting-room-sign-"))
            .unwrap();
        let sign_parameters: serde_json::Value =
            serde_json::from_str(sign.text("parameters").unwrap()).unwrap();
        assert_eq!(sign_parameters["roomNumber"], expected_number);
        let [sign_x, sign_y, sign_z] = sign.vector("position", [0.; 3]);
        assert!(sign_x - 0.18 > -0.575 && sign_x + 0.18 < 0.65);
        assert!((sign_y + 0.296).abs() < 0.001 && (sign_z - 1.951).abs() < 0.001);
        assert_eq!(sign.vector("rotation", [0.; 3]), [0.; 3]);

        let wall_graphics: Vec<_> = fittings
            .iter()
            .filter(|node| node.id.ends_with("/meeting-wall-graphic"))
            .collect();
        assert_eq!(wall_graphics.len(), 1, "One graphic per joined room.");
        let graphic = wall_graphics[0];
        assert!(graphic.id.contains("/commons/"));
        let parameters: serde_json::Value =
            serde_json::from_str(graphic.text("parameters").unwrap()).unwrap();
        assert_eq!(parameters["roomNumber"], sign_parameters["roomNumber"]);
        let graphic_width = parameters["width"].as_f64().unwrap();
        assert!(
            graphic_width >= 4.30,
            "Wall-scale graphic was {graphic_width} m."
        );
        let [gx, gy, gz] = graphic.vector("position", [0.; 3]);
        let [_, _, graphic_yaw] = graphic.vector("rotation", [0.; 3]);
        let [nx, ny] = [
            graphic_yaw.to_radians().sin(),
            -graphic_yaw.to_radians().cos(),
        ];
        assert!((gx - sx).hypot(gy - sy) > graphic_width / 2.);

        let scene = compile_collision_with_assets(&source, 1, &support::catalog_asset).unwrap();
        let [x, y, floor] = table.vector("position", [0.; 3]);
        assert!(
            (x - gx) * nx + (y - gy) * ny > 2.,
            "The graphic must face the room."
        );
        assert!((floor + 2.70 * 0.54 - gz).abs() < 0.001);
        assert!(
            !fittings
                .iter()
                .any(|node| node.id.ends_with("/meeting-wall-graphic-collision"))
        );
        assert!(
            (x - sx) * fx + (y - sy) * fy > 2.,
            "The screen must face the table."
        );
        assert!(ray_blocked(
            &scene,
            [sx + 0.23 * fx, sy + 0.23 * fy, sz + 0.28],
            [sx + 0.05 * fx, sy + 0.05 * fy, sz + 0.28]
        ));
        assert!(ray_blocked(
            &scene,
            [x, y, floor + 1.10],
            [x, y, floor + 0.55]
        ));
        assert!(!ray_blocked(&scene, [-1.25, -6., 1.4], [-1.25, -2., 1.4]));
        [length, depth]
    };
    let large = table_size(&expanded, 5);
    let small = table_size(&compact, 8);
    assert!(
        large[0] > small[0] && large[1] > small[1],
        "{large:?} should exceed {small:?}."
    );

    let authored = format!(
        r#"<group id="lot">{expanded}</group>
           <assembly-lod id="artist-lod" host="lot" covers="office">
             <lod distance="24" member-level="1"/>
           </assembly-lod>"#
    );
    let mut document = parse(&architecture(&authored)).unwrap();
    expand(&mut document, &|key| {
        support::catalog_asset(key).map(Into::into)
    })
    .unwrap();
    assert!(document.metadata.iter().any(|g| g.id == "artist-lod"));
    assert!(
        !document
            .metadata
            .iter()
            .any(|g| g.id.ends_with("/conference-set-lod"))
    );
}

#[test]
fn blue_glass_capture_follows_joined_meeting_receivers_on_a_rotated_lot() {
    let plan = ROOM_PLAN.replace("graphic-pop", "blue-glass");
    let placed = format!(r#"<group id="lot" position="30 40 3" rotation="0 0 90">{plan}</group>"#);
    let draft = crate::Session::default()
        .compile_draft(&architecture(&placed), 1, &support::catalog_asset, &|| {
            false
        })
        .unwrap();
    let lighting = draft.manifest.lighting.unwrap();
    let meetings: Vec<_> = lighting
        .volumes
        .iter()
        .filter(|volume| volume.priority == 1)
        .collect();
    assert_eq!(meetings.len(), 1);
    let meeting = meetings[0];
    assert_eq!(
        meeting.kind,
        superspec_types::lighting::VolumeKind::Reflection
    );
    for [x, y, z] in [[-3., 1., 0.371], [-3., 5., 0.371], [1.3, -0.212, 1.5]] {
        let world = [30. - y, 40. + x, 3. + z];
        assert!((0..3).all(|axis| {
            (meeting.bounds.min[axis] + meeting.blend..=meeting.bounds.max[axis] - meeting.blend)
                .contains(&world[axis])
        }));
    }
    assert!(
        draft
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.visible && mesh.object_id.contains("/blue-glass-wall-"))
    );
}

#[test]
fn second_footprint_preserves_storefront_and_standard_kit_dimensions() {
    let smaller = ROOM_PLAN
        .replace("15.79", "14.40")
        .replace("11.70", "10.40")
        .replace("6.13", "4.83")
        .replace("id=\"office\"", "id=\"compact\"");
    let mut document = parse(&architecture(&format!(
        r#"{ROOM_PLAN}<group id="rotated" position="26 0 0" rotation="0 0 90">{smaller}</group>"#
    )))
    .unwrap();
    expand(&mut document, &|key| Err(format!("Unknown asset {key}"))).unwrap();
    let parts = |building: usize| {
        if building == 0 {
            &document.elements[0].children[0].children[0].children
        } else {
            &document.elements[1].children[0].children[0].children[0].children
        }
    };
    for suffix in ["/storefront-pivot-leaves", "/casework-bank"] {
        let original = parts(0)
            .iter()
            .find(|node| node.id.ends_with(suffix))
            .unwrap();
        let variant = parts(1)
            .iter()
            .find(|node| node.id.ends_with(suffix))
            .unwrap();
        assert_eq!(original.text("src"), variant.text("src"));
        assert_eq!(original.text("parameters"), variant.text("parameters"));
        assert_ne!(original.id, variant.id);
    }
    let scene = compile_collision_with_assets(&architecture(&smaller), 1, &|key| {
        Err(format!("Unexpected external asset {key}"))
    })
    .unwrap();
    assert!(!ray_blocked(&scene, [-1.25, -6., 1.40], [-1.25, -2., 1.40]));
}

#[test]
fn joined_room_fittings_stay_single_and_bad_layouts_find_their_source() {
    let mut document = parse(&architecture(ROOM_PLAN)).unwrap();
    expand(&mut document, &|key| Err(format!("Unknown asset {key}"))).unwrap();
    let parts = &document.elements[0].children[0].children[0].children;
    let ids: Vec<_> = parts.iter().map(|node| node.id.as_str()).collect();
    let count = |suffix: &str| ids.iter().filter(|id| id.ends_with(suffix)).count();
    assert_eq!(count("/casework-bank"), 1);
    assert_eq!(count("/casework-return"), 1);
    assert_eq!(count("/cove-diffuser"), 1);
    assert_eq!(count("/lounge-chair-1"), 1);
    assert!(
        parts
            .iter()
            .filter(|node| node.text("building-fixture").is_some())
            .count()
            > 15
    );
    for (from, to, id) in [
        ("3.52 6.13;-6.74 6.13", "3.52 6.14;-6.74 6.14", "display"),
        ("at=\"-1.25 -0.22\"", "at=\"-1.25 -0.25\"", "commons-entry"),
        (
            "slot=\"storefront-west-sidelight\"",
            "slot=\"storefront-entry\"",
            "left-light",
        ),
        ("3.52 3.34;-6.74 3.34", "3.52 3.35;-6.74 3.35", "display"),
    ] {
        let mut document = parse(&architecture(&ROOM_PLAN.replacen(from, to, 1))).unwrap();
        let error = expand(&mut document, &|key| Err(format!("Unknown asset {key}"))).unwrap_err();
        assert_eq!(error.code, "AML_INTERIOR");
        assert_eq!(error.objects, [id]);
    }
}
