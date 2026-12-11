//! Maps AML roles to individual, local ItemSpec sources in the shipped theme.
use std::{collections::BTreeSet, sync::Arc};
use superspec_aml::architecture::Document;
use superspec_graphics::detail::PARAMETER as DETAIL_PARAMETER;
use superspec_types::architecture::Node;

const STOCK_SLOTS: &[&str] = &[
    "grocer-props",
    "market-hero-props",
    "shop-register",
    "market-apple",
    "market-trays",
    "snack-packet",
];
const RESTAURANT_SLOTS: &[&str] = &[
    "restaurant-food",
    "kitchen-metal",
    "kitchen-worktop",
    "restaurant-surfaces",
    "restaurant-tiles",
];
const SHARED_WALL_MATERIAL: &str = "builtin:render-weathered";

fn alternate_stencil(node: &Node) -> Option<&'static str> {
    (node.kind == "passage-stencil" && node.boolean("left", false))
        .then_some("builtin:passage-stencil-left")
}

pub(super) fn uses_stock_material(slot: &str) -> bool {
    STOCK_SLOTS.contains(&slot) || RESTAURANT_SLOTS.contains(&slot) || slot == "display-glass"
}

fn stock_images(restaurant: bool) -> impl Iterator<Item = String> {
    STOCK_SLOTS
        .iter()
        .chain(RESTAURANT_SLOTS.iter().filter(move |_| restaurant))
        .flat_map(|slot| {
            superspec_catalog::material(&format!("builtin:{slot}"))
                .expect("shipped stock finish")
                .companions()
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
}

fn shared_facade_images<'a>(nodes: impl Iterator<Item = &'a Node>) -> Vec<String> {
    let (mut shared, mut full, mut ultra) = (false, false, false);
    for node in nodes.filter(|node| uses_shared_facade(node)) {
        shared = true;
        full |= full_facade(node);
        ultra |= node.number("graphics-detail", 0.) == 3.;
    }
    if !shared {
        return Vec::new();
    }
    let mut finishes = vec![SHARED_WALL_MATERIAL];
    if full {
        finishes.extend([
            "builtin:lettering",
            "builtin:wall-posters",
            "builtin:plaster",
            "builtin:ceramic",
        ]);
    }
    if ultra {
        finishes.extend(["builtin:balcony-plants", "builtin:balcony-cloth"]);
    }
    finishes
        .into_iter()
        .flat_map(|id| {
            superspec_catalog::material(id)
                .expect("shipped shared facade finish")
                .companions()
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .collect()
}

pub(crate) fn library_images(document: &Document, images: &mut BTreeSet<String>) {
    if document.metadata.iter().any(|node| node.kind == "dressing") {
        images.extend(superspec_catalog::images());
        return;
    }
    let parts = document
        .metadata
        .iter()
        .filter(|node| node.kind == "city")
        .flat_map(|city| &city.children);
    let mut roles = BTreeSet::new();
    let mut needs_restaurant = false;
    for part in parts.clone() {
        roles.insert(part.kind.as_str());
        if let Some(material) = alternate_stencil(part).and_then(superspec_catalog::material) {
            images.extend(material.companions().into_iter().map(str::to_owned));
        }
        needs_restaurant |= part.kind == "building"
            && part.boolean("ground-shops", true)
            && (part.text("front-trade") == Some("roast")
                || (part.text("model").is_none() && part.text("facade-kit") != Some("legacy")));
    }
    if roles.contains("building") {
        images.extend(stock_images(needs_restaurant));
    }
    if document
        .elements
        .iter()
        .chain(document.declarations.values())
        .any(has_window)
    {
        roles.insert("hosted-window");
    }
    images.extend(roles.into_iter().flat_map(prop_images));
    images.extend(shared_facade_images(parts));
}

fn has_window(node: &Node) -> bool {
    node.kind == "window" || node.children.iter().any(has_window)
}

fn uses_shared_facade(node: &superspec_types::architecture::Node) -> bool {
    node.kind == "building"
        && node.text("model") != Some("reference-corner")
        && node.text("facade-kit") != Some("legacy")
}

fn full_facade(node: &superspec_types::architecture::Node) -> bool {
    matches!(node.number("graphics-detail", 0.), 0. | 3.)
}

pub(super) fn facades()
-> &'static std::collections::BTreeMap<String, crate::itemspec::definition::Values> {
    static FACADES: std::sync::OnceLock<
        std::collections::BTreeMap<String, crate::itemspec::definition::Values>,
    > = std::sync::OnceLock::new();
    FACADES.get_or_init(|| {
        serde_json::from_str(include_str!("building_presets/facades.json"))
            .expect("Kowloon building facades")
    })
}

fn material(id: &str) -> Option<superspec_types::material::Material> {
    if let Some((source, paint)) = id.rsplit_once("-tint-") {
        let mut finish = superspec_catalog::material(source)?;
        finish.id = id.into();
        finish.color = format!("#{paint}");
        return Some(finish);
    }
    if id != "builtin:ceramic-postwar" {
        return superspec_catalog::material(id);
    }
    let mut finish = superspec_catalog::material("builtin:ceramic")?;
    finish.id = id.into();
    finish.color = "#a5b6a4".into();
    Some(finish)
}

/// A shipped Kowloon item definition by its library key, from the generated asset index.
pub(super) fn definition(entry: &str) -> Option<&'static str> {
    entry
        .starts_with("@kowloon/")
        .then(|| superspec_catalog::text(entry))
        .flatten()
        .filter(|_| entry.ends_with(".item.json"))
}

fn service_entry(kind: &str) -> Option<&'static str> {
    match kind {
        "wall-extraction-grille" => Some("@kowloon/services/wall-extraction-grille.item.json"),
        "passage-sign-lamp" => Some("@kowloon/lights/passage-sign-lamp.item.json"),
        "passage-drain" => Some("@kowloon/services/passage-drain.item.json"),
        "passage-stencil" => Some("@kowloon/signs/passage-stencil.item.json"),
        "maintenance-station" => Some("@kowloon/services/maintenance-station.item.json"),
        "ceiling-bulkhead" => Some("@kowloon/services/ceiling-bulkhead.item.json"),
        "utility-cabinet" => Some("@kowloon/services/utility-cabinet.item.json"),
        "ceiling-twin-strip" => Some("@kowloon/services/ceiling-twin-strip.item.json"),
        "ceiling-girder" => Some("@kowloon/services/ceiling-girder.item.json"),
        "hosted-window" => Some("@kowloon/windows/hosted-window.item.json"),
        "pipe-run" => Some("@kowloon/services/pipe.item.json"),
        "duct-run" => Some("@kowloon/services/duct.item.json"),
        "procedural-wall" => Some("@kowloon/building/procedural-wall.item.json"),
        _ => None,
    }
}

