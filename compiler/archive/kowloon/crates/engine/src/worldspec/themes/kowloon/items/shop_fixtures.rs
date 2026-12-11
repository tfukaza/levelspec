//! Native shop furniture, stock and display fixtures.
use super::{Arguments, NativeOutput, Values, draw, on, room_pen};
use crate::materialspec::finishes::timber;
use crate::worldspec::themes::kowloon::shop;
use superspec_types::rng::SeededRng;

const GROCER_PROPS: [&str; 18] = [
    "rice-sack",
    "egg-basket",
    "garlic-braid",
    "counter-scale",
    "bottle-crate",
    "drink-bottle",
    "food-tin",
    "tea-carton",
    "tissue-roll",
    "shop-stool",
    "shop-stool-detailed",
    "shop-counter",
    "drinks-cooler",
    "seasoning-jar",
    "dry-goods-bag",
    "bottle-load",
    "produce-crate",
    "stock-box",
];

/// `kowloon/grocer-prop`: one shipped grocer stock or equipment model fitted to a requested
/// size (room frame). Anchor: the model's own grocer anchor at the origin (its footprint
/// rests on z = 0). Parameters: `model` (one of rice-sack, egg-basket, garlic-braid,
/// counter-scale, bottle-crate, drink-bottle, food-tin, tea-carton, tissue-roll, shop-stool,
/// shop-stool-detailed,
/// shop-counter, drinks-cooler, seasoning-jar, dry-goods-bag, bottle-load, produce-crate,
/// stock-box; `rice-sack`), `width` (m, 0.75), `depth` (m, 0.65), `height` (m, 0.8),
/// `yaw` (radians, 0), `variant` (label variant, 1–4, 1), `tint` (#ffffff), `textured`
/// (grocer atlases, true).
pub(super) fn grocer_prop(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let model = a.text("model", "rice-sack")?;
    if !GROCER_PROPS.contains(&model.as_str()) {
        return Err(format!(
            "{name}: model must be one of {}.",
            GROCER_PROPS.join(", ")
        ));
    }
    let size = [
        a.number("width", 0.75)?,
        a.number("depth", 0.65)?,
        a.number("height", 0.8)?,
    ];
    let yaw = a.number("yaw", 0.)?;
    let options = shop::grocer_props::Options {
        variant: a.integer("variant", 1, 1..=4)?,
        tint: a.color("tint", "#ffffff")?,
        textured: a.boolean("textured", true)?,
        ..Default::default()
    };
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::grocer_props::draw(
            &mut on(mesh, room_pen(&model, [0.; 3])?)?,
            &model,
            [0.; 3],
            size,
            yaw,
            &options,
        )
        .map(|_| ())
    })
}

/// `kowloon/shelving`: freestanding shop shelving with bays and decks (room frame).
/// Anchor: bottom-centre of its back on the wall plane; it occupies x in [-width/2,
/// width/2], y in [-depth, 0] and opens toward -Y. Parameters: `width` (m, 2), `depth` (m,
/// 0.35), `height` (m, 1.9), `levels` (1–64, 4), `material` (`timber` | `metal`,
/// `timber`), `color` (#8e6747), `above` (m of clear stock room above the top deck, 0.35).
pub(super) fn shelving(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let size = [
        a.number("width", 2.)?,
        a.number("depth", 0.35)?,
        a.number("height", 1.9)?,
    ];
    let levels = a.integer("levels", 4, 1..=64)?;
    let slot = a.text("material", "timber")?;
    if slot != "timber" && slot != "metal" {
        return Err(format!("{name}: material must be one of timber, metal."));
    }
    let tint = a.color("color", "#8e6747")?;
    let above = a.number("above", 0.35)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::furniture::shelving(
            &mut on(mesh, room_pen("shelving", [-size[0] / 2., -size[1], 0.])?)?,
            size,
            levels,
            &slot,
            tint,
            above,
            &timber::Settings::default(),
        )
        .map(|_| ())
    })
}

/// `kowloon/counter`: a shop counter in timber, tile or steel (room frame). Anchor:
/// bottom-centre of its back; it occupies x in [-width/2, width/2], y in [-depth, 0].
/// Parameters: `width` (m, 1.4), `depth` (m, 0.5), `height` (m, 0.9), `finish` (`timber` |
/// `tiled` | `steel`, `timber`), `color` (#7a6851), `seed`.
pub(super) fn counter(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let size = [
        a.number("width", 1.4)?,
        a.number("depth", 0.5)?,
        a.number("height", 0.9)?,
    ];
    let finish = a.choice("finish", "timber", &["timber", "tiled", "steel"])?;
    let tint = a.color("color", "#7a6851")?;
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::furniture::counter(
            &mut on(mesh, room_pen("counter", [-size[0] / 2., -size[1], 0.])?)?,
            size,
            finish,
            tint,
            &mut rng,
            &timber::Settings::default(),
        )
        .map(|_| ())
    })
}

/// `kowloon/crate`: a slatted timber stock crate (room frame). Anchor: bottom-centre of its
/// footprint. Parameters: `width` (m, 0.5), `depth` (m, 0.4), `height` (m, 0.3), `color`
/// (#a68454). The slat shades the crate draws from its stream are covered by the shipped
/// timber atlas, so it reads no seed.
pub(super) fn crate_box(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let size = [
        a.number("width", 0.5)?,
        a.number("depth", 0.4)?,
        a.number("height", 0.3)?,
    ];
    let tint = a.color("color", "#a68454")?;
    a.finish()?;
    let mut rng = SeededRng::from_text(name);
    draw(cancelled, |mesh| {
        shop::furniture::crate_box(
            &mut on(mesh, room_pen("crate", [-size[0] / 2., -size[1] / 2., 0.])?)?,
            size,
            tint,
            &mut rng,
            &timber::Settings::default(),
        )
        .map(|_| ())
    })
}

