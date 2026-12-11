//! Street-level shop interiors and their exterior stock.
use super::super::signage::sign_settings;
use super::super::{Arguments, draw, fixture, on, pen};
use crate::itemspec::definition::{ItemMesh, NativeOutput, Values};
use crate::worldspec::themes::kowloon::{
    facade_plan, kit::Kit, massing::Lot, palette::lot_style, shop,
};
use std::collections::BTreeMap;
use superspec_types::rng::SeededRng;

/// `kowloon/shop-room`: an open shop behind its shopfront opening: floor, ceiling and walls,
/// the raised shutter's head box and threshold, and the trade's furniture and stock (shelf
/// banks packed with goods, counter, hung goods, crates and cartons, lights). Walls are in the
/// `interior` slot, the ceiling in `concrete`, the floor in `shop-floor`, the provisions shop's
/// lit tubes in `tube-light` and everything else, coloured per vertex, in `stock`; a host leaves
/// the last three unbound to show them plain. Anchor: bottom-centre of
/// the opening on the wall plane; the room lies behind the wall (+Y) and is as wide as the
/// opening. Parameters: `trade` (`provisions` | `grocer` | `greengrocer` | `hardware` |
/// `herbalist` | `roast`, `provisions`), `width` (m, 1.8–40, 3), `height` (m from the floor to the
/// opening's head, 2–10, 2.7), `depth` (m, 2.4–20, 3.1), `floor` (m of threshold above the
/// anchor, 0.03), `storey` (m of the ground storey, at least 0.5 above the head, 3.35),
/// `shutter` (#758077), `hanging` (goods hung across the opening, true), `hangClear` and
/// `hangDrop` (m below the head where they start and end, so they hang under an awning's
/// edge), `hangStyle` and `hangSides` (their colours and how much lower they reach at the
/// opening's sides), `fade`, `seed`.
pub(in super::super) fn shop_room(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let trade: shop::shell::Trade = a.choice(
        "trade",
        "provisions",
        &[
            "provisions",
            "grocer",
            "greengrocer",
            "hardware",
            "herbalist",
            "roast",
        ],
    )?;
    let width = a.number("width", 3.)?;
    let height = a.number("height", 2.7)?;
    let depth = a.number("depth", 3.1)?;
    let floor = a.bounded("floor", 0.03, 0.02..=1.)?;
    let storey = a.number("storey", 3.35)?;
    let shutter = a.color("shutter", "#758077")?;
    // `wall`: m of wall the opening is cut through, whose reveals stand where the room's side
    // walls would start: the side walls begin that far in (0–1, 0).
    let wall = a.bounded("wall", 0., 0. ..=1.)?;
    // `hanging`: goods hung on strings across the whole opening, under its head (true).
    let hanging = a.boolean("hanging", !matches!(trade, shop::shell::Trade::Roast))?;
    // `hangClear`: m below the head that only the cords cross, so the goods hang beneath an
    // awning's edge (0–3, 0). `hangDrop`: m below the head the longest reach (0.4–4; by
    // default to 1.05 m above the floor at most, 0.8 m below the clear length). Over the way
    // in at the middle of an opening 3 m wide or more they keep 2 m of headroom.
    let hang_clear = a.bounded("hangClear", 0., 0. ..=3.)?;
    let hang_drop = a.optional_number("hangDrop")?;
    if hang_drop.is_some_and(|drop| !(0.4..=4.).contains(&drop)) {
        return Err(format!("{name}: hangDrop must lie in 0.4..4."));
    }
    // `hangStyle`: `bold` (strong packets, dyed cloths and baskets, few pale bags, the band 1.2 m
    // deep under the clear length, down to 0.85 m above the floor, by default) or `plain` (the
    // faded mix; `bold`). `hangSides`: m further down the long pieces at either end of the
    // opening reach, outside the way in (0–1.5; 0.35 for bold goods, 0 for plain), at least
    // 0.3 m above the floor.
    let bold = match a.text("hangStyle", "bold")?.as_str() {
        "bold" => true,
        "plain" => false,
        _ => return Err(format!("{name}: hangStyle must be one of bold, plain.")),
    };
    let hang_sides = a.optional_number("hangSides")?;
    if hang_sides.is_some_and(|sides| !(0. ..=1.5).contains(&sides)) {
        return Err(format!("{name}: hangSides must lie in 0..1.5."));
    }
    let hang_sides = hang_sides.unwrap_or(if bold { 0.35 } else { 0. });
    // `fade`: how much of their saturation the stock's colours have lost (0–1, 0.5).
    let fade = a.bounded("fade", 0.5, 0. ..=1.)?;
    let atlas = a.boolean("catalogStock", false)?;
    let key = a.seed()?;
    a.finish()?;
    // Timber is tinted per vertex here: the shipped atlas is not bound to an item's slots.
    let kit = Kit::new(sign_settings(&key), 1)?;
    let room = facade_plan::Room {
        x0: -width / 2.,
        x1: width / 2.,
        floor,
        head: floor + height,
        depth,
        key: key.clone(),
    };
    let lot = Lot {
        index: 0,
        kind: "tenement",
        x0: -width / 2.,
        x1: width / 2.,
        stories: 1,
        ground: storey,
        story_height: storey,
        roof: storey,
        top: storey,
        front: 0.,
        back: depth,
        style: lot_style(&mut SeededRng::from_text(&format!("{key}/style"))),
        key: key.clone(),
    };
    let shelf_assets = shop::room::Assets {
        posters: atlas,
        grocer_props: atlas,
        snack_packets: atlas,
        market_apple: atlas,
        shop_register: atlas,
        market_trays: atlas,
    };
    let assets = shop::shell::Assets {
        room: shelf_assets,
        restaurant: shop::roast::Assets {
            hero_props: atlas,
            food: atlas,
            metal: atlas,
            surfaces: atlas,
            tiles: atlas,
        },
    };
    let output = draw(cancelled, |mesh| {
        // The shell proposes a fascia sign; signs are items of their own, so it is not drawn.
        shop::shell::draw_behind(
            &mut fixture(mesh, "shop-room")?,
            &shop::shell::Request {
                plan: &room,
                lot: &lot,
                coat: "interior",
                kit: &kit,
                assets,
                trade: Some(trade),
                shutter_color: Some(shutter),
                frontage: None,
            },
            wall,
        )?;
        if hanging && width >= 1.6 {
            // Strings of packets hung across the opening, just inside its head, in the room's
            // frame (x along the front, y into the room).
            let inside = pen("shop-hanging")?
                .moved([-width / 2., 0., floor])?
                .facing([0.; 3], [1., 0., 0.], [0., -1., 0.])?;
            // The line is 0.2 m under the head, behind the raised shutter.
            let shortest = (height - 2.).clamp(0.3, 0.95);
            let clear = (hang_clear - 0.2).max(0.);
            let drop = hang_drop
                .map_or(
                    if bold {
                        (clear + 1.2).min(height - 1.05)
                    } else {
                        (clear + 0.8).min(height - 1.25)
                    },
                    |drop| drop - 0.2,
                )
                .max(shortest);
            let sides = hang_sides.min((height - 0.5 - drop).max(0.));
            let mut front = on(mesh, inside)?;
            let mut rng = kit.rng(&format!("{key}/front-goods"))?;
            if atlas && matches!(trade, shop::shell::Trade::Provisions) {
                // Each jamb gets a short row of sealed pouches and clips. Keep the
                // opening's center clear and frame the shelves on either side.
                let clear = clear.min(drop);
                let anchor = height - 0.2 - clear;
                let reach = drop + sides - clear;
                for (x, length) in [(0.27, 0.51_f64), (width - 0.29, 0.35)] {
                    shop::snack_string::string(
                        &mut front,
                        [x, 0.19, anchor],
                        length.min(reach),
                        &mut rng,
                        true,
                    )?;
                }
            } else {
                let headroom = (height - 2.2).max(0.);
                shop::provisions::hung(
                    &mut front,
                    &shop::provisions::Hang {
                        line: [0.2, width - 0.2, 0.16, height - 0.2],
                        clear: clear.min(drop),
                        drop,
                        way: (width >= 3.).then_some([
                            width / 2. - 0.6,
                            width / 2. + 0.6,
                            headroom,
                        ]),
                        rows: 3,
                        bold,
                        sides,
                    },
                    &mut rng,
                )?;
            }
        }
        Ok(())
    })?;
    let mut output = as_stock(
        output,
        &[
            "interior",
            "concrete",
            "tube-light",
            "grocer-props",
            "market-hero-props",
            "snack-packet",
            "market-apple",
            "market-trays",
            "shop-register",
            "posters",
            "restaurant-food",
            "kitchen-metal",
            "kitchen-worktop",
            "restaurant-surfaces",
            "restaurant-tiles",
        ],
        fade,
    );
    floor_slot(&mut output, floor);
    Ok(output)
}

