use super::{Display, Shelf};
use crate::construction::graphic_pop::visual;
use serde_json::json;

struct DisplayProp {
    id: &'static str,
    asset: &'static str,
    // Offsets across the opening, out from the backing, and above its midpoint.
    placement: [f64; 3],
    spacer_size: [f64; 2],
    // Each spacer's across and vertical offsets from the prop, then its depth.
    spacers: [[f64; 3]; 2],
}

// Match the mounted arrangement in the authored Graphic Pop room.
const TIERS: [&[DisplayProp]; 3] = [
    &[
        DisplayProp {
            id: "k57",
            asset: "@standard/tokyo-y2k/showroom/klali-k57.geometry.json",
            placement: [-0.169, 0.051, -0.0025],
            spacer_size: [0.044, 0.030],
            spacers: [[-0.2347, 0.0091, 0.0239], [0.051, 0.0141, 0.015]],
        },
        DisplayProp {
            id: "k03",
            asset: "@standard/tokyo-y2k/showroom/klali-k03.geometry.json",
            placement: [0.3351, 0.0283, -0.010],
            spacer_size: [0.023, 0.018],
            spacers: [[-0.0896, 0.0012, 0.015], [0.072, 0.0165, 0.0265]],
        },
    ],
    &[
        DisplayProp {
            id: "k24",
            asset: "@standard/tokyo-y2k/showroom/klali-k24.geometry.json",
            placement: [-0.33405, 0.036, 0.0509],
            spacer_size: [0.044, 0.030],
            spacers: [[-0.2775, 0.0011, 0.0156], [0.2351, 0.0347, 0.0157]],
        },
        DisplayProp {
            id: "k09",
            asset: "@standard/tokyo-y2k/showroom/klali-k09.geometry.json",
            placement: [0.47838, 0.030, 0.03172],
            spacer_size: [0.023, 0.018],
            spacers: [[-0.0417, -0.0856, 0.015], [0.0485, 0.0131, 0.018]],
        },
    ],
    &[DisplayProp {
        id: "k86",
        asset: "@standard/tokyo-y2k/showroom/klali-k86.geometry.json",
        placement: [-0.28384, 0.0616, 0.0049],
        spacer_size: [0.044, 0.030],
        spacers: [[-0.227, 0.0284, 0.030], [0.438, 0.0187, 0.0316]],
    }],
];

pub(super) fn place(display: &mut Display<'_, '_>, shelf: Shelf, row: usize) -> bool {
    let Some(props) = TIERS.get(row) else {
        return false;
    };
    if shelf.width < 1.44 || shelf.height < 0.40 || shelf.depth < 0.16 {
        return false;
    }
    let along = if display.mount.inverted() { -1. } else { 1. };
    let position = |x, depth, z| {
        display.mount.point(
            [
                shelf.center + along * x,
                shelf.front + shelf.depth - depth,
                shelf.bottom + shelf.height * 0.5 + z,
            ],
            display.zone.floor,
        )
    };
    for prop in *props {
        let [x, depth, z] = prop.placement;
        let id = format!("{}-showcase-{}", display.name, prop.id);
        visual(
            display.output,
            display.zone.source,
            &id,
            prop.asset,
            position(x, depth, z),
            display.mount.yaw(),
            false,
            &json!({}),
            "probes",
        );
        let [width, height] = prop.spacer_size;
        for (index, &[offset, rise, projection]) in prop.spacers.iter().enumerate() {
            visual(
                display.output,
                display.zone.source,
                &format!("{id}-spacer-{index}"),
                "@standard/tokyo-y2k/furniture/showroom-wall-spacer.geometry.json",
                position(x + offset, 0., z + rise),
                display.mount.yaw(),
                false,
                &json!({"width":width,"height":height,"projection":projection,"tint":"#60535c"}),
                "probes",
            );
        }
    }
    true
}
