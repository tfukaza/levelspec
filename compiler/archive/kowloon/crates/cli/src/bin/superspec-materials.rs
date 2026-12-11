//! Regenerates intrinsic material maps into a new directory for review or publication. Each
//! command reads its inputs, runs one engine authoring recipe and writes the result.
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use superspec_codec::image::{self, Image};
use superspec_engine::{
    itemspec::embedded_images,
    materialspec::authoring::{
        Files, Inputs, Maps, concrete, image_ops, intrinsic, ribbed_opal_cover, timber,
        weathered_zinc,
    },
    worldspec::shipped::material_recipes::{self, IntrinsicMaps, MeshRecipe, Recipe},
};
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
#[path = "materials/kit.rs"]
mod kit;
#[path = "../material_library.rs"]
mod material_library;
#[path = "materials/reflections.rs"]
mod reflections;

/// Offline regeneration reads each stage's updated catalogs from the authored distribution.
fn shop_catalog_directory() -> Result<PathBuf, String> {
    let checkout = std::env::var_os("SUPERSPEC_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    let path = material_recipes::shop_catalog_directory(&checkout);
    if !path.is_dir() {
        return Err(format!(
            "Offline catalog inputs are missing at {}. Set SUPERSPEC_ROOT to a SuperSpec source checkout; authored source art remains in the supplied LevelSpec project root.",
            path.display()
        ));
    }
    Ok(path)
}

trait WriteMaps {
    fn write(self, out: &Path, name: &str) -> Result<(), String>;
}
impl WriteMaps for Maps {
    fn write(self, out: &Path, name: &str) -> Result<(), String> {
        publish(out, self.encode(name)?)
    }
}

fn decode(path: &Path) -> Result<Image, String> {
    image::decode(&fs::read(path).map_err(|e| e.to_string())?)
}

fn inputs() -> Inputs<'static> {
    fn catalog(name: &str) -> Result<Vec<u8>, String> {
        read(&shop_catalog_directory()?.join(name))
    }
    Inputs {
        read: &read,
        exists: &Path::exists,
        catalog: &catalog,
    }
}
fn publish(out: &Path, files: Files) -> Result<(), String> {
    fs::create_dir(out).map_err(|e| e.to_string())?;
    for (name, bytes) in files {
        fs::write(out.join(name), bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn publish_recipe(out: &Path, recipe: Recipe<'_>) -> Result<(), String> {
    publish(out, recipe.render(&inputs())?)
}

fn kit_textures(output: &Path, args: &[std::ffi::OsString]) -> Result<(), String> {
    let mut args = args.iter();
    let mut font_dir = None;
    let mut extra = "";
    let mut extend = None;
    let mut names = Vec::new();
    while let Some(argument) = args.next() {
        match argument.to_str() {
            Some("--fonts") => {
                font_dir = Some(Path::new(args.next().ok_or("Missing font directory.")?))
            }
            Some("--extra") => {
                extra = args
                    .next()
                    .and_then(|arg| arg.to_str())
                    .ok_or("Missing UTF-8 extra glyphs.")?
            }
            Some("--extend") => {
                extend = Some(Path::new(
                    args.next().ok_or("Missing shipped atlas image.")?,
                ))
            }
            Some(name) => names.push(name.to_owned()),
            None => return Err("Texture name must be valid UTF-8.".into()),
        }
    }
    kit::bake(output, font_dir, &names, extra, extend)
}

const USAGE: &str = "\
Usage: superspec-materials RECIPE INPUTS OUTPUT
  site-textures | kowloon-prop-textures | kitchen-metal | brushed-metal | fixture-finishes | grille-frame | casement-finishes  NEW_DIRECTORY
  sand-cast-iron | ribbed-opal-cover | vine-leaves | maintenance-zinc | passage-ochre  NEW_DIRECTORY
  cabinet-markings [CLEAN_PRINT_PNG] NEW_DIRECTORY
  passage-art | maintenance-markings  NEW_DIRECTORY
  bulkhead-reflection  NEW_DIRECTORY|-  (use - for PNG stdout)
  prepare-reflections  CAPTURES_JSON NEW_DIRECTORY [--strong]
  kowloon-kit-textures  NEW_DIRECTORY [TEXTURE ...] [--fonts DIRECTORY] [--extra CHARACTERS] [--extend LETTERING_PNG]
  concrete  SOURCE_A SOURCE_B NEW_DIRECTORY
  vent-metal | restaurant-tiles | shop-timber  SOURCE_PNG NEW_DIRECTORY
  crate-wear | shop-cartons  REPOSITORY [ATLAS_DIRECTORY] NEW_DIRECTORY
  stock-appearances | clean-stock | snack-packets  REPOSITORY ATLAS_DIRECTORY NEW_DIRECTORY
  refine-stock  REPOSITORY RAW_BAKE_CATALOG NEW_DIRECTORY
  pack-liquor | pack-restaurant-food  BAKE_DIRECTORY NEW_DIRECTORY
  pack-balcony  BAKE_DIRECTORY COTTON_PNG NEW_DIRECTORY
  extract-glb-maps  SOURCE_GLB ASSET_NAME OUTPUT_DIRECTORY
  bag-clusters | prepare-liquor-meshes | finish-liquor-meshes | apple-pile  SOURCE_JSON OUTPUT_JSON
  repair-snack-packet  SOURCE_PNG ASPECT_RATIO NEW_DIRECTORY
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
  paint-receiver-charts    (framed padded building charts and source pixels on stdin, framed RGBA8 stdout)
  resize-stock-texture  SOURCE_IMAGE MAX_EDGE OUTPUT_PNG";

fn read(path: &Path) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|e| e.to_string())
}
fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::write(path, bytes).map_err(|e| e.to_string())
}