/// Moves the room's floor (the upward `concrete` faces at `level`) to a `shop-floor` slot of
/// its own: a material baked over the closed room's concrete darkens it, and a floor that
/// stays plain shows the stock standing on it.
fn floor_slot(output: &mut NativeOutput, level: f64) {
    let Some(at) = output
        .meshes
        .iter()
        .position(|m| m.material_slot == "concrete")
    else {
        return;
    };
    let source = output.meshes.remove(at);
    let empty = |slot: &str| ItemMesh {
        vertex_attributes: Default::default(),
        id: slot.into(),
        positions: vec![],
        normals: vec![],
        uvs: vec![],
        additional_uvs: source
            .additional_uvs
            .keys()
            .map(|set| (*set, vec![]))
            .collect(),
        colors: vec![],
        tangents: vec![],
        indices: vec![],
        material_slot: slot.into(),
        roles: vec![],
    };
    let mut parts = [empty("concrete"), empty("shop-floor")];
    let mut remaps = [BTreeMap::new(), BTreeMap::new()];
    for corners in source.indices.chunks_exact(3) {
        let floor = corners.iter().all(|i| {
            let i = *i as usize;
            (source.positions[i][2] - level).abs() < 1e-6 && source.normals[i][2] > 0.5
        });
        let (part, remap) = (
            &mut parts[usize::from(floor)],
            &mut remaps[usize::from(floor)],
        );
        for index in corners {
            let next = part.positions.len() as u32;
            let target = *remap.entry(*index).or_insert_with(|| {
                let i = *index as usize;
                part.positions.push(source.positions[i]);
                part.normals.push(source.normals[i]);
                part.uvs.push(source.uvs[i]);
                part.colors.push(source.colors[i]);
                if let Some(tangent) = source.tangents.get(i) {
                    part.tangents.push(*tangent);
                }
                for (set, uvs) in &source.additional_uvs {
                    if let (Some(uv), Some(target)) = (uvs.get(i), part.additional_uvs.get_mut(set))
                    {
                        target.push(*uv);
                    }
                }
                next
            });
            part.indices.push(target);
        }
    }
    if !source.vertex_attributes.is_empty() {
        for (part, remap) in parts.iter_mut().zip(remaps) {
            let mut vertices = vec![0; remap.len()];
            for (old, new) in remap {
                vertices[new as usize] = old as usize;
            }
            part.vertex_attributes = source
                .vertex_attributes
                .iter()
                .map(|(name, attribute)| (name.clone(), attribute.select(vertices.iter().copied())))
                .collect();
        }
    }
    let [rest, floor] = parts;
    for (offset, part) in [rest, floor]
        .into_iter()
        .filter(|part| !part.indices.is_empty())
        .enumerate()
    {
        output.meshes.insert(at + offset, part);
    }
}

