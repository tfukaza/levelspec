//! Shrubs and trees: expectations come from the definitions' numbers and plain geometry.
use std::cell::Cell;
use std::collections::BTreeMap;
use superspec_engine::treespec::{
    BEND_WEIGHT, CLUSTER, ELEMENT, HEIGHT_RATIO, LEVEL, PIVOT, ROOT, SHADE_NORMAL, THRESHOLD,
    VARIATION,
    hull::CanopyField,
    tree::{
        BACKING_SHRINK, Envelope, GeneratedTree, HullUse, SHADOW_SHRINK, TreeDefinition, generate,
        parse,
    },
};
use superspec_geometry::mesh::mapped_triangle;

const SHRUB: &str = include_str!("../src/treespec/fixtures/shrubs/shrub.tree.json");
const BROADLEAF: &str = include_str!("../src/treespec/fixtures/trees/broadleaf.tree.json");
const CONIFER: &str = include_str!("../src/treespec/fixtures/trees/conifer.tree.json");
const COURTYARD_PHOTO: &str =
    include_str!("../src/treespec/fixtures/trees/courtyard-photographic.tree.json");
const COURTYARD_PAINT: &str =
    include_str!("../src/treespec/fixtures/trees/courtyard-painterly.tree.json");
const COURTYARD_LEAVES: &str = "@standard/trees/courtyard-leaf-cluster.png";
const LEAF_BYTES: &[u8] =
    include_bytes!("../src/treespec/fixtures/trees/courtyard-leaf-cluster.png");
const STREET: &str = include_str!("../src/treespec/assets/trees/street.tree.json");
const STREET_ENTRY: &str = "@standard/trees/street.tree.json";

#[test]
fn explicit_whorls_keep_seeded_clipped_branches_and_require_a_complete_station_table() {
    let mut source: serde_json::Value = serde_json::from_str(include_str!(
        "../src/treespec/fixtures/trees/editable-canopy.tree.json"
    ))
    .unwrap();
    source["seed"] = serde_json::json!(u64::MAX);
    let rule = &mut source["growth"]["rules"]["limb"];
    rule["shape"]["count"] = 3.into();
    rule["shape"]["twist"] = 15.into();
    rule["arrangement"] = serde_json::json!({"kind":"whorled","count":3});
    let authored = parse("tree.tree.json", &source.to_string())
        .unwrap()
        .skeleton(&|| false)
        .unwrap();
    source["growth"]["rules"]["limb"]["arrangement"] = serde_json::json!({
        "kind":"angles", "spokes":3, "degrees":[0,120,240,15,135,255,30,150,270]
    });
    let expanded = parse("tree.tree.json", &source.to_string())
        .unwrap()
        .skeleton(&|| false)
        .unwrap();
    assert_eq!(authored, expanded);
    source["growth"]["rules"]["limb"]["arrangement"]["degrees"] = serde_json::json!([0, 120]);
    let error = parse("tree.tree.json", &source.to_string()).unwrap_err();
    assert_eq!(error.pointer, "/growth/rules/limb/arrangement");
}

#[test]
fn distant_birch_wraps_the_whole_crown_once_and_keeps_the_near_crown() {
    let entry = "@standard/trees/birch-twigged.tree.json";
    let mut definition = parse(entry, superspec_catalog::text(entry).unwrap()).unwrap();
    let full = generate(&definition, &|| false).unwrap();
    assert_eq!(definition.lods.pop().unwrap().hull, HullUse::Silhouette);
    let near = generate(&definition, &|| false).unwrap();
    let last = full.lods.last().unwrap();
    assert_eq!(last.leaf_instances, 0);
    assert_eq!(full.meshes[last.hull_mesh.unwrap()].triangles(), 8 * 4 * 4);
    assert_eq!(full.lods[0].triangles, near.lods[0].triangles);
    assert_eq!(full.leaf_sites.len(), near.leaf_sites.len());
    assert!(last.triangles < near.lods.last().unwrap().triangles);
}

#[test]
fn whole_tree_billboard_adds_one_masked_draw_and_keeps_the_existing_chain() {
    use superspec_engine::treespec::scene;
    use superspec_types::material::AlphaMode;

    let key = "@standard/trees/painterly/kurume-azalea.tree.json";
    let mut definition: serde_json::Value =
        serde_json::from_str(superspec_catalog::text(key).unwrap()).unwrap();
    let make = |d: &serde_json::Value| {
        scene::tree_model(
            key,
            &d.to_string(),
            &|path| match path {
                "@standard/trees/painterly/kurume-azalea-sprig.png" => Ok(std::sync::Arc::from(
                    &include_bytes!(
                        "../src/treespec/assets/trees/painterly/kurume-azalea-sprig.png"
                    )[..],
                )),
                _ => Err(path.to_owned()),
            },
            &|| false,
        )
    };
    let with = make(&definition).unwrap();
    let distance = definition["appearance"]
        .as_object_mut()
        .unwrap()
        .remove("billboardDistance")
        .unwrap()
        .as_f64()
        .unwrap();
    let plain = make(&definition).unwrap();
    let (card, earlier) = with.geometry_lods[0].levels.split_last().unwrap();
    assert_eq!(earlier, plain.geometry_lods[0].levels);
    assert_eq!(card.distance, distance);
    assert_eq!(card.batches.len(), 1);
    assert!(card.meshes.is_empty() && card.reduced_batches.is_none());
    let batch = with
        .batches
        .iter()
        .find(|b| b.id == card.batches[0])
        .unwrap();
    let mesh = &with.meshes[&batch.mesh];
    assert_eq!(
        (
            mesh.positions.len(),
            mesh.indices.len(),
            batch.placements.len()
        ),
        (4, 6, 1)
    );
    assert_eq!(batch.vertex_vectors["billboardCenter"].len(), 4);
    let material = &with.materials[batch.material.as_ref().unwrap()];
    assert_eq!(material.alpha_mode, Some(AlphaMode::Mask));
    let sprite =
        superspec_codec::image::decode(&with.images[material.texture.as_ref().unwrap()].bytes)
            .unwrap();
    let solid = sprite.rgba.chunks_exact(4).filter(|p| p[3] == 255).count();
    assert!(solid > sprite.width && solid < sprite.width * sprite.height);
    assert_eq!(plain.instances.len(), with.instances.len());
    definition["appearance"]["billboardDistance"] = serde_json::json!(0);
    assert!(
        make(&definition)
            .unwrap_err()
            .contains("/appearance/billboardDistance")
    );
}

#[test]
fn painterly_marks_keep_flat_pigment_and_add_a_soft_midtone() {
    use superspec_engine::treespec::scene;
    use superspec_types::material::AlphaMode;

    let key = "@standard/trees/painterly/terrace-pine.tree.json";
    let source = superspec_catalog::text(key).unwrap();
    let model = scene::tree_model(key, source, &|path| Err(path.into()), &|| false).unwrap();
    let wind = parse(key, source).unwrap().wind.unwrap();
    let l0 = &model.geometry_lods[0].levels[0];
    let draws = model
        .batches
        .iter()
        .filter(|batch| l0.batches.contains(&batch.id));
    for batch in draws {
        assert_eq!(batch.foliage_wind, Some(wind), "{}", batch.id);
        let phase = &batch.vertex_scalars["windPhase"];
        assert!(phase.iter().any(|value| *value != phase[0]), "{}", batch.id);
    }
    let brush = model
        .materials
        .values()
        .find(|material| {
            material.alpha_mode == Some(AlphaMode::Mask) && material.id.contains("/brush/")
        })
        .unwrap();
    assert!(brush.normal_texture.is_none());
    assert!(brush.occlusion_texture.is_none());
    let image = &model.images[brush.texture.as_deref().unwrap()];
    let image = superspec_codec::image::decode(&image.bytes).unwrap();
    assert!(image.rgba.chunks_exact(4).all(|rgba| rgba[..3] == [255; 3]));
    assert!(image.rgba.chunks_exact(4).any(|rgba| rgba[3] == 0));
    let colors = model.geometry_lods[0].levels[0]
        .batches
        .iter()
        .filter_map(|id| {
            let draw = model.batches.iter().find(|draw| &draw.id == id)?;
            id.contains("/midtone/")
                .then(|| &model.materials[draw.material.as_deref().unwrap()])
        })
        .collect::<Vec<_>>();
    assert_eq!(colors.len(), 1);
    assert_eq!(colors[0].alpha_mode, Some(AlphaMode::Blend));
    let shade = brush
        .constant_vector("lightRamp", "shade")
        .unwrap()
        .map(|channel| superspec_types::color::byte(channel).unwrap());
    assert_ne!(
        colors[0].color,
        format!("#{:02x}{:02x}{:02x}", shade[0], shade[1], shade[2])
    );
}

