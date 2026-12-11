//! Offline foliage and texture preparation for SuperSpec delivery.
use std::{path::PathBuf, process::ExitCode};

#[path = "materials/data_textures.rs"]
mod data_textures;
#[path = "materials/delivery_atlas.rs"]
mod delivery_atlas;
#[path = "../delivery_frames.rs"]
mod delivery_frames;
#[path = "materials/delivery_textures.rs"]
mod delivery_textures;
#[path = "../files.rs"]
mod files;
#[path = "materials/foliage_textures.rs"]
mod foliage_textures;

const USAGE: &str = "SuperSpec materials and delivery tools
Usage: superspec-materials <command> [options]
  encode-city-data-textures  MANIFEST_JSON
  leaf-brush r8|f32  (options JSON stdin, linear red bytes or little-endian float32 stdout)
  leaf-card atlas|atlas-gzip|f32|relief  (options JSON stdin, atlas planes or little-endian float32 rows stdout)
  branch-card atlas|atlas-gzip|f32|relief  (family atlas or a card requested as JSON)
  leaf-stroke-normal rgba|rgba-gzip  (options JSON stdin, linear RGBA stdout)
  delivery-texture-profiles
  encode-delivery-texture  PROFILE WIDTH HEIGHT  (RGBA8 stdin, KTX2 stdout)
  filter-delivery-texture  PROFILE WIDTH HEIGHT TARGET_WIDTH TARGET_HEIGHT  (RGBA8 stdin and stdout)
  filter-delivery-textures  (framed texture jobs on stdin and stdout)
  read-delivery-ktx2  (framed KTX2 header and mip reads on stdin and stdout)
  layout-delivery-atlas  (padded cell JSON stdin, page JSON stdout)
  layout-rectangle-atlas  (ordered classified rectangles JSON stdin, page JSON stdout)
  layout-receiver-atlas  (receiver chart groups JSON stdin, pages JSON stdout)
  fill-delivery-atlas  WIDTH HEIGHT  (RGBA8 and coverage stdin, RGBA8 stdout)
  resample-delivery-charts  (framed chart rectangles and source pixels on stdin, framed RGBA8 stdout)
  paint-receiver-charts    (framed padded building charts and source pixels on stdin, framed RGBA8 stdout)";

fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let path = |value: &std::ffi::OsString| PathBuf::from(value);
    let texture_edge = |argument: &std::ffi::OsString| {
        argument
            .to_str()
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or("Delivery texture dimensions must be positive integers.")
    };
    match args.as_slice() {
        [name] if name == "layout-delivery-atlas" => {
            delivery_atlas::run(&mut std::io::stdin().lock(), &mut std::io::stdout().lock())
        }
        [name] if name == "layout-rectangle-atlas" => {
            delivery_atlas::rectangles(&mut std::io::stdin().lock(), &mut std::io::stdout().lock())
        }
        [name] if name == "layout-receiver-atlas" => {
            delivery_atlas::receivers(&mut std::io::stdin().lock(), &mut std::io::stdout().lock())
        }
        [name, encoding] if name == "leaf-brush" => foliage_textures::brush(encoding),
        [name, encoding] if name == "leaf-card" => foliage_textures::card(encoding),
        [name, encoding] if name == "branch-card" => foliage_textures::branch(encoding),
        [name, encoding] if name == "leaf-stroke-normal" => {
            foliage_textures::stroke_normals(encoding)
        }
        [name, width, height] if name == "fill-delivery-atlas" => delivery_atlas::fill(
            [texture_edge(width)?, texture_edge(height)?],
            &mut std::io::stdin().lock(),
            &mut std::io::stdout().lock(),
        ),
        [name] if name == "resample-delivery-charts" => delivery_atlas::charts(),
        [name] if name == "paint-receiver-charts" => delivery_atlas::paint_receivers(),
        [name] if name == "delivery-texture-profiles" => {
            delivery_textures::show(&mut std::io::stdout().lock())
        }
        [name] if name == "filter-delivery-textures" => delivery_textures::filter_stream(),
        [name] if name == "read-delivery-ktx2" => delivery_textures::read_stream(),
        [name, profile, width, height] if name == "encode-delivery-texture" => {
            delivery_textures::encode(
                profile.to_str().ok_or("Invalid texture profile name.")?,
                texture_edge(width)?,
                texture_edge(height)?,
                &mut std::io::stdin().lock(),
                &mut std::io::stdout().lock(),
            )
        }
        [name, profile, width, height, target_width, target_height]
            if name == "filter-delivery-texture" =>
        {
            delivery_textures::filter(
                profile.to_str().ok_or("Invalid texture profile name.")?,
                [texture_edge(width)?, texture_edge(height)?],
                [texture_edge(target_width)?, texture_edge(target_height)?],
                &mut std::io::stdin().lock(),
                &mut std::io::stdout().lock(),
            )
        }
        [name, manifest] if name == "encode-city-data-textures" => {
            data_textures::run(&path(manifest))
        }
        [name] if name == "--help" || name == "-h" => {
            println!("{USAGE}");
            Ok(())
        }
        [name] if name == "--version" => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