/// The library item an AML city role places, for roles that are not services.
fn role_entry(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "building" => "@kowloon/building/building.item.json",
        "corner" => "@kowloon/building/corner.item.json",
        "facade-side" => "@kowloon/building/facade-side.item.json",
        "floor" => "@kowloon/building/floor.item.json",
        "ground-floor" => "@kowloon/building/ground-floor.item.json",
        "parapet" => "@kowloon/building/parapet.item.json",
        "pillar" => "@kowloon/building/pillar.item.json",
        "roof" => "@kowloon/building/roof.item.json",
        "shared-bay" => "@kowloon/building/shared-bay.item.json",
        "shared-facade" => "@kowloon/building/shared-facade.item.json",
        "shopfront" => "@kowloon/building/shopfront.item.json",
        "verandah-rail" => "@kowloon/building/verandah-rail.item.json",
        "wall" => "@kowloon/building/wall.item.json",
        "lamp" => "@kowloon/lights/lamp.item.json",
        "weed" => "@kowloon/plants/weed.item.json",
        "weed-paint" => "@kowloon/plants/weed-paint.item.json",
        "weed-seam" => "@kowloon/plants/weed-seam.item.json",
        "aircon" => "@kowloon/services/aircon.item.json",
        "duct-bracket" => "@kowloon/services/duct-bracket.item.json",
        "duct-riser" => "@kowloon/services/duct-riser.item.json",
        "sign" => "@kowloon/signs/sign.item.json",
        "avenue" => "@kowloon/street/avenue.item.json",
        "road" => "@kowloon/street/road.item.json",
        "sidewalk" => "@kowloon/street/sidewalk.item.json",
        "tree" => "@kowloon/street/tree.item.json",
        "window" => "@kowloon/windows/window.item.json",
        "hosted-window-sash" => "@kowloon/windows/hosted-window-sash.item.json",
        _ => return None,
    })
}