#[test]
fn tussock_strands_inherit_their_fan_at_every_lod() {
    use superspec_engine::treespec::scene;
    use superspec_types::material::AlphaMode;

    let key = "@standard/trees/painterly/fescue-tussock.tree.json";
    let source = superspec_catalog::text(key).unwrap();
    let definition = parse(key, source).unwrap();
    let tussock = definition.appearance.unwrap().tussock.unwrap();
    let model = scene::tree_model(key, source, &|path| Err(path.into()), &|| false).unwrap();
    assert!(model.instances.is_empty());
    let group = &model.geometry_lods[0];
    assert_eq!(group.levels.len(), 3);
    let mut previous_faces = usize::MAX;
    for ((lod, detail), segments) in group.levels.iter().zip(&definition.lods).zip([9, 5, 3]) {
        assert_eq!(lod.batches.len(), 3);
        let draw = |part: &str| {
            model
                .batches
                .iter()
                .find(|draw| lod.batches.contains(&draw.id) && draw.id.contains(part))
                .unwrap()
        };
        let foundation = &model.materials[draw("/foundation/").material.as_deref().unwrap()];
        assert!(foundation.opacity.unwrap() > 0.);
        assert_eq!(foundation.casts_shadow, Some(false));
        let fan = draw("/fans/");
        let fan_material = &model.materials[fan.material.as_deref().unwrap()];
        assert_eq!(fan_material.alpha_mode, Some(AlphaMode::Mask));
        assert_eq!(
            fan_material
                .coverage
                .and_then(|coverage| coverage.alpha_to_coverage),
            Some(true)
        );
        assert!(
            model
                .images
                .contains_key(fan_material.texture.as_deref().unwrap())
        );
        let strands = draw("/strands/");
        let fan_bend = &fan.vertex_scalars["windBend"];
        assert_eq!(fan_bend[0], 0.);
        let strand_bend = &strands.vertex_scalars["windBend"];
        let strand_phase = &strands.vertex_scalars["windPhase"];
        let strand_pivot = &strands.vertex_vectors["windPivot"];
        assert_eq!(
            model.materials[strands.material.as_deref().unwrap()].casts_shadow,
            Some(true)
        );
        let strands = &model.meshes[&strands.mesh];
        let fans = &model.meshes[&fan.mesh];
        assert!(fans.positions.iter().any(|point| point[2] == 0.));
        let vertices = 2 * segments + 1;
        let expected = (detail.leaf_keep * tussock.count as f64).round() as usize;
        assert_eq!(strands.positions.len() / vertices, expected);
        let faces = strands.indices.len() + fans.indices.len();
        assert!(faces < previous_faces);
        previous_faces = faces;
        for start in (0..strands.positions.len()).step_by(vertices) {
            let center = |mesh: &superspec_model::instances::LocalMesh, at: usize| {
                superspec_geometry::math::lerp(mesh.positions[at], mesh.positions[at + 1], 0.5)
            };
            let root = center(strands, start);
            let parent_row = start + 2;
            let parent = center(fans, parent_row);
            assert!(
                superspec_geometry::math::length(superspec_geometry::math::sub(root, parent))
                    < 1e-12
            );
            assert_eq!(
                &strands.colors[start..start + 2],
                &fans.colors[parent_row..parent_row + 2]
            );
            assert_eq!(strands.normals[start], fans.normals[parent_row]);
            assert_eq!(strand_bend[start], 0.0625);
            assert_eq!(strand_bend[start], fan_bend[parent_row]);
            assert_eq!(
                strand_phase[start],
                fan.vertex_scalars["windPhase"][parent_row]
            );
            assert_eq!(
                strand_pivot[start],
                fan.vertex_vectors["windPivot"][parent_row]
            );
        }
    }

    let mut missing_fans: serde_json::Value = serde_json::from_str(source).unwrap();
    missing_fans["appearance"]["tussock"]
        .as_object_mut()
        .unwrap()
        .remove("fans");
    assert!(
        parse(key, &missing_fans.to_string())
            .unwrap_err()
            .to_string()
            .contains("fans")
    );
}

#[test]
fn courtyard_specimens_generate_age_specific_growth_at_planting_scale() {
    use superspec_engine::treespec::{scene, tree::TreeRepresentation};

    let read = |asset: &str| Err(format!("Unexpected companion {asset}."));
    for (look, representation) in [
        ("photographic", TreeRepresentation::Sprigs),
        ("painterly", TreeRepresentation::Gaussian),
    ] {
        let entries = [
            format!("@standard/trees/industrial-courtyard/{look}.tree.json"),
            format!("@standard/trees/industrial-courtyard/{look}-young.tree.json"),
        ];
        let [mature, young] = entries.each_ref().map(|entry| {
            let source = superspec_catalog::text(entry).unwrap();
            let definition = parse(entry, source).unwrap();
            assert_eq!(
                definition.appearance.as_ref().unwrap().representation,
                representation
            );
            assert_ne!(
                definition.meta.as_ref().unwrap()["starter"].as_bool(),
                Some(true)
            );
            let local = scene::tree_model(entry, source, &read, &|| false).unwrap();
            let manifest = local.scene(0).unwrap().manifest;
            let top = manifest
                .batches
                .iter()
                .filter(|batch| batch.id.ends_with("/lod0"))
                .map(|batch| batch.bounds[1][2])
                .fold(f64::NEG_INFINITY, f64::max);
            let skeleton = definition.skeleton(&|| false).unwrap();
            (definition, top, skeleton.len())
        });

        assert!(
            (5.4..5.8).contains(&mature.1),
            "{look} mature height: {} m",
            mature.1
        );
        assert!(
            (2.9..3.4).contains(&young.1),
            "{look} young height: {} m",
            young.1
        );
        assert!(
            mature.2 > young.2,
            "{look} mature specimen must grow more branches"
        );
        assert_eq!(mature.0.leaves.size, young.0.leaves.size);
        let trunk_aspect = |tree: &TreeDefinition| tree.trunk.radius / tree.trunk.height;
        assert!(trunk_aspect(&mature.0) > trunk_aspect(&young.0));
    }
}

#[test]
fn named_growth_is_seeded_and_survives_pruning_unrelated_rules() {
    let mut definition = parse(STREET_ENTRY, STREET).unwrap();
    let original = generate(&definition, &|| false).unwrap();
    let repeated = generate(&definition, &|| false).unwrap();
    assert_eq!(original, repeated);
    assert!(original.skeleton.len() > 100);
    assert!(original.leaf_sites.len() > 200);
    for branch in &original.skeleton[1..] {
        let parent = &original.skeleton[branch.parent.unwrap()];
        assert_eq!(parent.at(branch.attach).0, branch.points[0]);
        assert!(branch.growth_id.is_some());
    }
    assert!(original.skeleton[0].radii[0] > definition.trunk.radius);

    // Remove a separate rule and its children. Dense indices change, but the
    // retained rule still generates the same branches and same leaf anchors.
    let growth = &mut definition.growth;
    growth.rules.remove("twig");
    growth.foliage.as_mut().unwrap().rules.remove("twig");
    let edited = generate(&definition, &|| false).unwrap();
    let geometry = |plant: &GeneratedTree| {
        plant
            .skeleton
            .iter()
            .filter(|branch| branch.rule.as_deref() == Some("shoot"))
            .map(|branch| (branch.growth_id, branch.points.clone()))
            .collect::<BTreeMap<_, _>>()
    };
    let sites = |plant: &GeneratedTree| {
        plant
            .leaf_sites
            .iter()
            .filter(|site| plant.skeleton[site.branch].rule.as_deref() == Some("shoot"))
            .map(|site| (site.id, (site.transform, site.rank)))
            .collect::<BTreeMap<_, _>>()
    };
    assert!(edited.skeleton.len() < original.skeleton.len());
    assert_eq!(geometry(&edited), geometry(&original));
    assert_eq!(sites(&edited), sites(&original));
}

#[test]
fn foliage_density_changes_the_leaf_sites_and_keeps_the_wood() {
    let mut definition = parse(STREET_ENTRY, STREET).unwrap();
    let original = generate(&definition, &|| false).unwrap();
    definition.growth.foliage.as_mut().unwrap().density = 0.25;
    let sparse = generate(&definition, &|| false).unwrap();
    assert!(sparse.leaf_sites.len() < original.leaf_sites.len() / 2);
    let sites: BTreeMap<_, _> = original
        .leaf_sites
        .iter()
        .map(|site| (&site.id, site))
        .collect();
    for site in &sparse.leaf_sites {
        let before = sites[&site.id];
        assert_eq!(site.transform, before.transform);
        assert_eq!(site.rank, before.rank);
    }
    assert_eq!(sparse.part_keys[0], original.part_keys[0]);
    assert_eq!(sparse.meshes[0], original.meshes[0]);
    definition.growth.foliage.as_mut().unwrap().density = 0.;
    let bare = generate(&definition, &|| false).unwrap();
    assert_eq!(bare.skeleton, original.skeleton);
    assert!(bare.leaf_sites.is_empty() && bare.shadow.is_none());
    let source = serde_json::to_string(&definition).unwrap();
    let scene = superspec_engine::treespec::scene::tree_model(
        STREET_ENTRY,
        &source,
        &|p| Err(p.into()),
        &|| false,
    )
    .unwrap();
    assert!(
        scene
            .batches
            .iter()
            .all(|batch| !batch.id.contains("/leaves/"))
    );
}