/// Writes the maps embedded in a GLB beside its stem, removing ones the GLB no longer has.
fn extract_maps(source: &Path, stem: &str, out: &Path) -> Result<(), String> {
    embedded_images::extract(&read(source)?, stem, &mut |name, bytes| {
        let path = out.join(name);
        if let Some(bytes) = bytes {
            write(&path, bytes)
        } else if path.is_file() {
            fs::remove_file(path).map_err(|e| e.to_string())
        } else {
            Ok(())
        }
    })
}

fn intrinsic_maps(out: &Path, recipe: IntrinsicMaps) -> Result<(), String> {
    fs::create_dir(out).map_err(|e| e.to_string())?;
    recipe.emit(|name, bytes| write(&out.join(name), bytes))
}

fn snack_packet(source: &Path, aspect: f64, out: &Path) -> Result<(), String> {
    if !aspect.is_finite() || aspect <= 0. {
        return Err("Packet aspect ratio must be positive and finite.".into());
    }
    publish_recipe(
        out,
        Recipe::SnackPacket {
            image: decode(source)?,
            aspect,
        },
    )
}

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
        [name, source, asset, output] if name == "extract-glb-maps" => extract_maps(
            &path(source),
            asset.to_str().ok_or("Invalid asset name.")?,
            &path(output),
        ),
        [name] if name == "--help" || name == "-h" => {
            println!("{USAGE}");
            Ok(())
        }
        [name, output, options @ ..] if name == "kowloon-kit-textures" => {
            kit_textures(&path(output), options)
        }
        [name, output] if name == "kowloon-prop-textures" => {
            intrinsic_maps(&path(output), IntrinsicMaps::Props)
        }
        [name, output] if name == "site-textures" => {
            intrinsic_maps(&path(output), IntrinsicMaps::Site)
        }
        [name, source, output] if name == "finish-liquor-meshes" => write(
            &path(output),
            &MeshRecipe::FinishLiquor.render(&read(&path(source))?)?,
        ),
        [name, source, output] if name == "prepare-liquor-meshes" => write(
            &path(output),
            &MeshRecipe::PrepareLiquor.render(&read(&path(source))?)?,
        ),
        [name, source, output] if name == "apple-pile" => write(
            &path(output),
            &MeshRecipe::ApplePile.render(&read(&path(source))?)?,
        ),
        [name, source, edge, output] if name == "resize-stock-texture" => {
            let edge = edge
                .to_str()
                .and_then(|arg| arg.parse().ok())
                .ok_or("Invalid texture edge.")?;
            if !(1..=4096).contains(&edge) {
                return Err("Texture edge must be between 1 and 4096 pixels.".into());
            }
            let resized = image_ops::resize_max(&decode(&path(source))?, edge)?;
            write(&path(output), &image::encode(&resized)?)
        }
        [name, source, aspect, output] if name == "repair-snack-packet" => {
            let aspect = aspect
                .to_str()
                .and_then(|arg| arg.parse().ok())
                .ok_or("Invalid packet aspect ratio.")?;
            snack_packet(&path(source), aspect, &path(output))
        }
        [name, root, catalog, output] if name == "refine-stock" => publish_recipe(
            &path(output),
            Recipe::RefineStock {
                root: &path(root),
                catalog: &path(catalog),
            },
        ),
        [name, root, textures, output]
            if name == "stock-appearances" || name == "snack-packets" =>
        {
            publish_recipe(
                &path(output),
                Recipe::StockAppearances {
                    root: &path(root),
                    textures: &path(textures),
                    snacks: name == "snack-packets",
                },
            )
        }
        [name, root, textures, output] if name == "clean-stock" => publish_recipe(
            &path(output),
            Recipe::CleanStock {
                root: &path(root),
                textures: &path(textures),
            },
        ),
        [name, root, textures, output] if name == "crate-wear" || name == "shop-cartons" => {
            publish_recipe(
                &path(output),
                Recipe::Stock {
                    root: &path(root),
                    textures: &path(textures),
                    cartons: name == "shop-cartons",
                },
            )
        }
        [name, source, output] if name == "bag-clusters" => {
            let json = MeshRecipe::BagClusters.render(&read(&path(source))?)?;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path(output))
                .and_then(|mut file| file.write_all(&json))
                .map_err(|e| e.to_string())
        }
        [name, source, cotton, output] if name == "pack-balcony" => publish_recipe(
            &path(output),
            Recipe::Balcony {
                source: &path(source),
                cotton: &decode(&path(cotton))?,
            },
        ),
        [name, source, output] if name == "pack-liquor" || name == "pack-restaurant-food" => {
            publish_recipe(
                &path(output),
                Recipe::RestaurantAtlas {
                    source: &path(source),
                    food: name == "pack-restaurant-food",
                },
            )
        }
        [name, output] if name == "grille-frame" => {
            publish_recipe(&path(output), Recipe::GrilleFrame)
        }
        [name, output] if name == "casement-finishes" => {
            publish_recipe(&path(output), Recipe::CasementFinishes)
        }
        [name, output] if name == "fixture-finishes" => {
            publish_recipe(&path(output), Recipe::FixtureFinishes)
        }
        [name, output] if name == "brushed-metal" => {
            intrinsic::brushed_metal().write(&path(output), "brushed-metal")
        }
        [name, output] if name == "sand-cast-iron" => {
            let mut maps = intrinsic::sand_cast_iron().encode("drain")?;
            maps[0].0 = "drain-base.png".into();
            publish(&path(output), maps)
        }
        [name, output] if name == "ribbed-opal-cover" => {
            publish(&path(output), ribbed_opal_cover()?)
        }
        [name, output] if name == "maintenance-zinc" => publish(
            &path(output),
            vec![("maintenance-zinc.png".into(), weathered_zinc()?)],
        ),
        [name, output] if name == "passage-art" => {
            publish_recipe(&path(output), Recipe::PassageArt)
        }
        [name, output] if name == "maintenance-markings" => {
            publish_recipe(&path(output), Recipe::MaintenanceMarkings)
        }
        [name, output] if name == "cabinet-markings" => {
            publish_recipe(&path(output), Recipe::CabinetMarkings(None))
        }
        [name, source, output] if name == "cabinet-markings" => {
            let source = path(source);
            let bytes = files::read_bounded(&source, superspec_codec::image::MAX_IMAGE_BYTES)
                .map_err(|error| match error {
                    files::Bounded::Io(error) => format!("{}: {error}", source.display()),
                    files::Bounded::Exceeded => {
                        format!(
                            "{} exceeds the source image byte allowance.",
                            source.display()
                        )
                    }
                })?;
            let maps = Recipe::CabinetMarkings(Some(&bytes))
                .render(&inputs())
                .map_err(|error| format!("{}: {error}", source.display()))?;
            publish(&path(output), maps)
        }
        [name, output] if name == "vine-leaves" => {
            publish_recipe(&path(output), Recipe::VineLeaves)
        }
        [name, output] if name == "bulkhead-reflection" => {
            let files = Recipe::BulkheadReflection.render(&inputs())?;
            if output == "-" {
                let (_, bytes) = &files[0];
                std::io::stdout()
                    .lock()
                    .write_all(bytes)
                    .map_err(|error| error.to_string())
            } else {
                publish(&path(output), files)
            }
        }
        [name, input, output, settings @ ..] if name == "prepare-reflections" => {
            let strong = match settings {
                [] => false,
                [flag] if flag == "--strong" => true,
                _ => return Err("prepare-reflections accepts the optional --strong flag.".into()),
            };
            let prepared = reflections::prepare(&path(input), strong)?;
            publish(
                &path(output),
                vec![("reflection-probes.json".into(), prepared)],
            )
        }
        [name, output] if name == "passage-ochre" => {
            publish_recipe(&path(output), Recipe::PassageOchre)
        }
        [name, first, second, output] if name == "concrete" => {
            concrete::bake(&decode(&path(first))?, &decode(&path(second))?)?
                .write(&path(output), "concrete-shared")
        }
        [name, root, output] if name == "crate-wear" || name == "shop-cartons" => publish_recipe(
            &path(output),
            Recipe::Stock {
                root: &path(root),
                textures: &material_library::directory()?,
                cartons: name == "shop-cartons",
            },
        ),
        [name, output] if name == "kitchen-metal" => {
            publish_recipe(&path(output), Recipe::KitchenMetal)
        }
        [name, source, output] if name == "shop-timber" => {
            timber::bake(&decode(&path(source))?)?.write(&path(output), "shop-timber")
        }
        [name, source, output] if name == "vent-metal" => {
            publish_recipe(&path(output), Recipe::VentMetal(&decode(&path(source))?))
        }
        [name, source, output] if name == "restaurant-tiles" => publish_recipe(
            &path(output),
            Recipe::RestaurantTiles(&decode(&path(source))?),
        ),
        _ => Err(USAGE.into()),
    }
}

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}