fn prop_images(kind: &str) -> Vec<String> {
    let Some(entry) = service_entry(kind) else {
        return vec![];
    };
    let item = crate::itemspec::definition::parse(entry, definition(entry).expect("shipped prop"))
        .expect("valid shipped prop");
    item.slots
        .values()
        .flat_map(crate::itemspec::definition::SlotMaterial::requests)
        .flat_map(|slot| {
            superspec_catalog::material(&slot.entry)
                .into_iter()
                .flat_map(|material| {
                    material
                        .companions()
                        .into_iter()
                        .map(str::to_owned)
                        .collect::<Vec<_>>()
                })
        })
        .collect()
}

pub(crate) fn hosted_window(width: f64, height: f64, open: bool) -> crate::authoring::Request {
    let entry = "@kowloon/windows/hosted-window.item.json";
    crate::authoring::Request {
        kind: "item".into(),
        entry: entry.into(),
        source: definition(entry).expect("shipped casement").into(),
        parameters: [
            ("width".into(), width.into()),
            ("height".into(), height.into()),
            ("open".into(), open.into()),
        ]
        .into(),
        ..Default::default()
    }
}

pub(crate) fn request(
    node: &superspec_types::architecture::Node,
    road_sides: &[usize],
) -> Result<crate::authoring::Request, String> {
    let entry = service_entry(&node.kind)
        .or_else(|| role_entry(&node.kind))
        .unwrap_or(&node.kind)
        .to_owned();
    if node.kind == "grass-field" {
        let path = node.text("src").ok_or("Missing grass-field companion.")?;
        return Ok(crate::authoring::Request {
            kind: "item".into(),
            entry,
            source: serde_json::json!({
                "format": "itemspec", "version": 1, "id": "grass-field",
                "generator": {"kind": "glb", "asset": path}, "collision": "none"
            })
            .to_string(),
            ..Default::default()
        });
    }
    let source = definition(&entry).ok_or_else(|| format!("Unknown city role {}.", node.kind))?;
    let mut parameters = if node.text("model") == Some("reference-corner") {
        super::appearance::reference_building().clone()
    } else if node.kind == "building" {
        static FAMILIES: std::sync::OnceLock<Vec<crate::itemspec::definition::Values>> =
            std::sync::OnceLock::new();
        let families = FAMILIES.get_or_init(|| {
            serde_json::from_str(include_str!("building_presets/families.json"))
                .expect("Kowloon building families")
        });
        let seed = node.number("seed", node.number("floors", 4.)) as usize;
        let mut values = if uses_shared_facade(node) {
            super::building_plan::resolve(node, footprint(node).len(), road_sides)?
        } else if let Some(facade) = node.text("facade") {
            let mut values = facades()
                .get(facade)
                .ok_or("Unknown building facade.")?
                .clone();
            values.insert("facadeLayout".into(), facade.into());
            values
        } else {
            families[seed % families.len()].clone()
        };
        if !uses_shared_facade(node)
            && let Some(trade) = node.text("front-trade")
        {
            for (plan, value) in [("shopPlans", "open"), ("tradePlans", trade)] {
                let rows = values
                    .entry(plan.into())
                    .or_insert_with(|| serde_json::json!([[]]));
                let row = rows[0].as_array_mut().ok_or("Invalid front shop plan")?;
                if row.is_empty() {
                    row.push(value.into());
                } else {
                    row[0] = value.into();
                }
            }
        }
        values.insert("footprint".into(), serde_json::json!(footprint(node)));
        if !node.children.is_empty() {
            let courtyards = node
                .children
                .iter()
                .map(|hole| match hole.attributes.get("points") {
                    Some(superspec_types::architecture::Value::PlanPoints(points)) => Ok(points),
                    _ => Err("Missing courtyard points."),
                })
                .collect::<Result<Vec<_>, _>>()?;
            values.insert("courtyards".into(), serde_json::json!(courtyards));
        }
        for (attribute, parameter) in [("ground-shops", "groundShops"), ("pavement", "pavement")] {
            if node.number("start-floor", 1.) > 1. {
                values.insert(parameter.into(), false.into());
            } else if node.attributes.contains_key(attribute) {
                values.insert(parameter.into(), node.boolean(attribute, true).into());
            }
        }
        values.entry("seed".into()).or_insert_with(|| seed.into());
        values
    } else {
        std::collections::BTreeMap::new()
    };
    // A render-only choice: the same building drawn with less geometry for a lower preset.
    if node.kind == "building"
        && let Some(level) = node.optional_number("graphics-detail")
    {
        parameters.insert(DETAIL_PARAMETER.into(), (level as u8).into());
    }
    // Also render-only: how many shapes each part type draws. Unstated, the level's own.
    if node.kind == "building"
        && let Some(budget) = node.optional_number("variant-budget")
    {
        parameters.insert(super::variants::PARAMETER.into(), (budget as u8).into());
    }
    for key in ["length", "width", "depth", "height"] {
        if node.kind != "building"
            && let Some(value) = node.optional_number(key)
        {
            parameters.insert(key.into(), value.into());
        }
    }
    if node.kind == "ceiling-twin-strip" && node.attributes.contains_key("enclosed") {
        parameters.insert("enclosed".into(), node.boolean("enclosed", false).into());
    }
    if node.kind == "passage-drain" {
        for (attribute, parameter) in [
            ("modules", "modules"),
            ("module-length", "moduleLength"),
            ("bed-width", "bedWidth"),
        ] {
            if let Some(value) = node.optional_number(attribute) {
                parameters.insert(parameter.into(), value.into());
            }
        }
    }
    if node.kind == "maintenance-station" {
        for (attribute, parameter) in [
            ("radius", "radius"),
            ("reach", "reach"),
            ("mark-x", "markX"),
            ("mark-z", "markZ"),
            ("variant", "variant"),
        ] {
            if let Some(value) = node.optional_number(attribute) {
                parameters.insert(parameter.into(), value.into());
            }
        }
    }
    if node.kind == "lamp" {
        parameters.insert("banner".into(), node.boolean("banner", false).into());
    }
    if node.kind == "ceiling-girder" {
        if let Some(gap) = node.optional_number("soffitGap") {
            parameters.insert("soffitGap".into(), gap.into());
        }
        if node.attributes.contains_key("hangerStations") {
            parameters.insert(
                "hangerStations".into(),
                serde_json::json!(node.points("hangerStations")),
            );
        }
    }
    if matches!(node.kind.as_str(), "pipe-run" | "duct-run") {
        for key in ["points", "supports"] {
            if node.attributes.contains_key(key) {
                parameters.insert(key.into(), serde_json::json!(node.points(key)));
            }
        }
        if let Some(radius) = node.optional_number("radius") {
            parameters.insert("radius".into(), radius.into());
        }
    }
    if matches!(node.kind.as_str(), "procedural-wall" | "utility-cabinet") {
        if let Some(seed) = node.optional_number("seed") {
            parameters.insert("seed".into(), (seed as u32).into());
        }
        if node.kind == "procedural-wall" {
            parameters.insert("dressing".into(), node.boolean("dressing", true).into());
        }
    }
    if node.kind == "weed"
        && let Some(variant) = node.text("variant")
    {
        parameters.insert("variant".into(), variant.into());
    }
    if let Some(floors) = node.optional_number("floors") {
        parameters.insert("floors".into(), (floors as u32).into());
    }
    Ok(crate::authoring::Request {
        kind: "item".into(),
        entry,
        source: source.into(),
        parameters,
        slot_overrides: alternate_stencil(node)
            .into_iter()
            .map(|entry| {
                (
                    "pigment".into(),
                    crate::materialspec::program::MaterialRequest {
                        entry: entry.into(),
                        ..Default::default()
                    },
                )
            })
            .collect(),
        ..Default::default()
    })
}