#[test]
fn growth_rules_report_cycles_and_pruning_cannot_skip_a_thin_box() {
    let mut definition = parse(STREET_ENTRY, STREET).unwrap();
    definition.growth.rules.get_mut("limb").unwrap().parent = "twig".into();
    let error = definition.check().unwrap_err();
    assert!(error.to_string().contains("/growth/rules/limb/parent"));
    assert!(error.to_string().contains("cycle"));

    let mut definition = parse(STREET_ENTRY, STREET).unwrap();
    let before = definition.skeleton(&|| false).unwrap();
    // Place a 2 cm box around the interior of a trunk limb's third segment.
    // Both of the segment's original endpoints are outside the box.
    let limb = &before[1];
    let center = std::array::from_fn(|i| (limb.points[2][i] + limb.points[3][i]) * 0.5);
    let growth = &mut definition.growth;
    growth
        .prune
        .push(superspec_engine::treespec::tree::PruningBox {
            min: center.map(|v| v - 0.01),
            max: center.map(|v| v + 0.01),
        });
    let after = definition.skeleton(&|| false).unwrap();
    let clipped = after
        .iter()
        .find(|branch| branch.growth_id == limb.growth_id)
        .unwrap();
    assert!(clipped.pruned);
    assert_eq!(clipped.points.len(), 4);
    assert!(clipped.length < limb.length);
    for sibling in &before[2..12] {
        let survivor = after
            .iter()
            .find(|branch| branch.growth_id == sibling.growth_id)
            .unwrap();
        assert_eq!(sibling.points, survivor.points);
    }
}

#[test]
fn procedural_sprigs_keep_their_sites_and_bark_maps_reach_the_scene() {
    use superspec_engine::treespec::scene;
    let definition = parse(STREET_ENTRY, STREET).unwrap();
    let plant = generate(&definition, &|| false).unwrap();
    let near_wood = &plant.meshes[plant.lods[0].trunk];
    let far_wood = &plant.meshes[plant.lods[2].trunk];
    // Ring four survives the far tier and starts at the same seam vertex.
    let near_seam = 4 * (12 + 1);
    let far_seam = 5 + 1;
    assert_eq!(near_wood.positions[near_seam], far_wood.positions[far_seam]);
    assert_eq!(near_wood.uvs[near_seam], far_wood.uvs[far_seam]);
    assert_eq!(near_wood.uvs[12][0], 3.);
    let model = scene::tree_model(STREET_ENTRY, STREET, &|p| Err(p.into()), &|| false).unwrap();
    let bark = &model.materials["street-bark"];
    let far_bark = &bark
        .lods
        .last()
        .expect("shipped bark defines distant tiles")
        .material;
    let far_tile = &model.images[far_bark.texture.as_ref().unwrap()];
    assert!(far_tile.pixels < model.images[bark.texture.as_ref().unwrap()].pixels);
    assert_eq!(bark.casts_shadow, far_bark.casts_shadow);
    assert!(far_bark.texture_samplers.is_empty());
    for map in [
        &bark.texture,
        &bark.normal_texture,
        &bark.metallic_roughness_texture,
    ] {
        let bytes = &model.images[map.as_ref().unwrap()].bytes;
        let decoded = superspec_codec::image::decode(bytes).unwrap();
        assert_eq!([decoded.width, decoded.height], [256; 2]);
        assert!(
            decoded
                .rgba
                .chunks_exact(4)
                .any(|p| p != &decoded.rgba[0..4])
        );
    }
    let roughness = superspec_codec::image::decode(
        &model.images[bark.metallic_roughness_texture.as_ref().unwrap()].bytes,
    )
    .unwrap();
    let (low, high) = (32..224)
        .map(|x| roughness.rgba[4 * (128 * 256 + x) + 1])
        .fold((255u8, 0u8), |(low, high), value| {
            (low.min(value), high.max(value))
        });
    assert!(
        high - low > 20,
        "Furrow detail must survive away from the atlas border."
    );
    assert_eq!(
        model.materials["street-sprigs"].live[0].id,
        "diffuseTransmission"
    );
    let mesh = |level| {
        let id = format!("/leaves/lod{level}");
        let batch = model
            .batches
            .iter()
            .find(|batch| batch.id.ends_with(&id))
            .unwrap();
        &model.meshes[&batch.mesh]
    };
    let near = mesh(0);
    let far = mesh(1);
    assert_eq!(near.positions.len(), plant.leaf_sites.len() * 4);
    assert_eq!(
        far.positions.len(),
        (plant.leaf_sites.len() as f64 * 0.58).round() as usize * 4
    );
    assert_eq!(&near.positions[..far.positions.len()], &far.positions);
    assert_eq!(&near.uvs[..far.uvs.len()], &far.uvs);
    let scene = model.scene(0).unwrap();
    assert!(scene.manifest.colliders.is_empty());
    assert_eq!(scene.manifest.geometry_lods.len(), 1);
}