/// `kowloon/bottle-crate`: a plastic soft-drink crate, optionally loaded with bottles
/// (room frame). Anchor: bottom-centre of its 0.42 × 0.3 m footprint.
/// Parameters: `color` (#a42c29), `glass` (#3a6a3c), `cap` (#cfa343), `loaded` (true).
pub(super) fn bottle_crate(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let tint = a.color("color", "#a42c29")?;
    let glass = a.color("glass", "#3a6a3c")?;
    let cap = a.color("cap", "#cfa343")?;
    let loaded = a.boolean("loaded", true)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::bottle_crate(
            &mut on(mesh, room_pen("bottle-crate", [-0.21, -0.15, 0.])?)?,
            tint,
            glass,
            cap,
            loaded,
        )
    })
}

/// `kowloon/counter-scale`: a counter weighing scale (room frame). Anchor: bottom-centre.
/// Parameters: `color` (#759b8a).
pub(super) fn counter_scale(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let tint = a.color("color", "#759b8a")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::counter_scale(
            &mut on(mesh, room_pen("counter-scale", [0.; 3])?)?,
            [0.; 3],
            tint,
        )
    })
}

/// `kowloon/price-card`: a seeded price card on a stick (room frame). Anchor: the foot of
/// the stick. Parameters: `seed`.
pub(super) fn price_card(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::price_card(
            &mut on(mesh, room_pen("price-card", [0.; 3])?)?,
            [0.; 3],
            &mut rng,
        )
    })
}

/// `kowloon/pendant-lamp`: a ceiling pendant lamp (room frame). Anchor: the ceiling rose;
/// the lamp hangs below z = 0. Parameters: `drop` (m, 0.08–20, 0.5), `shaded` (true),
/// `color` (shade, #487b64).
pub(super) fn pendant_lamp(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let drop = a.number("drop", 0.5)?;
    let shaded = a.boolean("shaded", true)?;
    let color = a.color("color", "#487b64")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::pendant(
            &mut on(mesh, room_pen("pendant-lamp", [0.; 3])?)?,
            [0.; 3],
            drop,
            shaded.then_some(color),
        )
    })
}

/// `kowloon/ceiling-fan`: a seeded ceiling fan on its downrod (room frame). Anchor: the
/// ceiling mount; the fan hangs below z = 0. Parameters: `drop` (m, 0.12–10, 0.28), `span`
/// (m blade diameter, 0.4–10, 0.9), `seed`.
pub(super) fn ceiling_fan(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let drop = a.number("drop", 0.28)?;
    let span = a.number("span", 0.9)?;
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::ceiling_fan(
            &mut on(mesh, room_pen("ceiling-fan", [0.; 3])?)?,
            [0.; 3],
            drop,
            span,
            &mut rng,
        )
    })
}

/// `kowloon/tube-light`: a fluorescent batten (room frame). Anchor: the centre of the
/// batten's mounting face; it hangs below z = 0 along X. Parameters: `length` (m, ≥ 0.1,
/// 1.6).
pub(super) fn tube_light(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.number("length", 1.6)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::tube_light(
            &mut on(mesh, room_pen("tube-light", [0.; 3])?)?,
            [-length / 2., 0., 0.],
            [length / 2., 0., 0.],
        )
    })
}

/// Pressed reflector and control gear for a surface-mounted twin fluorescent strip.
pub(super) fn twin_strip_housing(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut args = Arguments::new(name, values);
    let length = args.number("length", 1.2)?;
    let enclosed = args.boolean("enclosed", false)?;
    args.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::twin_strip_housing(
            &mut on(mesh, room_pen("luminaire", [0.; 3])?)?,
            length,
            enclosed,
        )
    })
}
/// `kowloon/wall-clock`: a seeded wall clock (room frame). Anchor: the centre of the dial
/// on the wall plane; it faces -Y. Parameters: `seed`.
pub(super) fn wall_clock(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::wall_clock(
            &mut on(mesh, room_pen("wall-clock", [0.; 3])?)?,
            [0.; 3],
            &mut rng,
        )
    })
}

/// `kowloon/calendar`: a seeded hanging wall calendar from the posters atlas (room frame).
/// Anchor: its hanging point on the wall plane; it faces -Y. Parameters: `seed`.
pub(super) fn calendar(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let mut rng = a.rng()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::calendar(
            &mut on(mesh, room_pen("calendar", [0.; 3])?)?,
            [0.; 3],
            &mut rng,
            true,
        )
    })
}

/// `kowloon/hanging-scale`: a hanging dial scale with chains and pan (room frame). Anchor:
/// the hook point; it hangs below z = 0. Parameters: `drop` (m, 0.5–20, 0.7), `color`
/// (#4a7899).
pub(super) fn hanging_scale(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let drop = a.number("drop", 0.7)?;
    let tint = a.color("color", "#4a7899")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::hanging_scale(
            &mut on(mesh, room_pen("hanging-scale", [0.; 3])?)?,
            [0.; 3],
            drop,
            tint,
        )
    })
}

/// `kowloon/stool`: a turned timber shop stool (room frame). Anchor: bottom-centre.
/// Parameters: `color` (#8e6747).
pub(super) fn stool(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let tint = a.color("color", "#8e6747")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        shop::fittings::stool(&mut on(mesh, room_pen("stool", [0.; 3])?)?, [0.; 3], tint)
    })
}
