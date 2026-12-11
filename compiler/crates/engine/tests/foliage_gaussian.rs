use superspec_engine::treespec::{tree,batches,looks::gaussian::{crown_form,interior_sites,close_foliage,batch_dabs,surface_tufts}};
use superspec_model::Scene;
    #[test]
    fn native_birch_crown_yields_clumps_interior_sites_dabs_and_tufts() {
        let definition = tree::parse(
            "birch-twigged.tree.json",
            include_str!("../src/treespec/assets/trees/birch-twigged.tree.json"),
        )
        .unwrap();
        let plant = tree::generate(&definition, &|| false).unwrap();
        let look = serde_json::from_value(
            serde_json::json!({"family":"leaves","patch":plant.id,"far":1000,"canopy":{}}),
        )
        .unwrap();
        let mut scene = Scene::empty(0, "superspec-treespec");
        for level in batches::tree_levels(&plant, [0.; 3], &look).unwrap() {
            scene.add_batch(&level.batch, &level.mesh).unwrap();
        }
        let form = crown_form(&scene).unwrap().unwrap();
        // The crown's signed field covers it in every direction, and its clumps lie along unit axes.
        assert!(form.field.dimensions().iter().all(|&cells| cells > 1));
        assert!(form.field.values().iter().all(|value| value.is_finite()));
        assert!(!form.clumps.is_empty());
        for clump in &form.clumps {
            let length = clump.axis.iter().map(|v| v * v).sum::<f64>().sqrt();
            assert!((length - 1.).abs() < 1e-6, "{:?}", clump.axis);
        }
        let interior = interior_sites(&form.field);
        assert!(!interior.is_empty());
        assert!(
            interior
                .iter()
                .all(|site| site.radius > 0. && site.center.iter().all(|v| v.is_finite()))
        );

        let close = close_foliage(&scene).unwrap();
        let dabs = batch_dabs(&scene, close, true, Some(&form)).unwrap();
        assert!(!dabs.is_empty());
        assert!(
            dabs.iter().all(|dab| dab.thickness > 0.
                && dab.major.iter().chain(&dab.minor).all(|v| v.is_finite()))
        );
        let tufts = surface_tufts(&scene, close, &form);
        assert!(!tufts.is_empty());
    }