fn fixtures() -> Vec<(TreeDefinition, GeneratedTree)> {
    [
        ("shrub", SHRUB),
        ("broadleaf", BROADLEAF),
        ("conifer", CONIFER),
    ]
    .into_iter()
    .map(|(name, text)| {
        let definition = parse(&format!("{name}.tree.json"), text).unwrap();
        let tree = generate(&definition, &|| false).unwrap();
        (definition, tree)
    })
    .collect()
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn norm(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}
fn close(a: f64, b: f64, tolerance: f64) -> bool {
    (a - b).abs() <= tolerance
}

#[test]
fn industrial_street_tree_binds_the_baked_transmission_mask_only_to_sprigs() {
    use superspec_engine::treespec::scene;
    use superspec_types::material::LiveArgument;

    let entry = STREET_ENTRY;
    let source = STREET;
    let read = |path: &str| Err(format!("Unexpected companion {path}."));
    let model = scene::tree_model(entry, source, &read, &|| false).unwrap();
    let leaf = &model.materials["street-sprigs"];
    let operation = &leaf.live[0];
    assert_eq!(operation.id, "diffuseTransmission");
    assert_eq!(operation.version, 2);
    assert_eq!(
        operation.arguments["strength"],
        LiveArgument::Constant { value: 0.28 }
    );
    let LiveArgument::Texture {
        texture,
        channel,
        scale,
        offset,
    } = &operation.arguments["mask"]
    else {
        panic!("The stem mask should bake over the sprig atlas.");
    };
    assert_ne!(leaf.texture.as_ref(), Some(texture));
    let image = superspec_codec::image::decode(&model.images[texture].bytes).unwrap();
    assert_eq!([image.width, image.height], [256; 2]);
    let at = |x: usize, y: usize| {
        f64::from(image.rgba[(y * image.width + x) * 4 + usize::from(*channel)]) / 255. * scale
            + offset
    };
    // In atlas row 0, y=0.5 places the stem at x=0.5 - 1.5*0.047*0.25.
    assert!(at(30, 32) < 0.25 && at(18, 32) > 0.95);
    assert!(
        model
            .materials
            .values()
            .filter(|material| material.id != leaf.id)
            .all(|material| material.live.is_empty())
    );
    assert!(
        model
            .batches
            .iter()
            .filter(|batch| batch.id.contains("/leaves/"))
            .all(|batch| batch.material.as_deref() == Some(&leaf.id))
    );
    #[cfg(feature = "authoring")]
    {
        let without_material = source.replace(
            "\"leafTransmission\": \"@standard/foliage/courtyard-leaf.material.ts\",",
            "",
        );
        let unbound = scene::tree_model(entry, &without_material, &read, &|| false).unwrap();
        let active = &model.tree_transport[0].tree;
        let inactive = &unbound.tree_transport[0].tree;
        assert_eq!(active.crown.len(), inactive.crown.len());
        assert_eq!(active.bark_positions, inactive.bark_positions);
        for (active, inactive) in active.crown.iter().zip(&inactive.crown) {
            assert_eq!(active.coverage, inactive.coverage);
            assert_eq!(inactive.transmittance, [0.; 3]);
        }
        assert!(active.crown.iter().any(|cell| cell.transmittance[1] > 0.));
        assert_ne!(active.identity, inactive.identity);
    }
    let scene = model.scene(0).unwrap();
    assert!(
        scene
            .manifest
            .assets
            .iter()
            .any(|asset| &asset.id == texture)
    );
    assert!(scene.manifest.colliders.is_empty());

    let missing = source.replace("courtyard-leaf.material.ts", "absent.material.ts");
    let error = scene::dependencies(entry, &missing).unwrap_err();
    assert!(error.contains(&format!("{entry}/appearance/leafTransmission")));
}

#[test]
fn courtyard_trees_share_a_planting_envelope_and_use_distinct_crown_topology() {
    use superspec_engine::treespec::{scene, tree::TreeRepresentation};
    use superspec_types::{batch::Collision, material::AlphaMode};

    let photo = parse("courtyard-photographic.tree.json", COURTYARD_PHOTO).unwrap();
    let paint = parse("courtyard-painterly.tree.json", COURTYARD_PAINT).unwrap();
    let skeleton = photo.skeleton(&|| false).unwrap();
    assert_eq!(skeleton, paint.skeleton(&|| false).unwrap());
    assert_eq!(skeleton[0].points[0], [0.; 3]);
    assert_eq!(
        paint.appearance.as_ref().unwrap().representation,
        TreeRepresentation::Gaussian,
    );

    let calls = Cell::new(0);
    let local_leaf = "relocated/trees/courtyard-leaf-cluster.png";
    let asset = |path: &str| {
        assert_eq!(path, local_leaf);
        calls.set(calls.get() + 1);
        Ok(LEAF_BYTES.into())
    };
    let image = superspec_codec::image::decode(LEAF_BYTES).unwrap();
    let coverage = image.rgba.chunks_exact(4).filter(|p| p[3] >= 128).count();
    assert_eq!([image.width, image.height], [256; 2]);
    assert!(
        (12000..26000).contains(&coverage),
        "{coverage} covered pixels"
    );
    let build = |name: &str, source: &str, expected_distances: &[f64], companions: &[&str]| {
        assert_eq!(scene::dependencies(name, source).unwrap(), companions);
        let model = scene::tree_model(name, source, &asset, &|| false).unwrap();
        for (key, mesh) in &model.meshes {
            assert!(
                mesh.indices.chunks_exact(3).all(|triangle| {
                    mapped_triangle([0, 1, 2].map(|i| mesh.uvs[triangle[i] as usize]))
                }),
                "{name}: collapsed delivered UVs on {key}"
            );
        }
        let scene = model.scene(4).unwrap();
        let mut top = 0.0_f64;
        for batch in &scene.manifest.batches {
            let [min, max] = batch.bounds;
            assert!(min[..2].iter().all(|v| *v >= -2.35), "{min:?}");
            assert!(max[..2].iter().all(|v| *v <= 2.35), "{max:?}");
            top = top.max(max[2]);
        }
        assert!((4.0..=5.55).contains(&top), "{top} m to canopy top");
        let distances: Vec<_> = scene.manifest.geometry_lods[0]
            .levels
            .iter()
            .map(|lod| lod.distance)
            .collect();
        assert_eq!(distances.as_slice(), expected_distances);
        assert!(scene.manifest.colliders.is_empty());
        assert!(
            scene
                .manifest
                .batches
                .iter()
                .all(|batch| batch.collision == Collision::None)
        );
        for companion in companions {
            assert!(
                scene
                    .manifest
                    .assets
                    .iter()
                    .any(|asset| asset.id == *companion)
            );
        }
        model
    };
    let catalog_source = COURTYARD_PHOTO.replace("./courtyard-leaf-cluster.png", COURTYARD_LEAVES);
    assert_eq!(
        scene::dependencies(&photo.source, &catalog_source).unwrap(),
        [COURTYARD_LEAVES]
    );
    let photographic = build(
        "relocated/trees/courtyard-photographic.tree.json",
        COURTYARD_PHOTO,
        &[0., 10., 22.],
        &[local_leaf],
    );
    let painterly = build(&paint.source, COURTYARD_PAINT, &[0., 10., 22., 45.], &[]);
    assert_eq!(
        calls.get(),
        1,
        "only the fixed leaf cards require a source image"
    );
    assert!(
        photographic
            .batches
            .iter()
            .all(|batch| batch.foliage.is_none())
    );
    assert_eq!(
        photographic
            .batches
            .iter()
            .filter(|batch| batch.id.contains("/leaves/"))
            .count(),
        3
    );
    assert!(
        photographic
            .batches
            .iter()
            .all(|batch| !batch.id.contains("/hull/"))
    );
    let normal_map = "treespec/gaussian/leaf-strokes-normal.png";
    let pigment_map = "treespec/gaussian/leaf-strokes-pigment.png";
    for level in ["/hull/lod2", "/hull/lod3"] {
        let hull = painterly
            .batches
            .iter()
            .find(|batch| batch.id.ends_with(level))
            .expect("a coarse Gaussian tier carries a backing hull");
        let material = &painterly.materials[hull.material.as_ref().unwrap()];
        assert_eq!(material.normal_texture.as_deref(), Some(normal_map));
        assert_eq!(material.texture.as_deref(), Some(pigment_map));
    }
    let stroke_tile = superspec_codec::image::decode(&painterly.images[normal_map].bytes).unwrap();
    assert!(stroke_tile.rgba.chunks_exact(4).any(|pixel| {
        (i16::from(pixel[0]) - 128).abs() > 20 || (i16::from(pixel[1]) - 128).abs() > 20
    }));
    let pigment_tile =
        superspec_codec::image::decode(&painterly.images[pigment_map].bytes).unwrap();
    assert_eq!(
        [pigment_tile.width, pigment_tile.height],
        [stroke_tile.width, stroke_tile.height],
    );
    assert!(
        pigment_tile
            .rgba
            .chunks_exact(4)
            .any(|p| p[0].saturating_sub(p[2]) > 8)
    );
    let brush = painterly
        .batches
        .iter()
        .find(|batch| batch.id.ends_with("/leaves/lod0"))
        .unwrap();
    let brush_material = &painterly.materials[brush.material.as_ref().unwrap()];
    let read_brush_image = |path: &Option<String>| {
        superspec_codec::image::decode(&painterly.images[path.as_ref().unwrap()].bytes).unwrap()
    };
    let pigment = read_brush_image(&brush_material.texture);
    let normals = read_brush_image(&brush_material.normal_texture);
    let occlusion = read_brush_image(&brush_material.occlusion_texture);
    for image in [&normals, &occlusion] {
        assert_eq!([image.width, image.height], [pigment.width, pigment.height]);
    }
    assert!(
        pigment
            .rgba
            .chunks_exact(4)
            .any(|p| p[3] > 128 && p[0] != p[2])
    );
    assert!(
        normals
            .rgba
            .chunks_exact(4)
            .any(|p| p[1].abs_diff(128) > 25)
    );
    assert!(occlusion.rgba.chunks_exact(4).any(|p| p[0] < 200));
    let brush_mesh = &painterly.meshes[&brush.mesh];
    let near = &painterly.geometry_lods[0].levels[0];
    let reduced = near.reduced_batches.as_ref().unwrap();
    assert!(near.batches.contains(&brush.id));
    assert!(!reduced.contains(&brush.id));
    assert!(reduced.iter().any(|id| id.ends_with("/bark/lod0")));
    assert!(reduced.iter().all(|id| !id.contains("/interior/")));
    let patterned = painterly
        .batches
        .iter()
        .find(|batch| reduced.contains(&batch.id) && batch.id.ends_with("/patterned-leaves/lod0"))
        .unwrap();
    let patterned_mesh = &painterly.meshes[&patterned.mesh];
    assert!(patterned_mesh.indices.len() < brush_mesh.indices.len() / 3);
    assert!(!brush.vertex_vectors.contains_key("cardCenter"));
    let centers = &patterned.vertex_vectors["cardCenter"];
    let planes = &patterned.vertex_vectors["cardPlane"];
    assert_eq!(centers.len(), patterned_mesh.positions.len());
    assert_eq!(planes.len(), patterned_mesh.positions.len());
    for ((points, centers), planes) in patterned_mesh
        .positions
        .chunks_exact(4)
        .zip(centers.chunks_exact(4))
        .zip(planes.chunks_exact(4))
    {
        assert!(centers.iter().all(|center| center == &centers[0]));
        assert!(planes.iter().all(|plane| plane == &planes[0]));
        assert!((planes[0].iter().map(|axis| axis * axis).sum::<f32>() - 1.).abs() < 1e-6);
        for axis in 0..3 {
            let midpoint = (points[0][axis] + points[2][axis]) * 0.5;
            assert!((f64::from(centers[0][axis]) - midpoint).abs() < 1e-5);
        }
        for point in points {
            let off_plane: f64 = (0..3)
                .map(|axis| {
                    (point[axis] - f64::from(centers[0][axis])) * f64::from(planes[0][axis])
                })
                .sum();
            assert!(off_plane.abs() < 1e-5);
        }
    }
    let patterned_material = &painterly.materials[patterned.material.as_ref().unwrap()];
    assert_eq!(patterned_material.alpha_mode, Some(AlphaMode::Mask));
    assert_eq!(
        patterned_material
            .coverage
            .and_then(|coverage| coverage.grazing_fade),
        Some([58., 80.])
    );
    let patterned_pigment = read_brush_image(&patterned_material.texture);
    let patterned_normals = read_brush_image(&patterned_material.normal_texture);
    assert_eq!(
        [patterned_pigment.width, patterned_pigment.height],
        [patterned_normals.width, patterned_normals.height]
    );
    assert!(
        patterned_normals
            .rgba
            .chunks_exact(4)
            .any(|pixel| pixel[0].abs_diff(128) > 25)
    );
    assert!(
        patterned_pigment
            .rgba
            .chunks_exact(4)
            .any(|pixel| pixel[3] == 0)
    );
    assert!(
        patterned_pigment
            .rgba
            .chunks_exact(4)
            .any(|pixel| pixel[3] > 128)
    );
    for quad in brush_mesh.uvs.chunks_exact(4) {
        let u = (quad[0][0] + quad[2][0]) * 0.5;
        let v = (quad[0][1] + quad[2][1]) * 0.5;
        let column = (u * pigment.width as f64) as usize;
        let row = ((1. - v) * pigment.height as f64) as usize;
        assert!(
            pigment.rgba[(row * pigment.width + column) * 4 + 3] > 128,
            "the brush UV must land in its covered leaf cell after converting to PNG rows"
        );
    }
    let mut fallback = serde_json::from_str::<serde_json::Value>(COURTYARD_PAINT).unwrap();
    fallback["appearance"]
        .as_object_mut()
        .unwrap()
        .remove("hull");
    let fallback =
        scene::tree_model(&paint.source, &fallback.to_string(), &asset, &|| false).unwrap();
    let coarse = fallback
        .batches
        .iter()
        .find(|batch| batch.id.ends_with("/hull/lod3"))
        .unwrap();
    let coarse = &fallback.materials[coarse.material.as_ref().unwrap()];
    assert_eq!(coarse.normal_texture.as_deref(), Some(normal_map));
    assert_ne!(coarse.color, "#ffffff");
    assert!(
        painterly.batches.iter().any(|batch| {
            batch.id.contains("/leaves/")
                && batch.foliage.is_none()
                && batch.material.as_ref().is_some_and(|material| {
                    painterly.materials[material]
                        .texture
                        .as_ref()
                        .is_some_and(|mask| painterly.images.contains_key(mask))
                })
        }),
        "Gaussian brush marks must carry their actual opacity image to ordinary readers"
    );
    let near_cards = photographic
        .batches
        .iter()
        .find(|batch| batch.id.ends_with("/leaves/lod0"))
        .unwrap();
    let material = &photographic.materials[near_cards.material.as_ref().unwrap()];
    assert_eq!(material.alpha_mode, Some(AlphaMode::Mask));
    assert_eq!(material.double_sided, Some(true));
    assert_eq!(photographic.meshes[&near_cards.mesh].indices.len(), 18);
    for batch in photographic
        .batches
        .iter()
        .filter(|batch| batch.id.ends_with("/bark/lod0"))
    {
        assert!(
            painterly.meshes.contains_key(&batch.mesh),
            "shared bark key {}",
            batch.mesh
        );
    }

    let mask = |_: &str| Err("test companion missing".to_owned());
    let err = scene::tree_model(&photo.source, &catalog_source, &mask, &|| false).unwrap_err();
    assert!(
        err.contains(COURTYARD_LEAVES) && err.contains("test companion missing"),
        "{err}"
    );
}

#[test]
fn an_authored_tree_placement_reuses_geometry_and_palettes() {
    use superspec_engine::treespec::scene;
    use superspec_geometry::math::Matrix;
    use superspec_types::diagnostic::SourceLocation;

    let source = SourceLocation {
        line: 8,
        column: 1,
        offset: 0,
        end: None,
    };
    let tree = scene::tree_model(
        "courtyard-photographic.tree.json",
        COURTYARD_PHOTO,
        &|_| Ok(LEAF_BYTES.into()),
        &|| false,
    )
    .unwrap();
    let placement = Matrix::placement([3., -4., 0.2], [0., 0., 90.], [0.88; 3]).unwrap();
    let placed = scene::place_tree(&tree, "east-tree", placement, &source).unwrap();
    assert!(
        placed
            .meshes
            .iter()
            .all(|(key, mesh)| std::sync::Arc::ptr_eq(mesh, &tree.meshes[key]))
    );
    assert_eq!(placed.materials, tree.materials);
    assert!(
        placed
            .batches
            .iter()
            .all(|batch| batch.object_id == "east-tree" && batch.source.line == 8)
    );
    let trunk = placed
        .batches
        .iter()
        .find(|batch| batch.id.ends_with("/bark/lod0"))
        .unwrap();
    assert_eq!(trunk.placements[0].translation, [3., -4., 0.2]);
    assert!(placed.scene(4).is_ok());
}

#[test]
fn skeletons_taper_attach_and_stay_in_their_envelope() {
    for (definition, tree) in fixtures() {
        let id = &definition.id;
        let stems: Vec<_> = tree.skeleton.iter().filter(|b| b.level == 0).collect();
        assert_eq!(stems.len(), definition.trunk.count, "{id}");
        assert!(
            close(stems[0].length, definition.trunk.height, 1e-9),
            "{id}"
        );
        assert!(close(stems[0].radii[0], definition.trunk.radius, 1e-12));
        let mut levels = BTreeMap::<usize, usize>::new();
        let mut pruned = 0;
        for (index, branch) in tree.skeleton.iter().enumerate() {
            assert_eq!(branch.id, index);
            *levels.entry(branch.level).or_default() += 1;
            assert_eq!(branch.points.len(), branch.radii.len());
            assert!(branch.points.len() >= 2 && branch.length > 0.);
            // Taper: the radius never grows toward the tip, and the tip is the stated share.
            assert!(
                branch.radii.windows(2).all(|pair| pair[1] <= pair[0]),
                "{id} branch {index}"
            );
            let measured: f64 = branch
                .points
                .windows(2)
                .map(|p| norm(sub(p[1], p[0])))
                .sum();
            assert!(close(measured, branch.length, 1e-9));
            pruned += branch.pruned as usize;
            let Some(parent) = branch.parent else {
                assert!(close(
                    *branch.radii.last().unwrap(),
                    definition.trunk.radius * definition.trunk.tip,
                    1e-12
                ));
                continue;
            };
            assert!(parent < index, "parents come first");
            let parent = &tree.skeleton[parent];
            let level = &definition.growth.rules[branch.rule.as_deref().unwrap()].shape;
            assert_eq!(branch.level, parent.level + 1);
            assert!(branch.attach >= level.start - 1e-12 && branch.attach <= level.end + 1e-12);
            // Attachment: the branch starts on its parent's centre line, no thicker than it.
            let (point, _, radius) = parent.at(branch.attach);
            assert!(
                norm(sub(branch.points[0], point)) < 1e-9,
                "{id} branch {index} is attached"
            );
            assert!(close(branch.radii[0], radius * level.radius, 1e-12));
            assert!(branch.radii[0] <= radius);
            assert!(close(
                *branch.radii.last().unwrap(),
                branch.radii[0] * level.tip,
                1e-12
            ));
            // Its start lies on the parent's polyline, checked without `at`.
            let on_parent = parent.points.windows(2).any(|pair| {
                let (edge, to) = (sub(pair[1], pair[0]), sub(point, pair[0]));
                let t = (dot(to, edge) / dot(edge, edge)).clamp(0., 1.);
                norm(sub(to, edge.map(|v| v * t))) < 1e-9
            });
            assert!(on_parent);
            let envelope = definition.envelope.as_ref().unwrap();
            for point in &branch.points {
                assert!(
                    inside(envelope, *point, 1e-6),
                    "{id} branch {index} leaves the envelope at {point:?}"
                );
            }
            assert!(
                branch.length <= parent.length * level.length[0].max(level.length[1]) * 1.15 + 1e-9
            );
        }
        assert_eq!(
            levels.len(),
            definition.growth.rules.len() + 1,
            "{id} grows every level: {levels:?}"
        );
        assert!(pruned > 0, "{id}: the envelope cuts some branches");
        // No level can hold more than count times its parents.
        for (depth, level) in definition
            .growth
            .rules
            .values()
            .map(|rule| &rule.shape)
            .enumerate()
        {
            assert!(levels[&(depth + 1)] <= levels[&depth] * level.count);
            assert!(
                levels[&(depth + 1)] >= levels[&depth],
                "{id} level {} is sparse: {levels:?}",
                depth + 1
            );
        }
    }
}

/// The envelope test written out again, with a tolerance.
fn inside(envelope: &Envelope, p: [f64; 3], slack: f64) -> bool {
    match envelope {
        Envelope::Ellipsoid { center, radii } => {
            (0..3)
                .map(|a| ((p[a] - center[a]) / radii[a]).powi(2))
                .sum::<f64>()
                <= 1. + slack
        }
        Envelope::Cone { base, top, radius } => {
            p[2] >= base - slack
                && p[2] <= top + slack
                && (p[0] * p[0] + p[1] * p[1]).sqrt()
                    <= radius * (top - p[2]) / (top - base) + slack
        }
    }
}

#[test]
fn bark_tubes_have_metric_coordinates_and_the_counts_their_rings_imply() {
    for (definition, tree) in fixtures() {
        let id = &definition.id;
        for (index, lod) in tree.lods.iter().enumerate() {
            let rings = |points: usize| (points - 1).div_ceil(lod.ring_step) + 1;
            let radial = lod.radial_segments;
            let mut expected = [(0usize, 0usize); 2];
            for branch in &tree.skeleton {
                let part = if branch.level == 0 {
                    0
                } else if branch.level <= lod.max_level {
                    1
                } else {
                    continue;
                };
                let count = rings(branch.points.len());
                // Rings have a seam, and the planar end needs its own rim and center.
                expected[part].0 += count * (radial + 1) + radial + 1;
                expected[part].1 += (count - 1) * radial * 2 + radial;
            }
            let trunk = &tree.meshes[lod.trunk];
            trunk.validate().unwrap();
            assert_eq!(trunk.id, format!("trunk/lod{index}"));
            assert_eq!(
                (trunk.positions.len(), trunk.triangles()),
                expected[0],
                "{id} trunk lod {index}"
            );
            match lod.branches {
                Some(mesh) => {
                    let mesh = &tree.meshes[mesh];
                    mesh.validate().unwrap();
                    assert_eq!(
                        (mesh.positions.len(), mesh.triangles()),
                        expected[1],
                        "{id} branches lod {index}"
                    );
                    assert_eq!(mesh.material_slot, "bark");
                }
                None => assert_eq!(expected[1], (0, 0)),
            }
        }
        // Every bark vertex sits one radius from its branch's centre line, and its texture
        // coordinates are meters: along the branch, and around its base girth.
        let lod = &tree.lods[0];
        for mesh in [Some(lod.trunk), lod.branches]
            .into_iter()
            .flatten()
            .map(|i| &tree.meshes[i])
        {
            let mut furthest = BTreeMap::<usize, [f64; 2]>::new();
            for vertex in 0..mesh.positions.len() {
                let branch = &tree.skeleton[mesh.scalars[ELEMENT][vertex] as usize];
                let t = mesh.scalars[HEIGHT_RATIO][vertex];
                let (centre, _, radius) = branch.at(t);
                let offset = norm(sub(mesh.positions[vertex], centre));
                assert!(
                    offset < 1e-9 || close(offset, radius, 1e-9),
                    "{id}: {offset} against {radius}"
                );
                if mesh.uvs[vertex][0] >= 0. {
                    assert!(close(mesh.uvs[vertex][1], t * branch.length, 1e-9));
                    let entry = furthest.entry(branch.id).or_default();
                    *entry = [
                        entry[0].max(mesh.uvs[vertex][0]),
                        entry[1].max(mesh.uvs[vertex][1]),
                    ];
                }
                assert_eq!(mesh.scalars[LEVEL][vertex], branch.level as f64);
                assert_eq!(mesh.vectors[PIVOT][vertex], branch.points[0]);
                assert!(close(
                    mesh.scalars[BEND_WEIGHT][vertex],
                    branch.bend_at(t),
                    1e-12
                ));
                assert!(close(norm(mesh.normals[vertex]), 1., 1e-9));
            }
            for (branch, [around, along]) in furthest {
                let branch = &tree.skeleton[branch];
                assert!(close(around, std::f64::consts::TAU * branch.radii[0], 1e-9));
                assert!(close(along, branch.length, 1e-9));
            }
            // Outward faces: each triangle's normal agrees with its vertices' normals.
            for triangle in mesh.indices.chunks_exact(3) {
                let ids = [0, 1, 2].map(|i| triangle[i] as usize);
                let [a, b, c] = ids.map(|i| mesh.positions[i]);
                let uv = ids.map(|i| mesh.uvs[i]);
                assert!(mapped_triangle(uv), "{id}: collapsed bark UVs {uv:?}");
                if ids.iter().all(|&i| mesh.scalars[HEIGHT_RATIO][i] == 1.) {
                    for i in 0..3 {
                        let next = (i + 1) % 3;
                        let delta = sub(mesh.positions[ids[i]], mesh.positions[ids[next]]);
                        let [u, v] = std::array::from_fn(|axis| uv[i][axis] - uv[next][axis]);
                        assert!(
                            close(norm(delta), u.hypot(v), 1e-9),
                            "{id}: cap UVs preserve meters"
                        );
                    }
                }
                let (e1, e2) = (sub(b, a), sub(c, a));
                let face = [
                    e1[1] * e2[2] - e1[2] * e2[1],
                    e1[2] * e2[0] - e1[0] * e2[2],
                    e1[0] * e2[1] - e1[1] * e2[0],
                ];
                if norm(face) > 1e-12 {
                    let mean: [f64; 3] = std::array::from_fn(|axis| {
                        triangle
                            .iter()
                            .map(|i| mesh.normals[*i as usize][axis])
                            .sum()
                    });
                    assert!(dot(face, mean) > 0., "{id}: a bark triangle faces inward");
                }
            }
        }
    }
}

#[test]
fn wind_weights_grow_outward_and_join_without_a_step() {
    for (definition, tree) in fixtures() {
        let mut most = 0f64;
        for branch in &tree.skeleton {
            assert!(
                branch.bend[0] >= 0. && branch.bend[1] > branch.bend[0] && branch.bend[1] <= 1.
            );
            most = most.max(branch.bend[1]);
            match branch.parent {
                None => assert_eq!(
                    branch.bend[0], 0.,
                    "{}: the ground does not move",
                    definition.id
                ),
                Some(parent) => {
                    let parent = &tree.skeleton[parent];
                    let t = branch.attach;
                    let expected = parent.bend[0] + (parent.bend[1] - parent.bend[0]) * t * t;
                    assert!(close(branch.bend[0], expected, 1e-12));
                }
            }
        }
        assert_eq!(most, 1.);
    }
}

#[test]
fn leaves_sit_on_branches_and_shade_normals_point_out_of_the_canopy() {
    for (definition, tree) in fixtures() {
        let id = &definition.id;
        let leaves = &tree.leaves;
        assert!(
            leaves.len() > 200,
            "{id} has {} leaf clusters",
            leaves.len()
        );
        let mut outward = 0;
        let hull_centre = CanopyField::new(&tree.canopy.blobs, definition.leaves.size[1])
            .unwrap()
            .origin;
        for index in 0..leaves.len() {
            let transform = leaves.transforms[index];
            let root = leaves.vectors[ROOT][index];
            assert_eq!(transform[3], root);
            let size = norm(transform[1]);
            assert!(
                size >= definition.leaves.size[0] - 1e-9
                    && size <= definition.leaves.size[1] + 1e-9
            );
            for (first, second) in [(0, 1), (1, 2), (0, 2)] {
                assert!(dot(transform[first], transform[second]).abs() < 1e-9);
                assert!(close(norm(transform[first]), size, 1e-9));
            }
            // The cluster hangs from a branch of a leaf-bearing level, within its radius.
            let level = leaves.scalars[LEVEL][index] as usize;
            assert!(level >= definition.leaves.level);
            let pivot = leaves.vectors[PIVOT][index];
            let nearest = tree
                .skeleton
                .iter()
                .filter(|b| b.level == level && b.points[0] == pivot)
                .flat_map(|b| b.points.windows(2))
                .map(|pair| {
                    let (edge, to) = (sub(pair[1], pair[0]), sub(root, pair[0]));
                    let t = (dot(to, edge) / dot(edge, edge)).clamp(0., 1.);
                    norm(sub(to, edge.map(|v| v * t)))
                })
                .fold(f64::INFINITY, f64::min);
            assert!(
                nearest < 1e-9,
                "{id}: a leaf cluster floats {nearest} m from its branch"
            );
            let limb = &tree.skeleton[leaves.scalars[CLUSTER][index] as usize];
            assert!(limb.level <= 1);
            let shade = leaves.vectors[SHADE_NORMAL][index];
            assert!(close(norm(shade), 1., 1e-9));
            let centre: [f64; 3] = std::array::from_fn(|a| root[a] + 0.5 * transform[1][a]);
            // Out of the canopy hull, whose rays leave from the limb balls' weighted centre.
            outward += (dot(shade, sub(centre, hull_centre)) > 0.) as usize;
            for name in [THRESHOLD, VARIATION, BEND_WEIGHT] {
                assert!((0. ..=1.).contains(&leaves.scalars[name][index]), "{name}");
            }
        }
        assert!(
            outward as f64 >= 0.97 * leaves.len() as f64,
            "{id}: {outward} of {} shade normals face out",
            leaves.len()
        );
        // Lit from above, the canopy's top is light and its underside dark.
        let lit = |high: bool| {
            let picked: Vec<f64> = (0..leaves.len())
                .filter(|i| {
                    (leaves.vectors[ROOT][*i][2]
                        > tree.canopy.center[2] + 0.5 * tree.canopy.radii[2])
                        == high
                })
                .filter(|i| {
                    high || leaves.vectors[ROOT][*i][2]
                        < tree.canopy.center[2] - 0.5 * tree.canopy.radii[2]
                })
                .map(|i| leaves.vectors[SHADE_NORMAL][i][2])
                .collect();
            picked.iter().sum::<f64>() / picked.len() as f64
        };
        assert!(
            lit(true) > 0.3 && lit(false) < 0.,
            "{id}: top {} underside {}",
            lit(true),
            lit(false)
        );
        assert!(!tree.canopy.blobs.is_empty());
        for blob in &tree.canopy.blobs {
            assert!(tree.skeleton[blob.branch].level <= 1 && blob.radius.is_finite());
        }
    }
}

/// Crossings of the ray from `p` along +X with the triangles of a mesh (Moller-Trumbore).
fn crossings(mesh: &superspec_engine::treespec::FoliageMesh, p: [f64; 3]) -> usize {
    let cross = |a: [f64; 3], b: [f64; 3]| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
    let direction = [1., 0.0001, 0.0002];
    mesh.indices
        .chunks_exact(3)
        .filter(|t| {
            let [a, b, c] = [0, 1, 2].map(|i| mesh.positions[t[i] as usize]);
            let (e1, e2) = (sub(b, a), sub(c, a));
            let h = cross(direction, e2);
            let det = dot(e1, h);
            if det.abs() < 1e-14 {
                return false;
            }
            let s = sub(p, a);
            let u = dot(s, h) / det;
            let q = cross(s, e1);
            let v = dot(direction, q) / det;
            u >= 0. && v >= 0. && u + v <= 1. && dot(e2, q) / det > 0.
        })
        .count()
}

#[test]
fn canopy_hulls_are_closed_wrap_the_leaves_and_give_their_shade_normals() {
    for (definition, tree) in fixtures() {
        let id = &definition.id;
        let field = CanopyField::new(&tree.canopy.blobs, definition.leaves.size[1]).unwrap();
        let hulls: Vec<_> = tree
            .lods
            .iter()
            .filter_map(|lod| lod.hull_mesh.map(|m| (lod.hull, &tree.meshes[m])))
            .collect();
        let shadow = &tree.meshes[tree.shadow.expect("a plant with leaves has a shadow proxy")];
        assert_eq!(hulls.len(), 3, "{id}");
        for (_, mesh) in hulls.iter().copied().chain([(HullUse::None, shadow)]) {
            mesh.validate().unwrap();
            assert!(!mesh.double_sided);
            // Ignore vertex splits across UV seams when testing the closed 3D surface.
            let mut edges = BTreeMap::<_, i32>::new();
            let mut atlas_area = 0.;
            for t in mesh.indices.chunks_exact(3) {
                let [a, b, c] = [0, 1, 2].map(|i| mesh.uvs[t[i] as usize]);
                let uv_area = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2.;
                assert!(uv_area > 0., "{id} {}: folded UV chart", mesh.id);
                atlas_area += uv_area;
                for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                    let [a, b] = [a, b].map(|v| mesh.positions[v as usize].map(f64::to_bits));
                    *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
                }
            }
            assert!(
                close(atlas_area, 1., 1e-9),
                "{id} {}: its chart fills the square once",
                mesh.id
            );
            assert!(
                edges.values().all(|n| *n == 0),
                "{id} {}: open or misturned",
                mesh.id
            );
            // Normals point away from the hull's centre, as do the faces.
            let outward = mesh
                .normals
                .iter()
                .zip(&mesh.positions)
                .filter(|(n, p)| dot(**n, sub(**p, field.origin)) > 0.)
                .count();
            assert!(
                outward as f64 >= 0.95 * mesh.positions.len() as f64,
                "{id} {}: {outward}",
                mesh.id
            );
            let volume: f64 = mesh
                .indices
                .chunks_exact(3)
                .map(|t| {
                    let [a, b, c] =
                        [0, 1, 2].map(|i| sub(mesh.positions[t[i] as usize], field.origin));
                    dot(
                        a,
                        [
                            b[1] * c[2] - b[2] * c[1],
                            b[2] * c[0] - b[0] * c[2],
                            b[0] * c[1] - b[1] * c[0],
                        ],
                    ) / 6.
                })
                .sum();
            assert!(volume > 0., "{id} {}: volume {volume}", mesh.id);
        }
        let reach = |mesh: &superspec_engine::treespec::FoliageMesh| {
            mesh.positions
                .iter()
                .map(|p| norm(sub(*p, field.origin)))
                .fold(0., f64::max)
        };
        let impostor = hulls
            .iter()
            .find(|(use_, _)| *use_ == HullUse::Impostor)
            .unwrap()
            .1;
        let backing = hulls
            .iter()
            .find(|(use_, _)| *use_ == HullUse::Backing)
            .unwrap()
            .1;
        assert!(
            reach(backing) <= BACKING_SHRINK * reach(impostor) * 1.05,
            "{id}"
        );
        assert!(
            reach(shadow) <= SHADOW_SHRINK * reach(impostor) * 1.05,
            "{id}"
        );
        // The impostor holds most cluster centres (an odd number of crossings is inside).
        let leaves = &tree.leaves;
        let inside = (0..leaves.len())
            .filter(|i| {
                let t = leaves.transforms[*i];
                let centre: [f64; 3] = std::array::from_fn(|a| t[3][a] + 0.5 * t[1][a]);
                crossings(impostor, centre) % 2 == 1
            })
            .count();
        assert!(
            inside as f64 >= 0.85 * leaves.len() as f64,
            "{id}: {inside} of {} clusters inside",
            leaves.len()
        );
        // A cluster at the hull's surface shades as the hull does there.
        for i in 0..leaves.len() {
            let t = leaves.transforms[i];
            let centre: [f64; 3] = std::array::from_fn(|a| t[3][a] + 0.5 * t[1][a]);
            assert_eq!(leaves.vectors[SHADE_NORMAL][i], field.shade(centre));
        }
        // Bend weights are the leaves' (within their range); heights span the hull.
        let bends = &impostor.scalars[BEND_WEIGHT];
        let leaf_bends = &leaves.scalars[BEND_WEIGHT];
        let (low, high) = leaf_bends
            .iter()
            .fold((f64::INFINITY, 0f64), |(l, h), w| (l.min(*w), h.max(*w)));
        assert!(
            bends.iter().all(|w| *w >= low - 1e-9 && *w <= high + 1e-9),
            "{id}"
        );
        let heights = &impostor.scalars[HEIGHT_RATIO];
        assert!(heights.iter().any(|h| *h == 0.) && heights.iter().any(|h| *h == 1.));
    }
}

