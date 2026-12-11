use crate::files;
use flate2::{Compression, write::GzEncoder};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use std::{ffi::OsStr, io::Write};
use superspec_engine::treespec::looks::canopy::{branch_cards, brush, cards, stroke_normals};

fn options<T: DeserializeOwned>(name: &str) -> Result<T, String> {
    let input =
        files::take_bounded(std::io::stdin().lock(), 4096).map_err(|error| match error {
            files::Bounded::Io(error) => format!("Cannot read {name} options: {error}"),
            files::Bounded::Exceeded => format!("{name} options exceed 4096 bytes."),
        })?;
    serde_json::from_slice(&input).map_err(|error| format!("{name} options: {error}"))
}

fn write(bytes: &[u8]) -> Result<(), String> {
    std::io::stdout()
        .write_all(bytes)
        .map_err(|error| error.to_string())
}

pub(super) fn brush(encoding: &OsStr) -> Result<(), String> {
    let red8 = match encoding.to_str() {
        Some("r8") => true,
        Some("f32") => false,
        _ => return Err("Leaf brush encoding must be r8 or f32.".into()),
    };
    let options = options("Leaf brush")?;
    files::cancel_on_ctrl_c()?;
    let ranks = brush::raster(&options, &files::cancelled)?;
    let bytes = if red8 {
        brush::red8(&ranks)
    } else {
        ranks.into_iter().flat_map(f32::to_le_bytes).collect()
    };
    write(&bytes)
}

pub(super) fn card(encoding: &OsStr) -> Result<(), String> {
    files::cancel_on_ctrl_c()?;
    match encoding.to_str() {
        Some("atlas") | Some("atlas-gzip") => {
            let atlas = cards::atlas(&options("Leaf card atlas")?, &files::cancelled)?;
            write_atlas(&[&atlas.pigment, &atlas.normals], encoding == "atlas-gzip")
        }
        Some("f32") => write_card(cards::raster(&options("Leaf card")?, &files::cancelled)?),
        Some("relief") => write_relief("Leaf card relief", cards::raster),
        _ => Err("Leaf card encoding must be atlas, atlas-gzip, f32, or relief.".into()),
    }
}

pub(super) fn branch(encoding: &OsStr) -> Result<(), String> {
    files::cancel_on_ctrl_c()?;
    match encoding.to_str() {
        Some("atlas") | Some("atlas-gzip") => {
            let atlas = branch_cards::family_atlas(&files::cancelled)?;
            write_atlas(&[&atlas.pixels], encoding == "atlas-gzip")
        }
        Some("f32") => write_card(branch_cards::raster(
            &options("Branch card")?,
            &files::cancelled,
        )?),
        Some("relief") => write_relief("Branch card relief", branch_cards::raster),
        _ => Err("Branch card encoding must be atlas, atlas-gzip, f32, or relief.".into()),
    }
}

pub(super) fn stroke_normals(encoding: &OsStr) -> Result<(), String> {
    if !matches!(encoding.to_str(), Some("rgba" | "rgba-gzip")) {
        return Err("Leaf stroke normal encoding must be rgba or rgba-gzip.".into());
    }
    let options = options("Leaf stroke normals")?;
    files::cancel_on_ctrl_c()?;
    let normals = stroke_normals::raster(&options, &files::cancelled)?;
    write_atlas(&[&normals.rgba], encoding == "rgba-gzip")
}

fn write_atlas(planes: &[&[u8]], gzip: bool) -> Result<(), String> {
    let mut stream = std::io::stdout().lock();
    let send = |stream: &mut dyn Write| {
        for plane in planes {
            stream.write_all(plane).map_err(|error| error.to_string())?;
        }
        Ok::<_, String>(())
    };
    if !gzip {
        return send(&mut stream);
    }
    let mut compressed = GzEncoder::new(stream, Compression::best());
    send(&mut compressed)?;
    compressed
        .finish()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn write_card(card: cards::Card) -> Result<(), String> {
    write(
        &card
            .pixels
            .into_iter()
            .flatten()
            .flat_map(f32::to_le_bytes)
            .collect::<Vec<_>>(),
    )
}

fn write_relief<T: DeserializeOwned>(
    name: &str,
    raster: impl FnOnce(&T, &dyn Fn() -> bool) -> Result<cards::Card, String>,
) -> Result<(), String> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Relief<T> {
        card: T,
        radii: Vec<usize>,
    }
    let Relief { card, radii } = options(name)?;
    if !(1..=8).contains(&radii.len()) {
        return Err("Supply one to eight card relief radii.".into());
    }
    let card = raster(&card, &files::cancelled)?;
    let bytes = radii.len() * card.pixels.len() * 20;
    if bytes > 64 * 1024 * 1024 {
        return Err("Card relief exceeds its output byte allowance.".into());
    }
    let mut output = Vec::with_capacity(bytes);
    for radius in radii {
        let map = cards::melt(&card, radius, &files::cancelled)?;
        output.extend(
            map.into_iter()
                .flat_map(|p| [p.coverage, p.tone, p.hue, p.normal[0], p.normal[1]])
                .flat_map(f32::to_le_bytes),
        );
    }
    write(&output)
}