pub(super) fn footprint(node: &superspec_types::architecture::Node) -> Vec<[f64; 2]> {
    if let Some(superspec_types::architecture::Value::PlanPoints(points)) =
        node.attributes.get("footprint")
    {
        return points.clone();
    }
    let width = node.number("width", 9.8);
    let depth = node.number("depth", 7.);
    vec![[0., 0.], [width, 0.], [width, depth], [0., depth]]
}

pub(crate) fn asset(
    placement: &Node,
    entry: &str,
    read: impl FnOnce(&str) -> Result<Arc<[u8]>, String>,
) -> Result<Arc<[u8]>, String> {
    if let Some(image) = super::items::weeds::embedded_image(entry) {
        return Ok(image);
    }
    if superspec_catalog::image_name(entry).is_some() || placement.kind == "grass-field" {
        return read(entry);
    }
    definition(entry)
        .map(|s| Arc::from(s.as_bytes()))
        .ok_or_else(|| format!("Unknown city item dependency {entry}."))
}

pub(crate) fn finish<'a>(
    items: &mut crate::buildingspec::build::ItemOutput<'a>,
    nodes: impl Iterator<Item = &'a superspec_types::architecture::Node>,
    cancelled: &dyn Fn() -> bool,
    cache: Option<&std::sync::Mutex<super::cache::Cache>>,
) -> Result<(), superspec_types::diagnostic::Diagnostic> {
    // Standalone builds also share a plant design across repeated placements in this scene.
    let local_cache = std::sync::OnceLock::new();
    let mut buildings = std::collections::BTreeSet::new();
    let mut shared = std::collections::BTreeMap::new();
    let mut first_building = None;
    for node in nodes {
        if node.kind == "building" {
            first_building.get_or_insert(node);
            let count = node.number("count", 1.) as usize;
            let placements =
                (1..=count).map(|i| superspec_profiles::city::placement_id(&node.id, count, i));
            if uses_shared_facade(node) {
                let plan = items.item_parameters(&node.id).expect("placed lot plan");
                let paint = plan["paint"]
                    .as_str()
                    .expect("resolved lot paint")
                    .to_owned();
                let facade = plan["facadeLayout"]
                    .as_str()
                    .expect("resolved facade")
                    .to_owned();
                let first = plan["primaryEdge"].as_u64().expect("resolved frontage");
                let (_, owners) = shared
                    .entry((facade, paint, first, full_facade(node)))
                    .or_insert_with(|| (node, std::collections::BTreeSet::new()));
                owners.extend(placements.clone());
            }
            buildings.extend(placements);
        }
        items
            .default_lighting(|| {
                serde_json::from_str(include_str!("assets/lighting/city.lighting.json"))
                    .expect("Kowloon city lighting")
            })
            .map_err(|e| node.fail("AML_CITY", e))?;
        if matches!(node.kind.as_str(), "tree" | "avenue" | "shrub") {
            super::planting::append(
                items,
                node,
                cancelled,
                cache.unwrap_or_else(|| local_cache.get_or_init(Default::default)),
            )?;
        }
    }
    // Stock props carry the catalog's UV layout. Keep their image, normal and
    // roughness bindings when the local ItemSpec is placed in the world.
    if let Some(source) = first_building {
        items
            .bind_materials(
                source,
                &buildings,
                |mesh| {
                    let slot = mesh.id.rsplit('/').next()?;
                    if slot == "posters" && mesh.id.contains("/part/street-notices-") {
                        return Some("builtin:wall-posters".into());
                    }
                    uses_stock_material(slot).then(|| format!("builtin:{slot}"))
                },
                superspec_catalog::material,
            )
            .map_err(|e| source.fail("AML_CITY", e))?;
    }
    for ((facade, paint, first, full), (source, owners)) in shared {
        let frontage = format!("/kit-{first}/");
        let wall_source = if full {
            "builtin:plaster"
        } else {
            SHARED_WALL_MATERIAL
        };
        let tint = format!("{wall_source}-tint-{}", &paint[1..]);
        items
            .bind_materials(
                source,
                &owners,
                |mesh| {
                    if full && mesh.id.ends_with("/lettering") {
                        return Some("builtin:lettering".into());
                    }
                    if mesh.material.as_deref() != Some(SHARED_WALL_MATERIAL) {
                        return None;
                    }
                    Some(match (full, facade.as_str()) {
                        (true, "postwar")
                            if mesh.id.contains(&frontage)
                                && mesh.id.contains("/wall-bay-0-")
                                && !mesh.id.contains("/spandrel-patch/") =>
                        {
                            "builtin:ceramic-postwar".into()
                        }
                        _ => tint.clone(),
                    })
                },
                material,
            )
            .map_err(|e| source.fail("AML_CITY", e))?;
    }
    Ok(())
}