#[test]
fn leaf_cluster_meshes_carry_card_coordinates() {
    for (definition, tree) in fixtures() {
        for lod in &tree.lods {
            let mesh = &tree.meshes[lod.leaf];
            mesh.validate().unwrap();
            let cards = mesh.scalars[ELEMENT].last().unwrap() + 1.;
            // The pointed outline: six vertices and four triangles a card.
            assert_eq!(mesh.positions.len() as f64, cards * 6.);
            assert_eq!(mesh.triangles() as f64, cards * 4.);
            assert!(mesh.double_sided && mesh.material_slot == "leaf");
            for vertex in 0..mesh.positions.len() {
                let [u, v] = mesh.uvs[vertex];
                assert!((0. ..=1.).contains(&u) && (0. ..=1.).contains(&v));
                assert_eq!(mesh.scalars[HEIGHT_RATIO][vertex], v);
                // A card is flat and one unit long before widening, from the cluster's origin.
                let reach = norm(mesh.positions[vertex]);
                let half = 0.5 * definition.leaves.aspect * (2. * u - 1.);
                assert!(close(
                    reach,
                    lod.leaf_widen * (v * v + half * half).sqrt(),
                    1e-9
                ));
                assert!(close(norm(mesh.normals[vertex]), 1., 1e-9));
            }
        }
    }
}

