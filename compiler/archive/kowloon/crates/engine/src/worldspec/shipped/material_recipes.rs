//! Material and stock authoring exposed by the shipped product.
//!
//! The host supplies source access and publishes the returned artifacts. The
//! selected recipe owns map names, material data and rendering.

use crate::materialspec::authoring::{Files, FontSpec, Inputs};
use crate::worldspec::themes::{
    kowloon::authoring::{
        appearances, atlas, bags, bulkhead_reflection, casement_finishes, clean_stock,
        fixture_finishes, grille_frame, intrinsic, kit, liquor_meshes, marking_art, ochre,
        prop_textures, refine, stock, stock_meshes, vine_leaves,
    },
    site_textures,
};
use skrifa::Font;
use std::path::{Path, PathBuf};
use superspec_codec::image::{self, Image};

pub fn shop_catalog_directory(checkout: &Path) -> PathBuf {
    checkout.join("crates/engine/src/worldspec/themes/kowloon/shop/assets")
}

/// Large static collections can publish one map at a time.
pub enum IntrinsicMaps {
    Site,
    Props,
}

impl IntrinsicMaps {
    pub fn emit(
        self,
        mut map: impl FnMut(&str, &[u8]) -> Result<(), String>,
    ) -> Result<(), String> {
        match self {
            Self::Site => {
                for (style, kinds) in site_textures::COLLECTIONS {
                    for kind in kinds {
                        map(
                            &format!("{style}-{kind}.png"),
                            &site_textures::texture(style, kind)?,
                        )?;
                    }
                }
                Ok(())
            }
            Self::Props => {
                map("cloth.png", &prop_textures::cloth()?)?;
                map("aircon.png", &prop_textures::aircon()?)
            }
        }
    }
}

pub enum Recipe<'a> {
    SnackPacket {
        image: Image,
        aspect: f64,
    },
    RefineStock {
        root: &'a Path,
        catalog: &'a Path,
    },
    StockAppearances {
        root: &'a Path,
        textures: &'a Path,
        snacks: bool,
    },
    CleanStock {
        root: &'a Path,
        textures: &'a Path,
    },
    Stock {
        root: &'a Path,
        textures: &'a Path,
        cartons: bool,
    },
    Balcony {
        source: &'a Path,
        cotton: &'a Image,
    },
    RestaurantAtlas {
        source: &'a Path,
        food: bool,
    },
    GrilleFrame,
    CasementFinishes,
    FixtureFinishes,
    PassageArt,
    MaintenanceMarkings,
    CabinetMarkings(Option<&'a [u8]>),
    VineLeaves,
    BulkheadReflection,
    PassageOchre,
    KitchenMetal,
    VentMetal(&'a Image),
    RestaurantTiles(&'a Image),
}

impl Recipe<'_> {
    pub fn render(self, inputs: &Inputs<'_>) -> Result<Files, String> {
        match self {
            Self::SnackPacket { image, aspect } => {
                let extended = stock_meshes::packet_image(image)?;
                Ok(vec![
                    ("snack-packet-base.png".into(), image::encode(&extended)?),
                    (
                        "snack-packet.json".into(),
                        stock_meshes::encode_faces(&mut stock_meshes::packet_faces(aspect)?)?,
                    ),
                ])
            }
            Self::RefineStock { root, catalog } => refine::bake(inputs, root, catalog),
            Self::StockAppearances {
                root,
                textures,
                snacks,
            } => appearances::bake(inputs, root, textures, snacks),
            Self::CleanStock { root, textures } => clean_stock::bake(inputs, root, textures),
            Self::Stock {
                root,
                textures,
                cartons,
            } => stock::bake_from(inputs, cartons, root, textures),
            Self::Balcony { source, cotton } => atlas::balcony(inputs, source, cotton),
            Self::RestaurantAtlas { source, food } => atlas::pack(inputs, source, food),
            Self::GrilleFrame => grille_frame::bake(),
            Self::CasementFinishes => casement_finishes::bake(),
            Self::FixtureFinishes => fixture_finishes::bake(),
            Self::PassageArt => marking_art::passage(),
            Self::MaintenanceMarkings => marking_art::maintenance(),
            Self::CabinetMarkings(source) => marking_art::cabinet(source),
            Self::VineLeaves => vine_leaves::bake(),
            Self::BulkheadReflection => Ok(vec![(
                bulkhead_reflection::FILE_NAME.into(),
                bulkhead_reflection::bake()?,
            )]),
            Self::PassageOchre => ochre::bake(),
            Self::KitchenMetal => intrinsic::kitchen().encode("kitchen-metal"),
            Self::VentMetal(source) => intrinsic::vent(source)?.encode("vent-metal"),
            Self::RestaurantTiles(source) => {
                intrinsic::restaurant_tiles(source)?.encode("restaurant-tiles")
            }
        }
    }
}

pub enum MeshRecipe {
    FinishLiquor,
    PrepareLiquor,
    ApplePile,
    BagClusters,
}

impl MeshRecipe {
    pub fn render(self, source: &[u8]) -> Result<Vec<u8>, String> {
        match self {
            Self::FinishLiquor => liquor_meshes::finish(source),
            Self::PrepareLiquor => liquor_meshes::prepare(source),
            Self::ApplePile => stock_meshes::apples(source),
            Self::BagClusters => bags::bake(source),
        }
    }
}

pub struct KitSelection<'a> {
    textures: Vec<&'static str>,
    extra: &'a str,
}

impl<'a> KitSelection<'a> {
    pub fn new(names: &[String], extra: &'a str, extend: bool) -> Result<Self, String> {
        let textures = if names.is_empty() {
            kit::TEXTURES.to_vec()
        } else {
            let mut selected = Vec::new();
            for name in names {
                let texture = kit::TEXTURES
                    .into_iter()
                    .find(|texture| *texture == name)
                    .ok_or_else(|| {
                        format!(
                            "Unknown Kowloon kit texture {name:?}. Choose from {}.",
                            kit::TEXTURES.join(", ")
                        )
                    })?;
                if !selected.contains(&texture) {
                    selected.push(texture);
                }
            }
            selected
        };
        if (!extra.is_empty() || extend) && !textures.contains(&"lettering") {
            return Err("Extra glyphs require the lettering recipe.".into());
        }
        Ok(Self { textures, extra })
    }

    /// Validate and draw lettering before handing the host any files to publish.
    pub fn render(
        self,
        shipped: Option<&Image>,
        load_font: &mut dyn FnMut(FontSpec) -> Result<Font, String>,
    ) -> Result<impl Iterator<Item = Result<Files, String>> + use<>, String> {
        let mut lettering = self
            .textures
            .contains(&"lettering")
            .then(|| match shipped {
                Some(image) => kit::lettering::extend(self.extra, image, load_font),
                None => kit::lettering::bake(self.extra, load_font),
            })
            .transpose()?;
        Ok(self.textures.into_iter().map(move |name| {
            if name == "lettering" {
                let (image, layout) = lettering.take().expect("lettering was selected");
                Ok(vec![
                    ("lettering.png".into(), image),
                    ("atlas.json".into(), layout),
                ])
            } else {
                Ok(vec![(
                    format!("{name}.png"),
                    image::encode(&kit::surfaces::bake(name))?,
                )])
            }
        }))
    }
}
