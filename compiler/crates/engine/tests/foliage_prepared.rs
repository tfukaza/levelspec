use superspec_engine::treespec::looks::{canopy::{self,leaves},prepared::{append_prototypes,delivered_transform}};
use superspec_types::batch::{FoliageFamily,PLACEMENT_FLOATS};
    #[test]
    fn prepared_leaves_add_only_visible_native_geometry_at_the_authored_placements() {
        let source = r#"<architecture version="1" id="canopy" validation="premap">
          <foliage id="first" src="./editable-canopy.tree.json" position="1 2 3"
                   scale="0.79 0.79 0.79" rotation="0 0 123"/>
          <foliage id="second" src="./editable-canopy.tree.json" position="-21 -13 0"
                   scale="0.62 0.62 0.62" rotation="0 0 71"/>
        </architecture>"#;
        let canopy = include_bytes!("../src/treespec/fixtures/trees/editable-canopy.tree.json");
        let mut scene =
            superspec_engine::worldspec::shipped::compile_with_assets(source, 1, &|key| match key {
                "editable-canopy.tree.json" => Ok(canopy.to_vec()),
                _ => Err(format!("Unexpected asset {key}.")),
            })
            .unwrap();
        let original = scene.clone();
        append_prototypes(&mut scene, &|| false).unwrap();
        assert_eq!(original.manifest.colliders, scene.manifest.colliders);
        assert_eq!(
            original.manifest.geometry_validation,
            scene.manifest.geometry_validation
        );
        assert_eq!(
            original.manifest.navigation_validation,
            scene.manifest.navigation_validation
        );
        assert_eq!(
            original.manifest.geometry_lods,
            scene.manifest.geometry_lods
        );
        assert_eq!(original.positions, scene.positions);
        let prepared = scene
            .manifest
            .batches
            .iter()
            .filter(|batch| batch.id.contains("/prepared-leaves-"))
            .collect::<Vec<_>>();
        assert_eq!(prepared.len(), 2);
        for batch in prepared {
            assert_eq!(
                batch.foliage.as_ref().unwrap().family,
                FoliageFamily::Leaves
            );
            assert!(batch.visible);
            assert_eq!(batch.collision, superspec_model::batches::Collision::None);
            assert_eq!(batch.attributes.len(), 11);
            assert!(
                batch
                    .attributes
                    .iter()
                    .all(|field| field.declaration().is_some())
            );
            assert_eq!(batch.vertex_count, 4);
            assert!(batch.instance_count > 20_000);
            let old = original
                .manifest
                .batches
                .iter()
                .find(|carrier| {
                    carrier.object_id == batch.object_id
                        && carrier
                            .foliage
                            .as_ref()
                            .is_some_and(|data| data.mass.is_some())
                })
                .unwrap();
            let transform = delivered_transform(original.batches.view(old).placements);
            let expected = leaves::illustrated(
                &canopy::for_look(
                    old.foliage.as_ref().unwrap().mass.as_ref().unwrap(),
                    transform,
                    canopy::Look::Leaves,
                )
                .unwrap(),
            )
            .unwrap();
            assert_eq!(batch.instance_count, expected.leaves.len());
            let actual = scene.batches.view(batch).placements;
            let origins = actual
                .chunks_exact(PLACEMENT_FLOATS)
                .map(|p| [p[0], p[1], p[2]]);
            assert!(
                origins
                    .zip(expected.leaves.iter())
                    .all(|(origin, leaf)| origin == leaf.origin.map(|value| value as f32))
            );
        }
        assert!(superspec_model::batches::check(&scene).is_ok());
    }