#[test]
fn levels_of_detail_stay_in_their_budgets() {
    for (definition, tree) in fixtures() {
        let id = &definition.id;
        let thresholds = &tree.leaves.scalars[THRESHOLD];
        assert!(thresholds.windows(2).all(|pair| pair[0] <= pair[1]));
        for (index, lod) in tree.lods.iter().enumerate() {
            let source = &definition.lods[index];
            assert_eq!(lod.hull, source.hull);
            assert_eq!(lod.hull_mesh.is_some(), source.hull != HullUse::None);
            if source.hull == HullUse::Impostor {
                // The hull stands in for the leaves.
                assert_eq!(lod.leaf_instances, 0, "{id} level {index}");
            } else {
                assert_eq!(
                    lod.leaf_instances,
                    thresholds.iter().filter(|t| **t < source.leaf_keep).count()
                );
                let share = lod.leaf_instances as f64 / thresholds.len() as f64;
                assert!(
                    (share - source.leaf_keep).abs() < 0.05,
                    "{id} level {index} keeps {share}"
                );
            }
            assert!(close(lod.leaf_widen, (1. / source.leaf_keep).sqrt(), 1e-12));
            let bark: usize = [Some(lod.trunk), lod.branches, lod.hull_mesh]
                .into_iter()
                .flatten()
                .map(|i| tree.meshes[i].triangles())
                .sum();
            assert_eq!(
                lod.triangles,
                bark + lod.leaf_instances * tree.meshes[lod.leaf].triangles()
            );
        }
        let triangles: Vec<usize> = tree.lods.iter().map(|lod| lod.triangles).collect();
        // One plant must import as a single GLB item and thin sharply with distance.
        assert!(triangles[0] <= 250_000, "{id}: {triangles:?}");
        assert!(
            triangles[1] as f64 <= 0.3 * triangles[0] as f64,
            "{id}: {triangles:?}"
        );
        assert!(
            triangles[2] as f64 <= 0.05 * triangles[0] as f64,
            "{id}: {triangles:?}"
        );
        assert!(tree.lods[0].vertices <= definition.limits.max_vertices);
    }
}

