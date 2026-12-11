use std::{
    cell::Cell,
    sync::atomic::{AtomicUsize, Ordering},
};
use superspec_aml::{
    architecture::{Document, Node, Value},
    diagnostic::Diagnostic,
    extensions::{Check, Element, Extension, Registry, Selector, Tag},
    source::AmlSource,
};
use superspec_engine::{compile_with_assets, compile_with_registry, source::prepare};

static CHECKS: AtomicUsize = AtomicUsize::new(0);
fn decode(element: Element<'_, '_>, source: &AmlSource<'_>) -> Result<Node, Diagnostic> {
    if element
        .attributes()
        .any(|a| !["id", "extension", "material"].contains(&a.name()))
        || element.children().any(|c| c.is_element())
    {
        return Err(source.failure(
            element,
            "FIXTURE_INPUT",
            "Fixture accepts only id, extension and material.",
        ));
    }
    Ok(Node {
        kind: element.tag_name().name().into(),
        id: element.attribute("id").unwrap_or("").into(),
        source: source.location(element),
        attributes: element
            .attributes()
            .map(|a| (a.name().into(), Value::Text(a.value().into())))
            .collect(),
        children: vec![],
    })
}
fn check(document: &Document) -> Result<(), Diagnostic> {
    CHECKS.fetch_add(1, Ordering::SeqCst);
    for node in document
        .metadata
        .iter()
        .filter(|n| n.kind == "fixture-check")
    {
        if node
            .text("material")
            .and_then(|id| document.declarations.get(id))
            .is_none_or(|material| {
                material.kind != "material" || material.number("roughness", 1.) < 0.5
            })
        {
            return Err(node.fail("FIXTURE_MATERIAL", "A rough authored material is required."));
        }
    }
    Ok(())
}
static FIXTURE: Extension = Extension {
    id: "fixture",
    version: 1,
    aml_versions: &[1],
    tags: &[Tag {
        name: "fixture-check",
        parent: "architecture",
        selector: Some(Selector {
            attribute: "extension",
            default: None,
        }),
    }],
    decode,
    checks: &[Check {
        id: "fixture-material",
        run: check,
    }],
};

#[test]
fn source_checks_precede_geometry_and_assets_and_run_once_without_poisoning_other_profiles() {
    let source = "<architecture version=\"1\" id=\"s\" name=\"😀\"><fixture-check id=\"check\" extension=\"fixture@1\" material=\"later\"/><material id=\"later\" roughness=\"0.75\" texture=\"unread.png\"/><box id=\"box\" width=\"-1\" material=\"later\"/></architecture>";
    let registry = Registry::new(&[&FIXTURE]).unwrap();
    CHECKS.store(0, Ordering::SeqCst);
    let prepared = prepare(source, &registry).unwrap();
    assert_eq!(
        prepared.document().declarations["later"].text("texture"),
        Some("unread.png")
    );
    assert_eq!(CHECKS.load(Ordering::SeqCst), 1);
    let reads = Cell::new(0);
    let assets = |_: &str| {
        reads.set(reads.get() + 1);
        Err("Unexpected image read".into())
    };
    let invalid = source.replace("0.75", "0.25");
    let error = compile_with_registry(&invalid, 0, &assets, &registry).unwrap_err();
    assert_eq!(error.code, "FIXTURE_MATERIAL");
    assert_eq!(error.objects, ["check"]);
    let start = source.find("<fixture-check").unwrap();
    let end = start + source[start..].find("/>").unwrap() + 2;
    assert_eq!(error.source.offset, source[..start].encode_utf16().count());
    assert_eq!(error.source.end, Some(source[..end].encode_utf16().count()));
    assert_eq!(reads.get(), 0);
    assert_eq!(CHECKS.load(Ordering::SeqCst), 2);
    assert!(compile_with_registry(source, 0, &assets, &registry).is_err());
    assert_eq!(reads.get(), 0);
    assert_eq!(CHECKS.load(Ordering::SeqCst), 3);
    let valid = source
        .replace(" width=\"-1\"", "")
        .replace(" texture=\"unread.png\"", "");
    let scene = compile_with_registry(&valid, 0, &assets, &registry).unwrap();
    assert!(scene.manifest.success);
    assert_eq!(CHECKS.load(Ordering::SeqCst), 4);
    assert!(compile_with_assets(&valid, 0, &assets).is_err());
    assert_eq!(CHECKS.load(Ordering::SeqCst), 4);
    assert!(compile_with_registry(&valid, 0, &assets, &registry).is_ok());
}

#[test]
fn standard_scenes_use_the_same_registry_in_native_and_shared_entry_points() {
    let source = "<architecture version=\"1\" id=\"s\"><box id=\"box\"/></architecture>";
    let assets = |_: &str| Err("No images required".into());
    let standard = compile_with_assets(source, 7, &assets).unwrap();
    let explicit =
        compile_with_registry(source, 7, &assets, superspec_profiles::default_registry()).unwrap();
    let session = superspec_engine::Session::default();
    assert_eq!(standard.packet(), explicit.packet());
    assert_eq!(
        standard.packet(),
        session.compile(source, 7, &assets).unwrap().packet()
    );
    assert!(superspec_engine::library_assets(source).unwrap().is_empty());
}

#[test]
fn retired_aml_vocabulary_has_source_linked_diagnostics() {
    let assets = |_: &str| panic!("Rejected source must not request assets");
    for (fragment, code) in [("<city/>", "AML_CHILD"), ("<dressing/>", "AML_CHILD")] {
        let source =
            format!("<architecture version=\"1\" id=\"archive\">\n  {fragment}\n</architecture>");
        let error = compile_with_assets(&source, 7, &assets).unwrap_err();
        assert_eq!(error.code, code, "{error}");
        assert_eq!(error.source.line, 2);
    }
    let error = compile_with_assets(
        "<architecture version=\"1\" id=\"archive\" theme=\"kowloon\"/>",
        7,
        &assets,
    )
    .unwrap_err();
    assert_eq!(error.code, "AML_THEME");
}
