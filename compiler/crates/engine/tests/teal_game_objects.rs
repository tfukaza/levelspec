use superspec_engine::{compile_collision_with_assets, validation};
#[path = "support/catalog_asset.rs"]
mod support;
const HYBRID: &str = include_str!("../src/studiospec/fixtures/teal/hybrid.aml");
const AUTHORED: &str = include_str!("../src/studiospec/fixtures/teal/authored.aml");
#[test]
fn hybrid_lobby_route_and_authorable_tower_compile_as_native_architecture() {
    let mut hybrid = compile_collision_with_assets(HYBRID, 1, &support::catalog_asset).unwrap();
    let blocked = |start, end| validation::ray_blocked(&hybrid, start, end);
    assert!(!blocked([-20., -23., 1.4], [-20., -17., 1.4]));
    assert!(blocked([-20., -23., 4.1], [-20., -17., 4.1]));
    assert!(blocked([15., -23., 1.4], [15., -18., 1.4]));
    assert!(blocked([-17., -24., 10.60], [-17., -16., 10.60]));
    validation::audit(&mut hybrid, &|| false).unwrap();
    let report = hybrid.manifest.validation.as_ref().unwrap();
    assert_eq!(report.routes.len(), 1);
    assert_eq!(report.routes[0].verified_routes, 1);

    let source = superspec_aml::architecture::parse(AUTHORED).unwrap();
    assert!(source.elements.iter().all(|node| node.kind != "building"));
    let aml = superspec_aml::format::serialize(&source).unwrap();
    let authored = compile_collision_with_assets(&aml, 1, &support::catalog_asset).unwrap();
    let objects = &authored.manifest.architecture.unwrap().objects;
    assert!(
        objects
            .iter()
            .any(|node| node.id.ends_with("west-course-38/deck"))
    );
    assert!(objects.iter().any(|node| node.id == "west-crown-glass"));
}
#[test]
fn terminal_renditions_stay_within_budget_and_keep_the_podium_entries_open() {
    use superspec_engine::geometry_recipes::definition::{
        Collision, CollisionIntent, generate, parse,
    };
    let key = "@standard/tokyo-office/teal-kit/terminal-envelope.geometry.json";
    let definition = parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    for (bytes, bottom, top, podium) in [
        (
            &include_bytes!("../src/studiospec/assets/teal-tower.prefab.json")[..],
            0.,
            176.44,
            true,
        ),
        (
            &include_bytes!("../src/studiospec/fixtures/teal/wide.prefab.json")[..],
            0.,
            124.36,
            true,
        ),
        (
            &include_bytes!("../src/studiospec/fixtures/teal/upper.prefab.json")[..],
            10.34,
            102.04,
            false,
        ),
    ] {
        let prefab: superspec_model::prefab::Prefab = serde_json::from_slice(bytes).unwrap();
        let config = &prefab
            .root
            .children
            .iter()
            .find(|o| o.id == "terminal-envelope")
            .unwrap()
            .components[0]
            .config;
        assert_eq!(config["src"], key);
        let parameters = serde_json::from_value(config["parameters"].clone()).unwrap();
        let model = generate(
            &definition,
            &parameters,
            &|k| support::catalog_asset(k).map(Into::into),
            &|| false,
        )
        .unwrap();
        assert!(matches!(
            model.collision,
            Collision::Intent(CollisionIntent::None)
        ));
        assert!(model.geometry.meshes.len() <= 50);
        assert!(
            model
                .geometry
                .meshes
                .iter()
                .map(|m| m.indices.len() / 3)
                .sum::<usize>()
                <= 1200
        );
        assert!((model.geometry.bounds[0][2] - bottom).abs() < 1e-6);
        assert!((model.geometry.bounds[1][2] - top).abs() < 1e-6);
        if podium {
            for (wing, point) in [("west", [-18., -18., 0.]), ("east", [14., -16., 0.])] {
                let ring = |suffix| {
                    serde_json::from_value::<Vec<[f64; 2]>>(
                        parameters[&format!("{wing}{suffix}")].clone(),
                    )
                    .unwrap()
                    .into_iter()
                    .map(|[x, y]| [x, y, 0.])
                    .collect::<Vec<_>>()
                };
                assert!(superspec_geometry::math::inside(point, &ring("Podium")));
                assert!(!superspec_geometry::math::inside(point, &ring("Entrance")));
            }
        }
    }
}
#[test]
fn offline_library_discovery_requests_nested_imports_for_the_hybrid_lobby() {
    use std::collections::BTreeMap;
    let mut mounted = BTreeMap::new();
    for _ in 0..16 {
        let deps =
            superspec_engine::worldspec::shipped::library_dependencies_with(HYBRID, &|key| {
                mounted.get(key).cloned().ok_or_else(|| key.to_owned())
            })
            .unwrap();
        let before = mounted.len();
        for key in deps.required {
            if !mounted.contains_key(&key) {
                mounted.insert(key.clone(), support::catalog_asset(&key).unwrap().into());
            }
        }
        if mounted.len() == before {
            break;
        }
    }
    assert!(
        mounted.contains_key("@standard/tokyo-y2k/furniture/opal-swivel-terminal-base.glb"),
        "{:?}",
        mounted.keys()
    );
}