#[test]
fn each_species_has_its_own_silhouette() {
    let trees = fixtures();
    let height = |tree: &GeneratedTree| tree.bounds[1][2];
    let width = |tree: &GeneratedTree| tree.bounds[1][0] - tree.bounds[0][0];
    let (shrub, broadleaf, conifer) = (&trees[0].1, &trees[1].1, &trees[2].1);
    // Mean distance of the leaves from the vertical axis, in a band of heights.
    let girth = |tree: &GeneratedTree, low: f64, high: f64| {
        let picked: Vec<f64> = tree.leaves.vectors[ROOT]
            .iter()
            .filter(|root| root[2] >= low && root[2] < high)
            .map(|root| (root[0] * root[0] + root[1] * root[1]).sqrt())
            .collect();
        assert!(!picked.is_empty(), "no leaves from {low} to {high}");
        picked.iter().sum::<f64>() / picked.len() as f64
    };
    // A shrub: low, wider than tall, leafy to the ground, several stems.
    assert!(
        height(shrub) < 1.6 && width(shrub) > height(shrub),
        "{:?}",
        shrub.bounds
    );
    assert_eq!(shrub.features.len(), 5);
    assert!(shrub.leaves.vectors[ROOT].iter().any(|root| root[2] < 0.35));
    // A broadleaf: a clear trunk under a rounded crown that is widest near its middle.
    assert!(height(broadleaf) > 5.5 && height(broadleaf) < 8.);
    assert!(
        broadleaf.leaves.vectors[ROOT]
            .iter()
            .all(|root| root[2] > 1.6),
        "a clear trunk"
    );
    assert!(girth(broadleaf, 3.5, 5.) > girth(broadleaf, 5.8, 9.));
    assert!(width(broadleaf) > 3.5);
    // A conifer: tall and narrow, tapering steadily to a point.
    assert!(height(conifer) > 8. && width(conifer) < 0.7 * height(conifer));
    let bands = [
        girth(conifer, 1., 3.),
        girth(conifer, 3., 5.),
        girth(conifer, 5., 7.),
        girth(conifer, 7., 9.),
    ];
    assert!(
        bands.windows(2).all(|pair| pair[1] < 0.85 * pair[0]),
        "{bands:?}"
    );
    assert!(bands[3] < 0.35 * bands[0]);
}

