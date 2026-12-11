//! Precompute the gallery pigment from the original material at its authored coordinates.
use std::{collections::BTreeMap, path::Path, sync::Arc};
use superspec_codec::image;
use superspec_engine::materialspec::program::{
    self, FieldValue, Inputs, OutputSet, Sample, Sources,
};

const ENTRY: &str = "@standard/concrete/painterly.material.ts";
const MASK: &str = "@standard/textures/concrete-hue-blur-noise.png";
const SIZE: usize = 896;
const DENSITY: f64 = 32.;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let output = std::env::args_os()
        .nth(1)
        .ok_or("supply an output PNG path")?;
    let assets = Path::new(env!("CARGO_MANIFEST_DIR")).join("../engine/src");
    let source = superspec_catalog::material_module(ENTRY).ok_or("missing concrete source")?;
    let program = program::compile(&Sources {
        entry: ENTRY.into(),
        modules: BTreeMap::from([(ENTRY.into(), source.into())]),
    })
    .map_err(|errors| format!("{errors:?}"))?;
    let file = superspec_catalog::asset(MASK).ok_or("missing hue blur mask")?;
    let decoded = image::decode(&std::fs::read(assets.join(file.source))?)?;
    let mut inputs = Inputs::default();
    inputs.images.insert(
        MASK.into(),
        Arc::new(program::Image {
            width: decoded.width,
            height: decoded.height,
            rgba: decoded.rgba,
        }),
    );
    let field = program.select_fields(&["hueNoise"])?;
    let mut evaluator = program.evaluator(&inputs).map_err(|e| e.message)?;
    let mut values = Vec::new();
    let mut rgba = Vec::with_capacity(SIZE * SIZE * 4);
    let coordinate = |cell: usize| (cell as f64 + 0.5 - SIZE as f64 * 0.5) / DENSITY;
    for y in (0..SIZE).rev() {
        let row: Vec<_> = (0..SIZE)
            .map(|x| Sample {
                surface: [coordinate(x), coordinate(y)],
                footprint: 1. / 256.,
                ..Default::default()
            })
            .collect();
        evaluator.replenish_row(SIZE);
        evaluator
            .evaluate_row(&row, OutputSet::NONE, &field, &mut values)
            .map_err(|e| e.message)?;
        for sample in &values {
            let FieldValue::Scalar(hue) = sample else {
                return Err("concrete pigment changed type".into());
            };
            let value = (hue.clamp(0., 1.) * 255.).round() as u8;
            rgba.extend_from_slice(&[value, value, value, 255]);
        }
    }
    let bytes = image::encode_small_cancellable(
        &image::Image {
            width: SIZE,
            height: SIZE,
            rgba,
            mime: "image/png",
        },
        &|| false,
    )?;
    let destination = Path::new(&output);
    let directory = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut staging = tempfile::NamedTempFile::new_in(directory)?;
    std::io::Write::write_all(&mut staging, &bytes)?;
    staging.persist(destination)?;
    Ok(())
}