/// Moves every mesh but those of the `kept` slots to the `stock` slot: the goods, furniture
/// and fittings of a shop are thousands of small pieces coloured per vertex, which a host shows
/// as they are rather than baking a material over each. Their colours lose `fade` of their
/// saturation and take a little dust, as stock that has stood in the sun.
fn as_stock(mut output: NativeOutput, kept: &[&str], fade: f64) -> NativeOutput {
    for mesh in &mut output.meshes {
        if kept.contains(&mesh.material_slot.as_str()) {
            continue;
        }
        mesh.material_slot = "stock".into();
        for color in &mut mesh.colors {
            let grey = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
            let dust = [1., 0.985, 0.95];
            for k in 0..3 {
                let faded = grey + (color[k] - grey) * (1. - fade);
                color[k] = faded * (1. + (dust[k] - 1.) * fade) + 0.03 * fade * dust[k];
            }
        }
    }
    output
}

/// `kowloon/street-stock`: stock on the pavement in front of a wall, low-detail and coloured
/// per vertex (slot `stock`). `kind` `shop` (the default) is a shop's display: stacked plastic
/// crates and cartons either side of the way in behind a front row of crates, a sack truck by
/// the left jamb, wire racks packed with goods at the pavement edge on the right, and buckets,
/// a stool and brooms by the way in; `crates`,
/// `cartons` and `mixed` are a heap of those across the whole width. Anchor: bottom-centre of
/// the frontage on the wall plane; the stock stands within 1.1 m of the wall. Parameters:
/// `width` (m of frontage, 0.6–40, 3), `kind`, `fade` (of the colours' saturation, 0–1, 0.5),
/// `clearEntry` (preserve a central 1.2 m on shopfronts at least 2.4 m wide),
/// `seed` and an optional `detailSeed` for the clear-entry arrangement.
pub(in super::super) fn street_stock(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 3.)?;
    let kind: shop::provisions::Street =
        a.choice("kind", "shop", &["shop", "crates", "cartons", "mixed"])?;
    let fade = a.bounded("fade", 0.5, 0. ..=1.)?;
    let atlas = a.boolean("catalogStock", false)?;
    let clear_entry = a.boolean("clearEntry", false)?;
    let key = a.seed()?;
    let detail_seed = a.optional_seed("detailSeed")?;
    let key = detail_seed.filter(|_| clear_entry).unwrap_or(key);
    a.finish()?;
    let kit = Kit::new(sign_settings(&key), 1)?;
    let output = draw(cancelled, |mesh| {
        shop::provisions::street_fitted(
            &mut on(mesh, pen("street-stock")?.moved([-width / 2., 0., 0.])?)?,
            &kit,
            &key,
            width,
            kind,
            atlas,
            clear_entry,
        )
    })?;
    Ok(as_stock(
        output,
        &["grocer-props", "market-hero-props", "snack-packet"],
        fade,
    ))
}