#[test]
fn the_base_feature_rings_each_stem_at_the_ground() {
    for (definition, tree) in fixtures() {
        assert_eq!(tree.features.len(), definition.trunk.count);
        for (feature, stem) in tree.features.iter().zip(&tree.skeleton) {
            assert_eq!(
                (
                    feature.name.as_str(),
                    feature.part.as_str(),
                    feature.face.as_str()
                ),
                ("base", "trunk", "bark")
            );
            assert!(feature.closed && feature.points.len() == 16);
            assert_eq!(feature.normal, [0., 0., 1.]);
            for point in &feature.points {
                assert!(close(
                    norm(sub(*point, stem.points[0])),
                    definition.trunk.radius,
                    1e-9
                ));
                assert!(point[2].abs() <= definition.trunk.radius, "at the ground");
            }
        }
        assert!(tree.bounds[0][2] >= -definition.trunk.radius - 1e-9);
    }
}

#[test]
fn keys_follow_what_each_part_reads_and_output_is_deterministic() {
    let mut hashes = Vec::new();
    for (definition, tree) in fixtures() {
        let again = generate(&definition, &|| false).unwrap();
        assert_eq!(tree, again);
        hashes.push(tree.digest());
        let keys =
            |tree: &GeneratedTree| tree.part_keys.iter().cloned().collect::<BTreeMap<_, _>>();
        let original = keys(&tree);
        assert_eq!(
            original.len(),
            tree.part_keys.len(),
            "part names are unique"
        );
        let changed = |edit: &dyn Fn(&mut TreeDefinition)| {
            let mut other = definition.clone();
            edit(&mut other);
            let other = keys(&generate(&other, &|| false).unwrap());
            original
                .iter()
                .filter(|(part, key)| other[*part] != **key)
                .map(|(part, _)| part.clone())
                .collect::<Vec<_>>()
        };
        // Leaf size moves leaves and the canopy hull made around them only.
        assert_eq!(
            changed(&|d| d.leaves.size[1] += 0.01),
            [
                "hull/lod0",
                "hull/lod1",
                "hull/lod2",
                "leaf-placement",
                "shadow"
            ]
        );
        // The second level's bark detail rebuilds that level's bark only.
        let rebuilt = changed(&|d| d.lods[1].radial_segments -= 1);
        assert!(
            rebuilt
                .iter()
                .all(|part| part.ends_with("lod1") && !part.starts_with("leaves"))
                && !rebuilt.is_empty(),
            "{rebuilt:?}"
        );
        // The seed regrows the skeleton, and with it everything but the leaf cluster meshes.
        let regrown = changed(&|d| d.seed += 1);
        let kept: Vec<_> = original
            .keys()
            .filter(|part| !regrown.contains(part))
            .collect();
        assert!(
            kept.iter().all(|part| part.starts_with("leaves/")) && kept.len() == 3,
            "{kept:?}"
        );
    }
    assert_eq!(hashes, [GOLDEN_SHRUB, GOLDEN_BROADLEAF, GOLDEN_CONIFER]);
}
const GOLDEN_SHRUB: &str = "c656e0259f78c083edc0543e1848ee5539a45816af2bae1940ae498926ce1c4d";
const GOLDEN_BROADLEAF: &str = "d31190e64d277536b1f0e23d9af30d8a2a09ff2c3264c2f4716a022e9dedc670";
const GOLDEN_CONIFER: &str = "dcf4ea3a14ef06bc86d1e50582eeea9405bf4479ca706fd3fd08736c94efe7fb";

#[test]
fn budgets_cancellation_and_bad_input_are_reported() {
    let definition = parse("broadleaf.tree.json", BROADLEAF).unwrap();
    let mut small = definition.clone();
    small.limits.max_instances = 100;
    let error = generate(&small, &|| false).unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.pointer.as_str()),
        ("TREE_BUDGET", "/limits/maxInstances")
    );
    assert!(error.message.contains("maxInstances 100"));
    let mut small = definition.clone();
    small.limits.max_vertices = 5000;
    let error = generate(&small, &|| false).unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.pointer.as_str()),
        ("TREE_BUDGET", "/limits/maxVertices")
    );
    assert!(error.message.contains("maxVertices 5000") && error.source == "broadleaf.tree.json");
    let mut dense = definition.clone();
    for level in dense.growth.rules.values_mut().map(|rule| &mut rule.shape) {
        level.count = 200;
    }
    dense.envelope = None;
    let error = generate(&dense, &|| false).unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.pointer.as_str()),
        ("TREE_BUDGET", "/growth/rules/level-2/shape/count")
    );

    assert_eq!(
        generate(&definition, &|| true).unwrap_err().code,
        "TREE_CANCELLED"
    );
    let polls = Cell::new(0);
    let error = generate(&definition, &|| {
        polls.set(polls.get() + 1);
        polls.get() > 20
    })
    .unwrap_err();
    assert_eq!(error.code, "TREE_CANCELLED");
    assert_eq!(
        polls.get(),
        21,
        "stopped at the first poll after the request"
    );

    let bad =
        |from: &str, to: &str| parse("bad.tree.json", &BROADLEAF.replace(from, to)).unwrap_err();
    let error = bad("\"radius\": 0.17", "\"radius\": 0");
    assert_eq!(
        (error.code.as_str(), error.pointer.as_str()),
        ("TREE_VALUE", "/trunk/radius")
    );
    assert_eq!(
        bad("\"leafKeep\": 0.45", "\"leafKeep\": 2").pointer,
        "/lods/1/leafKeep"
    );
    assert_eq!(
        bad("\"shape\": \"leaf\"", "\"shape\": \"star\"").code,
        "TREE_JSON"
    );
    assert_eq!(
        bad("\"kind\": \"tree\"", "\"kind\": \"grass\"").pointer,
        "/kind"
    );
    assert_eq!(
        bad("\"radialSegments\": 6", "\"radialSegments\": 12").pointer,
        "/lods/1"
    );
}

#[test]
fn tree_v1_rejects_retired_source_shapes() {
    let mut value: serde_json::Value = serde_json::from_str(STREET).unwrap();
    value["version"] = serde_json::json!(2);
    let error = parse("old.tree.json", &value.to_string()).unwrap_err();
    assert_eq!((&*error.code, &*error.pointer), ("TREE_FORMAT", "/version"));
    value["version"] = serde_json::json!(1);
    value.as_object_mut().unwrap().remove("growth");
    value["levels"] = serde_json::json!([]);
    let error = parse("old.tree.json", &value.to_string()).unwrap_err();
    assert_eq!(error.code, "TREE_JSON");
    assert!(error.message.contains("levels"));
}

#[test]
fn every_shipped_plant_parses() {
    for asset in superspec_catalog::assets() {
        let Some(text) = asset.text else { continue };
        if asset.key.ends_with(".tree.json") {
            parse(asset.key, text).unwrap_or_else(|e| panic!("{}: {e:?}", asset.key));
        } else if asset.key.ends_with(".grass.json") {
            superspec_engine::treespec::grass::parse(asset.key, text)
                .unwrap_or_else(|e| panic!("{}: {e:?}", asset.key));
        }
    }
}
