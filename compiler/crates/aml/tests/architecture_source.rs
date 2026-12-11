use superspec_aml::architecture::{parse, quantize};

#[test]
fn authored_millimeter_ties_are_symmetric_and_reference_cameras_keep_precision() {
    for (input, expected) in [
        (0.0005, 0.001),
        (-0.0005, -0.001),
        (1.0015, 1.002),
        (-1.0015, -1.002),
        (0.00049, 0.),
        (-0.00049, 0.),
        (1.0004, 1.),
    ] {
        assert_eq!(quantize(input), expected);
    }
    let doc=parse(r#"<architecture version="1" id="x"><reference id="r" image="a.png" width="1" height="1" scale-note="test" position="0.123456 0 2" target="0 0 0"/></architecture>"#).unwrap();
    assert_eq!(
        doc.metadata[0].vector("position", [0.; 3]),
        [0.123456, 0., 2.]
    );
}

#[test]
fn a_material_may_name_a_library_image_by_key_or_by_catalog_identity() {
    let read = |texture: &str| {
        let doc = parse(&format!(
            r#"<architecture version="1" id="x"><material id="m" texture="{texture}" normal-texture="{texture}"/></architecture>"#
        ))
        .unwrap();
        superspec_aml::material::read(&doc.declarations["m"]).unwrap()
    };
    let key = read("@standard/images/concrete-shared.png");
    assert_eq!(
        key.texture.as_deref(),
        Some("superspec-material:concrete-shared.png")
    );
    assert_eq!(key, read("superspec-material:concrete-shared.png"));
    assert_eq!(
        read("textures/own.png").texture.as_deref(),
        Some("textures/own.png")
    );
}

#[test]
fn building_asset_placements_preserve_local_xy_controls_and_seed_on_round_trip() {
    let source = r#"<architecture version="1" id="site" construction-profile="district/port.prefab.json">
      <profile id="quay" points="-4 0; 0 8; 14 8; 18 0"/>
      <group id="block">
        <floor id="stoa/east:apron-2" profile="quay" src="@standard/plaza.prefab.json"
          program="industrial" circulation="crossing" density="dense" gates="-4 0; 14 8"
          paving="quay-stripe" paving-origin="-4.0005 8" paving-angle="-13.45678" keep-clear="0 1; 2 3; 4 5; 6 7"
          walk-gates="2 8; 3.44 8"
          centerline="-5 0; -4 0; 3.0005 2; 14 8; 15 9" path-width="3.2" seed="4294967295"
          position="2 3 4" rotation="0 0 32" scale="1 1 1" elevation="0.55" thickness="0.125" collidable="false"/>
        <floor id="garden" points="0 0; 14 0; 8 5; 0 0" program="garden" visible="false"/>
        <building id="office" src="./office.prefab.json" width="9" depth="6"/>
        <floor id="street" use="road" profile="street-outline" circulation="crossing" gates="0 3; 14 3"
          sidewalk-left="1.75" sidewalk-right="2" curb-height="0.1" crossings="6 3; 9 3" bollards="true"/>
      </group>
    </architecture>"#;
    let document = parse(source).unwrap();
    let xml = superspec_aml::format::serialize(&document).unwrap();
    let reread = parse(&xml).unwrap();
    assert_eq!(
        reread.root.text("construction-profile"),
        Some("district/port.prefab.json")
    );
    let children = &reread.elements[0].children;
    assert_eq!(children[0].id, "stoa/east:apron-2");
    assert_eq!(children[0].text("paving"), Some("quay-stripe"));
    assert_eq!(children[0].points("keep-clear")[3], [6., 7., 0.]);
    assert_eq!(
        children[0].points("walk-gates"),
        [[2., 8., 0.], [3.44, 8., 0.]]
    );
    assert_eq!(children[0].vector("paving-origin", [0.; 2]), [-4.001, 8.]);
    assert_eq!(children[0].number("paving-angle", 0.), -13.45678);
    assert_eq!(children[1].text("paving"), None);
    assert_eq!(children[0].number("seed", 0.), 4294967295.);
    assert_eq!(children[0].points("centerline")[0], [-5., 0., 0.]);
    assert_eq!(children[0].points("centerline")[2], [3.001, 2., 0.]);
    assert_eq!(children[0].points("centerline")[4], [15., 9., 0.]);
    assert_eq!(children[0].number("elevation", 0.), 0.55);
    assert!(!children[0].boolean("collidable", true));
    assert_eq!(children[1].points("points").len(), 3);
    assert!(!children[1].boolean("visible", true));
    assert_eq!(children[2].text("src"), Some("./office.prefab.json"));
    assert_eq!(children[3].text("use"), Some("road"));
    assert_eq!(children[3].number("sidewalk-left", 0.), 1.75);
    assert_eq!(children[3].number("curb-height", 0.), 0.10);
    assert_eq!(
        children[3].points("crossings"),
        [[6., 3., 0.], [9., 3., 0.]]
    );
    assert!(children[3].boolean("bollards", false));
}

#[test]
fn floor_source_rejects_ambiguous_or_incomplete_placements_at_the_floor() {
    for attributes in [
        "",
        "profile=''",
        "profile='footprint' points='0 0; 4 0; 3 6'",
        "points='0 0; 4 0'",
        "points='0 0; 4 0; 4 0; 3 6'",
        "points='0 0 1; 4 0 1; 3 6 1'",
        "profile='p' src='../escape.prefab.json'",
        "profile='p' src='set.geometry.json'",
        "profile='p' circulation='crossing'",
        "profile='p' circulation='crossing' gates='0 0; 0 0'",
        "profile='p' circulation='crossing' gates='0 0; 4 0' centerline='1 0; 4 0'",
        "profile='p' circulation='crossing' gates='0 0; 4 0' centerline='0 0; 4 0; 5 0; 4 0'",
        "profile='p' gates='0 0; 4 0'",
        "profile='p' circulation='crossing' gates='0 0; 4 0' density='none'",
        "profile='p' program='office'",
        "profile='p' seed='4294967296'",
        "profile='p' thickness='0.0001'",
        "profile='p' path-width='0'",
        "profile='p' paving='diagonal'",
        "profile='p' paving-origin='1 2 3'",
        "profile='p' paving-angle='NaN'",
        "profile='p' keep-clear='1 0; 1 3'",
        "profile='p' keep-clear='0 0; 1 3; 4 0'",
        "profile='p' walk-gates='0 1; 0 1'",
        "profile='p' walk-gates='0 1; 0 2; 0 3'",
        "profile='p' use='warehouse'",
        "profile='p' use='road'",
        "profile='p' use='indoor' circulation='crossing' gates='0 0; 4 0'",
        "profile='p' use='pedestrian' sidewalk-left='1.5'",
        "profile='p' use='road' circulation='crossing' gates='0 0; 4 0' sidewalk-left='0.5'",
    ] {
        let document = format!(
            "<architecture version='1' id='a'>\n<floor id='parcel' {attributes}/></architecture>"
        );
        let diagnostic = parse(&document).expect_err(attributes);
        assert_eq!(diagnostic.source.line, 2, "{attributes}");
        assert_eq!(diagnostic.objects.as_slice(), ["parcel"], "{attributes}");
    }
    let nested = "<architecture version='1' id='a'><definition id='d'><group id='g'><floor id='f' profile='p'/></group></definition></architecture>";
    assert_eq!(parse(nested).unwrap_err().code, "AML_FLOOR");
}

// The fitted-room build component receives the object's authored AML layout.
const FITTED_OFFICE: &str = r#"{"format":"studiospec-prefab","version":1,"root":{"id":"office","components":[{"id":"floorplan","type":"construction.generate","config":{"settings":{"input":"building","generator":"framed-floorplan"},"parameters":{"width":14.4,"depth":10.4,"floors":3,"shell":"ground-access"}}}]}}"#;

#[test]
fn prefab_interior_round_trips_local_rooms_and_openings() {
    use superspec_aml::architecture::Value;

    let layout = r#"<interior storey="ground" theme="graphic-pop">
      <room id="lobby" role="lobby" footprint="-6 -4; 3 -4; 3 -1; -6 -1; -6 -4"/>
      <room id="commons" role="commons" footprint="-6 -1; 3 -1; 3 2; -6 2"/>
      <room id="gallery" role="commons" footprint="-6 2; 3 2; 3 5; -6 5" ceiling-height="2.7004"/>
      <door id="street" from="lobby" to="exterior" slot="storefront-entry" open="true"/>
      <door id="threshold" from="lobby" to="commons" at="-1.2505 -1" width="1.1004" height="2.20"/>
      <window id="glazing" from="lobby" to="commons" at="1 -1" width="1.40" height="1" sill="1"/>
      <window id="sidelight" from="exterior" to="lobby" slot="storefront-west-sidelight"/>
      <join id="common-floor" from="commons" to="gallery"/>
    </interior>"#;
    let source = format!(
        r#"<architecture version="1" id="site"><object id="west" prefab='{FITTED_OFFICE}'>{layout}</object><object id="east" prefab='{FITTED_OFFICE}'>{reception}</object></architecture>"#,
        reception = layout.replace("graphic-pop", "sculpted-white"),
    );
    let document = parse(&source).unwrap();
    let xml = superspec_aml::format::serialize(&document).unwrap();
    let reread = parse(&xml).unwrap();
    assert_eq!(reread.elements.len(), 2);
    for (object, theme) in reread
        .elements
        .iter()
        .zip(["graphic-pop", "sculpted-white"])
    {
        assert_eq!(object.kind, "object");
        assert_eq!(object.text("prefab"), Some(FITTED_OFFICE));
        let interior = &object.children[0];
        assert_eq!(interior.kind, "interior");
        assert_eq!(interior.text("storey"), Some("ground"));
        assert_eq!(interior.text("theme"), Some(theme));
        let rooms = &interior.children[..3];
        let Some(Value::PlanPoints(footprint)) = rooms[0].attributes.get("footprint") else {
            panic!("expected an XY footprint");
        };
        assert_eq!(
            footprint.as_slice(),
            &[[-6., -4.], [3., -4.], [3., -1.], [-6., -1.]]
        );
        assert_eq!(rooms[0].optional_number("ceiling-height"), None);
        assert_eq!(rooms[2].optional_number("ceiling-height"), Some(2.70));
        let [entry, door, window, sidelight, join] = &interior.children[3..] else {
            panic!("expected two doors, two windows, and a join");
        };
        assert_eq!(entry.text("slot"), Some("storefront-entry"));
        assert!(entry.boolean("open", false));
        assert_eq!(door.vector("at", [0.; 2]), [-1.251, -1.]);
        assert_eq!(door.number("width", 0.), 1.10);
        assert_eq!(window.optional_number("sill"), Some(1.));
        assert_eq!(sidelight.optional_number("height"), None);
        assert_eq!(join.text("to"), Some("gallery"));
    }
}

#[test]
fn prefab_interior_reports_source_for_ambiguous_members() {
    let room = "<room id='lobby' role='lobby' footprint='0 0; 3 0; 3 3; 0 3'/>";
    let scope = |interior: &str| {
        format!(
            "<architecture version='1' id='site'><!-- 東京 🌳 --><object id='office' prefab='{FITTED_OFFICE}'>{interior}</object></architecture>"
        )
    };
    for invalid in [
        "<door id='bad' from='lobby' to='exterior' />",
        "<door id='bad' from='lobby' to='exterior' slot='storefront-entry' at='1 1'/>",
        "<door id='bad' from='lobby' to='commons' slot='storefront-entry'/>",
        "<door id='bad' from='lobby' to='commons' at='1 1 0' width='1' height='2'/>",
        "<window id='bad' from='lobby' to='commons' at='1 1' width='1' height='1'/>",
        "<window id='bad' from='lobby' to='commons' at='1 1' width='NaN' height='1' sill='0'/>",
        "<join id='bad' from='exterior' to='lobby'/>",
        "<join id='bad' from='lobby' to='lobby'/>",
        "<room id='bad' role='utility' footprint='0 0; 3 0; 3 3; 0 3'/>",
        "<room id='bad' role='commons' footprint='0 0; 3 0; 3 3; 0 3' clearance='ignore'/>",
        "<room id='bad' role='commons' footprint='0 0; 3 0; 3 3; 0 3' ceiling-height='-1'/>",
        "<perimeter id='bad'/>",
    ] {
        let layout =
            format!("<interior storey='ground' theme='graphic-pop'>{room}\n{invalid}</interior>");
        let source = scope(&layout);
        let error = parse(&source).expect_err(invalid);
        let offset = source.split_once('\n').unwrap().0.encode_utf16().count() + 1;
        assert_eq!(error.code, "AML_BUILDING_INTERIOR", "{invalid}");
        assert_eq!(error.source.line, 2, "{invalid}");
        assert_eq!(error.source.column, 1, "{invalid}");
        assert_eq!(error.source.offset, offset, "{invalid}");
        assert_eq!(error.source.end, Some(offset + invalid.len()), "{invalid}");
        assert_eq!(error.objects, ["bad"], "{invalid}");
    }
    let valid = format!("<interior storey='ground' theme='graphic-pop'>{room}</interior>");
    let multiple = scope(&format!("{valid}\n  {valid}"));
    let error = parse(&multiple).unwrap_err();
    assert_eq!(error.code, "AML_INTERIOR");
    assert_eq!((error.source.line, error.source.column), (2, 3));
    let offset = multiple.split_once('\n').unwrap().0.encode_utf16().count() + 3;
    assert_eq!(error.source.offset, offset);
    assert_eq!(error.source.end, Some(offset + valid.len()));
    let reserved = valid.replace("id='lobby'", "id='exterior'");
    assert_eq!(parse(&scope(&reserved)).unwrap_err().objects, ["exterior"]);
    let duplicate =
        format!("<interior storey='ground' theme='graphic-pop'>{room}\n  {room}</interior>");
    let error = parse(&scope(&duplicate)).unwrap_err();
    assert_eq!(error.code, "AML_DUPLICATE_ID");
    assert_eq!((error.source.line, error.source.column), (2, 3));
    assert_eq!(error.objects, ["lobby"]);
}
