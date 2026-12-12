//! Portable, metre-mapped textures for recipes with a proven surface period.

use super::super::{
    Artifact, Diagnostic, Mapping, Output, Profile, Receiver, Request, Session, receiver,
    surface_seams,
};
use super::session::{MATERIAL_LANGUAGE, decoded_assets, decoded_image, dependency, json, node, source_nodes};
use super::{BakedReceiver, Group, encode::BakedImage};
use crate::runtime::dependencies::Plan;
use crate::{
    geometry_recipes::definition::ResolvedSurfaceSeam,
    materialspec::program::{BakeRequest, Domain, Inputs, Program},
};
use std::{collections::BTreeMap, sync::Arc};
use superspec_codec::image;
use superspec_geometry::{
    math::{V3, cross, dot, sub, unit},
    mesh::metric_plane_axes,
};
use superspec_model::instances::{
    IDENTITY, ImageResource, Instance, LocalMesh, Model, determinant,
};
use superspec_types::{
    diagnostic::SourceLocation,
    material::{CREASE_ATTRIBUTE, LiveArgument, Material},
};

pub(crate) struct TileMaterial {
    material: Material,
    images: BTreeMap<String, ImageResource>,
    /// The creases a tiled mesh's `_CREASE` signal follows, when a live input reads one.
    creases: Option<super::crease_signal::CreaseResponse>,
}

fn accepts_repeat(request: &Request) -> bool {
    !request.receivers.is_empty()
        && request.inspection.is_none()
        && request
            .layers
            .iter()
            .all(|layer| layer.entry == surface_seams::ENTRY)
        && request
            .domain
            .iter()
            .all(|value| value.is_finite() && *value > 0. && *value <= 10_000.)
        && unit(request.gravity).is_ok()
}

/// How a tile's coordinates may be laid on a receiver.
#[derive(Clone, Copy, PartialEq)]
enum Layout {
    /// Only where the request's own projection keeps the surface's size.
    Projected,
    /// Shared tiles of a recipe with its own pattern: a face the projection would stretch lies
    /// in its own plane of the mapping's frame, and a curved patch is laid flat.
    Patterned,
    /// A shared tile with blended borders and no pattern to keep: such a face lies in its own
    /// world plane.
    Blended,
}

impl Layout {
    fn of(shared: bool, blended: bool) -> Self {
        match (shared, blended) {
            (_, true) => Self::Blended,
            (true, false) => Self::Patterned,
            (false, false) => Self::Projected,
        }
    }
}

fn repeat_mesh(
    receiver: &Receiver,
    request: &Request,
    period: [f64; 2],
    layout: Layout,
) -> Result<(LocalMesh, Vec<ResolvedSurfaceSeam>), &'static str> {
    let mesh = mapped_mesh(receiver, request, period, layout)?;
    let overlays = match request.surface_seams.get(&receiver.id) {
        Some(seams) => surface_seams::on_tile(seams, &mesh, period).ok_or("surface seams")?,
        None => Vec::new(),
    };
    Ok((mesh, overlays))
}

/// Which receivers a repeating tile can serve, when the request's recipe, layers and lower
/// levels allow one at all. A receiver a page was cut from keeps its page.
pub(in crate::authoring) fn repeat_receivers(
    request: &Request,
    program: &Program,
    shared: Option<f64>,
) -> Option<Vec<bool>> {
    let (period, _, blended) = program.tile_period(&request.parameters, shared)?;
    let layout = Layout::of(shared.is_some(), blended);
    if !accepts_repeat(request)
        || !super::lods::repeat_keeps_lod_layout(
            request,
            super::lods::effective_levels(request, &program.metadata().lods),
        )
    {
        return None;
    }
    Some(
        request
            .receivers
            .iter()
            .map(|receiver| {
                !request.page_contexts.contains_key(&receiver.id)
                    && tile_size(
                        request,
                        period,
                        request.density_of(&receiver.id),
                        false,
                        program.repeat_pixel_limit(),
                    )
                    .is_ok()
                    && repeat_mesh(receiver, request, period, layout).is_ok()
            })
            .collect(),
    )
}

impl Session {
    pub(super) fn repeated_material(
        &self,
        request: &Request,
        program: &Arc<Program>,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<Output>, Vec<Diagnostic>> {
        let declined = |reason: &'static str| {
            self.material_bake.record(|stats| {
                *stats.repeat_declined.entry(reason).or_default() += request.receivers.len() as u64;
                *stats.repeat_declined_by_recipe.entry(format!("{reason}: {}", request.entry)).or_default() += request.receivers.len() as u64;
            });
            Ok(None)
        };
        if !accepts_repeat(request) {
            return declined(if request.inspection.is_some() {
                "inspection"
            } else if request.receivers.is_empty() {
                "no receivers"
            } else if request
                .layers
                .iter()
                .any(|layer| layer.entry != surface_seams::ENTRY)
            {
                "layers"
            } else {
                "domain"
            });
        }
        if request
            .receivers
            .iter()
            .any(|receiver| request.page_contexts.contains_key(&receiver.id))
        {
            return declined("page contexts");
        }
        let Some((period, reads, blended)) =
            program.tile_period(&request.parameters, self.shared_tile_period)
        else {
            return declined("recipe");
        };
        let layout = Layout::of(self.shared_tile_period.is_some(), blended);
        // A small receiver can still carry a repeat much larger than its visible
        // footprint. The paged build can bake just that footprint at full density.
        if self.page_materials
            && request.profile != Profile::Preview
            && request.receivers.iter().any(|receiver| {
                tile_size(
                    request,
                    period,
                    request.density_of(&receiver.id),
                    false,
                    program.repeat_pixel_limit(),
                )
                .is_err()
            })
        {
            return declined("tile size");
        }
        let Some(meshes) = request
            .receivers
            .iter()
            .map(|receiver| repeat_mesh(receiver, request, period, layout))
            .collect::<Vec<_>>()
            .into_iter()
            .collect::<Result<Vec<_>, _>>()
            .ok()
        else {
            self.material_bake.record(|stats| {
                for receiver in &request.receivers {
                    let reason = repeat_mesh(receiver, request, period, layout)
                        .err()
                        .unwrap_or("mesh: beside another");
                    *stats.repeat_declined.entry(reason).or_default() += 1;
                    *stats.repeat_declined_by_recipe.entry(format!("{reason}: {}", request.entry)).or_default() += 1;
                }
            });
            return Ok(None);
        };
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let mut model = Model {
            id: "studio/material".into(),
            name: "Material preview".into(),
            ..Model::default()
        };
        let mut layouts = Vec::with_capacity(meshes.len());
        let mut tiles = BTreeMap::new();
        let (source, images) = source_nodes(program, request, assets).map_err(&fail)?;
        let asked = Inputs {
            parameters: request.parameters.clone(),
            seed: request.seed,
            ..Inputs::default()
        };
        // With shared tiles, parameters that only scale base colour, roughness or metalness, or
        // only feed live operations, move to the material, so requests that differ only in them
        // share one tile.
        let (values, factors) = if self.shared_tile_period.is_some() {
            super::tint_factor::factor_parameters(program, &asked, period)
        } else {
            (asked.clone(), None)
        };
        // The tile's own material carries the neutral inputs' live operations and crease
        // response; moved parameters need the requested ones, made once for the request.
        let mut own: Option<(Material, Option<super::crease_signal::CreaseResponse>)> = None;
        let fingerprint = program
            .input_fingerprint(&values, &reads)
            .map_err(|error| vec![error.into()])?;
        for (receiver, (mesh, overlays)) in request.receivers.iter().zip(meshes) {
            if let Some(features) = request.features.get(&receiver.id) {
                crate::materialspec::program::NamedFeatures::validate(features).map_err(&fail)?;
            }
            let (resolution, requested, fit) = request.chart_sizing(&receiver.id);
            let size = tile_size(
                request,
                period,
                requested,
                fit,
                program.repeat_pixel_limit(),
            )
            .map_err(&fail)?;
            let seam_key = json(&overlays);
            let texture = match tiles.entry((size, seam_key.clone())) {
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    let mut nodes = source.clone();
                    let mut inputs = json(&(
                        period,
                        size,
                        &fingerprint,
                        request.profile != Profile::Preview,
                    ));
                    if !overlays.is_empty() {
                        inputs.extend(seam_key);
                    }
                    if blended {
                        inputs.extend(b"blended-borders-v1");
                    }
                    nodes.push(node(
                        "tile".into(),
                        if overlays.is_empty() {
                            "metric-repeat-v3"
                        } else {
                            "metric-seamed-repeat-v2"
                        },
                        inputs,
                        vec![
                            dependency("program", "program"),
                            dependency("assets", "assets"),
                        ],
                    ));
                    let plan =
                        Plan::new(nodes, vec!["tile".into()]).map_err(|e| fail(e.to_string()))?;
                    let key = plan.key("tile").expect("planned repeat tile");
                    let complete = self
                        .runtime
                        .run(
                            self.build_epoch(),
                            &plan,
                            cancelled,
                            |node, dependencies, cancelled| match node.implementation.as_str() {
                                "source-image-v2" => decoded_image(
                                    &images[node.id.strip_prefix("image/").expect("image node")],
                                ),
                                "material-assets-v1" => {
                                    decoded_assets(&images, dependencies, &self.mips)
                                }
                                MATERIAL_LANGUAGE => Ok((
                                    Artifact::Program(Arc::clone(program)),
                                    program.retained_bytes(),
                                )),
                                "metric-repeat-v3" | "metric-seamed-repeat-v2" => {
                                    let Artifact::Inputs(inputs) = dependencies["assets"].as_ref()
                                    else {
                                        unreachable!()
                                    };
                                    let tile = self.material_bake.repeat_tile(key, || {
                                        let inputs = Inputs {
                                            parameters: values.parameters.clone(),
                                            seed: values.seed,
                                            ..(**inputs).clone()
                                        };
                                        let _timing = self.material_bake.evaluation(&request.entry);
                                        let baked = bake_tile(
                                            program,
                                            &inputs,
                                            period,
                                            size,
                                            request.profile,
                                            &overlays,
                                            blended,
                                            cancelled,
                                        )?;
                                        self.material_bake.record(|stats| {
                                            stats.repeat_tiles_baked += 1;
                                            *stats
                                                .repeat_tiles_by_recipe
                                                .entry(format!(
                                                    "{} {}x{}",
                                                    request.entry, size[0], size[1]
                                                ))
                                                .or_default() += 1;
                                            let seen = stats
                                                .repeat_tile_parameters
                                                .entry(request.entry.to_string())
                                                .or_default();
                                            seen.entry("seed".into())
                                                .or_default()
                                                .insert(values.seed.to_string());
                                            for (name, value) in &values.parameters {
                                                seen.entry(name.clone())
                                                    .or_default()
                                                    .insert(value.to_string());
                                            }
                                        });
                                        Ok(baked)
                                    })?;
                                    let bytes = tile
                                        .images
                                        .values()
                                        .map(|image| image.bytes.len())
                                        .sum::<usize>();
                                    Ok((Artifact::RepeatedMaterial(tile), bytes))
                                }
                                _ => Ok((Artifact::Source, 0)),
                            },
                        )
                        .map_err(|e| fail(e.to_string()))?;
                    entry.insert(Arc::clone(&complete["tile"]))
                }
            };
            let Artifact::RepeatedMaterial(tile) = texture.as_ref() else {
                unreachable!()
            };
            let TileMaterial {
                material,
                images,
                creases,
            } = tile.as_ref();
            let (material, creases) = match factors {
                None => (material.clone(), creases.clone()),
                Some(factors) => {
                    if own.is_none() {
                        let (live, creases) =
                            live_operations(program, &asked).map_err(&fail)?;
                        let mut material = Material {
                            base_color_factor: (factors[..3] != [1.; 3])
                                .then_some([factors[0], factors[1], factors[2]]),
                            roughness: material.roughness * factors[3],
                            metalness: material.metalness * factors[4],
                            live,
                            ..material.clone()
                        };
                        material.id.clear();
                        material.id =
                            format!("studio/material/{}", super::hash(&json(&material)));
                        own = Some((material, creases));
                    }
                    own.clone().expect("the request's own material")
                }
            };
            let mut mesh = mesh;
            if let Some(creases) = &creases {
                let (features, _) = receiver::physical_features(
                    receiver,
                    request
                        .part_edges
                        .get(&receiver.id)
                        .map(Vec::as_slice)
                        .unwrap_or_default(),
                );
                mesh.vertex_attributes.insert(
                    CREASE_ATTRIBUTE.into(),
                    super::crease_signal::crease_attribute(&mesh.positions, &features, creases),
                );
            }
            let curved = layout != Layout::Projected && unfolded_patches(receiver).iter().any(Option::is_some);
            self.material_bake.record(|stats| {
                stats.repeating_receivers += 1;
                stats.repeat_unfolded_receivers += u64::from(curved);
            });
            model
                .materials
                .entry(material.id.clone())
                .or_insert_with(|| material.clone());
            model.images.extend(images.clone());
            let uri = format!(
                "studio/mesh/{}",
                super::hash(&json(&(
                    &mesh.positions,
                    &mesh.normals,
                    &mesh.uvs,
                    &mesh.indices,
                    &mesh.vertex_attributes,
                )))
            );
            model.meshes.insert(uri.clone(), Arc::new(mesh));
            model.instances.push(Instance {
                id: receiver.id.clone(),
                object_id: receiver.object_id.clone(),
                mesh: uri,
                material: Some(material.id.clone()),
                transform: IDENTITY,
                source: SourceLocation {
                    line: 1,
                    column: 1,
                    offset: 0,
                    end: None,
                },
                visible: true,
                collidable: false,
                baked_lighting: None,
                dedicated_lightmap: None,
            });
            let achieved = (size[0] as f64 / period[0]).min(size[1] as f64 / period[1]);
            if let Some(requested) = requested {
                self.material_bake.record_density_shortfall(
                    &request.entry,
                    &receiver.id,
                    requested,
                    achieved,
                    size,
                    resolution,
                );
            }
            layouts.push(serde_json::json!({"id": receiver.id, "width": size[0], "height": size[1], "texelsPerMeter": achieved}));
        }
        let mut metadata = serde_json::to_value(program.metadata()).expect("material metadata");
        metadata["mapping"] = serde_json::to_value(request.mapping).expect("mapping");
        metadata["surfaceRepeat"] = serde_json::json!(period);
        metadata["atlases"] = serde_json::json!(layouts);
        Ok(Some(Output { model, metadata }))
    }
}

fn tile_size(
    request: &Request,
    period: [f64; 2],
    density: Option<f64>,
    fit: bool,
    pixel_limit: usize,
) -> Result<[usize; 2], String> {
    let cap = request
        .profile
        .max_resolution()
        .expect("texture edge limit");
    if request.resolution < 16
        || request
            .profile
            .max_resolution()
            .is_some_and(|max| request.resolution > max)
    {
        return Err(format!("Resolution must be 16–{cap}."));
    }
    if density.is_some_and(|n| !superspec_types::material::receiver::valid_texel_density(n)) {
        return Err("Texel density must be finite and positive.".into());
    }
    let long = period[0].max(period[1]);
    let default = request.resolution as f64 / long;
    let requested = density.unwrap_or(default);
    let strict = !fit && request.profile != Profile::Preview;
    let edge = if strict && density.is_some() {
        superspec_codec::ktx2::MAX_EDGE
    } else {
        request.resolution
    };
    let pixels = request.profile.atlas_pixel_allowance().min(pixel_limit);
    let max = (edge as f64 / long).min((pixels as f64 / (period[0] * period[1])).sqrt());
    let target = requested.min(max);
    let size = period.map(|p| (p * target).ceil().clamp(1., edge as f64) as usize);
    let size = if size[0] * size[1] > pixels {
        period.map(|p| (p * target).floor().clamp(1., edge as f64) as usize)
    } else {
        size
    };
    if strict && (size[0] as f64 / period[0]).min(size[1] as f64 / period[1]) + 1e-6 < requested {
        return Err(format!(
            "A {} × {} m repeat at {requested} texels/m exceeds the repeat raster allocation ({edge} px per edge, {pixels} pixels).",
            period[0], period[1],
        ));
    }
    Ok(size)
}

fn bake_tile(
    program: &Program,
    inputs: &Inputs,
    period: [f64; 2],
    [width, height]: [usize; 2],
    profile: Profile,
    overlays: &[ResolvedSurfaceSeam],
    blended: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<(TileMaterial, usize), String> {
    let overlay = |sample: &_| surface_seams::tile_sample(overlays, sample);
    // A recipe without a period of its own is baked past the tile's far borders, and that
    // margin is blended over the near borders so the tile repeats without a seam.
    let margin = if blended {
        [width, height].map(|side| (side / 4).max(1))
    } else {
        [0, 0]
    };
    let texel = [period[0] / width as f64, period[1] / height as f64];
    let mut bake = program
        .bake_repeat(
            &BakeRequest {
                width: width + margin[0],
                height: height + margin[1],
                domain: Domain {
                    u: [period[0] + margin[0] as f64 * texel[0], 0., 0.],
                    v: [0., period[1] + margin[1] as f64 * texel[1], 0.],
                    ..Domain::default()
                },
                inspection: None,
            },
            inputs,
            cancelled,
            (!overlays.is_empty()).then_some(&overlay as &_),
        )
        .map_err(|e| e.message)?;
    if blended {
        for map in [
            &mut bake.base_color,
            &mut bake.normal,
            &mut bake.properties,
            &mut bake.emissive,
        ] {
            if !map.is_empty() {
                *map = blend_borders(map, [width, height], margin);
            }
        }
    }
    let encode = if profile == Profile::Preview {
        image::encode_cancellable
    } else {
        image::encode_small_cancellable
    };
    let map = |rgba| -> Result<BakedImage, String> {
        let encoded = encode(
            &image::Image {
                width,
                height,
                rgba,
                mime: "image/png",
            },
            cancelled,
        )?;
        Ok(BakedImage::from_png(encoded.into(), width * height))
    };
    let blend = bake
        .base_color
        .iter()
        .skip(3)
        .step_by(4)
        .any(|alpha| *alpha < 255);
    let emissive = if bake
        .emissive
        .chunks_exact(4)
        .any(|pixel| pixel[..3] != [0; 3])
    {
        Some((bake.emissive_strength, map(bake.emissive)?))
    } else {
        None
    };
    // A color-only repeat can carry constant roughness and metalness as the same
    // linear values the packed channels would deliver. There is no authored relief.
    let flat_pbr = if overlays.is_empty()
        && !blend
        && program.metadata().outputs.iter().all(|output| {
            matches!(output.as_str(), "base_color" | "roughness" | "metalness")
        })
        && bake
            .normal
            .chunks_exact(4)
            .all(|texel| texel == [128, 128, 255, 255])
    {
        let first = &bake.properties[..4];
        bake.properties
            .chunks_exact(4)
            .all(|texel| texel == first)
            .then(|| [first[1], first[2]].map(|channel| f64::from(channel) / 255.))
    } else {
        None
    };
    let (operations, creases) = live_operations(program, inputs)?;
    let mut groups = BTreeMap::from([
        (
            Group::Color,
            Arc::new(BakedReceiver::Color {
                image: map(bake.base_color)?,
                blend,
            }),
        ),
        (Group::Emissive, Arc::new(BakedReceiver::Emissive(emissive))),
        (
            Group::Live,
            Arc::new(BakedReceiver::Live {
                images: Vec::new(),
                operations,
            }),
        ),
    ]);
    if flat_pbr.is_none() {
        groups.insert(
            Group::Normal,
            Arc::new(BakedReceiver::Normal(map(bake.normal)?)),
        );
        groups.insert(
            Group::Properties,
            Arc::new(BakedReceiver::Properties(map(bake.properties)?)),
        );
    }
    let (material, images) =
        super::assemble(&groups, false, program.metadata(), None, None, flat_pbr)?;
    let bytes = images.values().map(|image| image.bytes.len()).sum();
    Ok((
        TileMaterial {
            material,
            images,
            creases,
        },
        bytes,
    ))
}

/// A tile's live operations for `inputs`, and how its edge band follows the mesh's creases.
fn live_operations(
    program: &Program,
    inputs: &Inputs,
) -> Result<
    (
        Vec<superspec_types::material::LiveOperation>,
        Option<super::crease_signal::CreaseResponse>,
    ),
    String,
> {
    let fields: Vec<_> = program
        .metadata()
        .live
        .iter()
        .flat_map(|operation| operation.inputs.values().map(String::as_str))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if fields.is_empty() && program.metadata().live.is_empty() {
        return Ok((Vec::new(), None));
    }
    let selection = program.select_fields(&fields)?;
    // Inputs that follow a receiver's creases become curves over the mesh's crease signal;
    // the rest are the values far from any crease.
    let (arguments, creases) =
        super::crease_signal::live_curves(program, inputs, &fields, &selection)?;
    let far = arguments
        .iter()
        .map(|argument| match argument {
            LiveArgument::Constant { value } => vec![*value],
            LiveArgument::Curve { values, .. } => vec![values.last().copied().unwrap_or(0.)],
            LiveArgument::Texture { .. } | LiveArgument::Vector { .. } => {
                unreachable!("scalar curves and constants only")
            }
        })
        .collect::<Vec<_>>();
    let mut operations = super::encode::live_operations(program, &fields, &far, 1, &mut |_| {
        Err(Diagnostic::message(
            &program.metadata().entry,
            "A uniform live argument cannot use a texture.",
        ))
    })
    .map_err(|error| error.message)?;
    for (operation, declared) in operations.iter_mut().zip(&program.metadata().live) {
        for (name, field) in &declared.inputs {
            let at = fields.iter().position(|f| *f == field.as_str());
            if let Some(curve @ LiveArgument::Curve { .. }) = at.map(|at| &arguments[at]) {
                // A vector argument's lane is one of its components.
                let lane = name.rsplit_once('.').and_then(|(vector, component)| {
                    Some((
                        vector,
                        ["x", "y", "z"].iter().position(|c| *c == component)?,
                    ))
                });
                match lane {
                    Some((vector, index)) => {
                        if let Some(LiveArgument::Vector { components }) =
                            operation.arguments.get_mut(vector)
                        {
                            components[index] = curve.clone();
                        }
                    }
                    None => {
                        operation.arguments.insert(name.clone(), curve.clone());
                    }
                }
            }
        }
    }
    Ok((operations, creases))
}

/// The `size` tile of an RGBA raster baked `margin` texels past it. Rows run from the top, so
/// the raster's first `margin[1]` rows lie past the tile's far `v` border and its last
/// `margin[0]` columns past its far `u` border. Each margin fades into the tile's opposite
/// border, where the repeat would otherwise show a seam.
fn blend_borders(raster: &[u8], [width, height]: [usize; 2], margin: [usize; 2]) -> Vec<u8> {
    let stride = (width + margin[0]) * 4;
    let weight = |at: usize, margin: usize| {
        let t = (at as f64 + 0.5) / margin as f64;
        t * t * (3. - 2. * t)
    };
    let mix = |own: u8, beyond: u8, own_weight: f64| {
        (f64::from(own) * own_weight + f64::from(beyond) * (1. - own_weight)).round() as u8
    };
    // Along u: the first columns take the columns past the far border.
    let mut rows = Vec::with_capacity((height + margin[1]) * width * 4);
    for row in raster.chunks_exact(stride) {
        for x in 0..width {
            for channel in 0..4 {
                let own = row[x * 4 + channel];
                rows.push(if x < margin[0] {
                    mix(own, row[(x + width) * 4 + channel], weight(x, margin[0]))
                } else {
                    own
                });
            }
        }
    }
    // Along v: the tile's last rows (lowest v) take the rows past its far border, which are the
    // raster's first.
    let stride = width * 4;
    let mut tile = Vec::with_capacity(height * stride);
    for y in 0..height {
        let own = &rows[(y + margin[1]) * stride..][..stride];
        let from_bottom = height - 1 - y;
        if from_bottom < margin[1] {
            // v of this row is from_bottom texels above the near border; one period up is the
            // margin row the same distance above the far border.
            let beyond = &rows[(margin[1] - 1 - from_bottom) * stride..][..stride];
            let own_weight = weight(from_bottom, margin[1]);
            tile.extend(own.iter().zip(beyond).map(|(a, b)| mix(*a, *b, own_weight)));
        } else {
            tile.extend_from_slice(own);
        }
    }
    tile
}

// Lower the same surface coordinates the atlas evaluator reads, keeping a vertex at each face
// corner so a change of projection cannot weld conflicting UVs. Only metre-preserving projections
// take this path: curved, distorted or ambiguous charts retain the ordinary receiver bake.
/// The receiver with tile coordinates in meters. A shared tile has no pattern to keep aligned
/// across faces, so with `shared` a face the request's projection would stretch is laid out in
/// its own plane instead.
fn mapped_mesh(
    receiver: &Receiver,
    request: &Request,
    period: [f64; 2],
    layout: Layout,
) -> Result<LocalMesh, &'static str> {
    let count = receiver.positions.len() / 3;
    if receiver.positions.len() != count * 3
        || receiver.normals.len() != count * 3
        || receiver.uvs.len() != count * 2
        || receiver.indices.is_empty()
        || !receiver.indices.len().is_multiple_of(3)
        || receiver.indices.len() > receiver::MAX_RECEIVER_INDICES
        || receiver.indices.iter().any(|i| *i as usize >= count)
        || receiver
            .positions
            .iter()
            .chain(&receiver.normals)
            .chain(&receiver.uvs)
            .any(|x| !x.is_finite() || x.abs() > 1e9)
    {
        return Err(if receiver.indices.len() > receiver::MAX_RECEIVER_INDICES {
            "mesh: too many indices"
        } else {
            "mesh: invalid data"
        });
    }
    superspec_model::attributes::validate(&receiver.vertex_attributes, count)
        .map_err(|_| "mesh: vertex attributes")?;
    let transform = receiver.object_to_world;
    if let Some(matrix) = &transform {
        determinant(matrix).map_err(|_| "mesh: transform")?;
    }
    let point = |i: usize| -> V3 { receiver.positions[i * 3..i * 3 + 3].try_into().unwrap() };
    let normal = |i: usize| -> V3 { receiver.normals[i * 3..i * 3 + 3].try_into().unwrap() };
    let origin = (0..count).map(point).fold([f64::INFINITY; 3], |low, p| {
        std::array::from_fn(|i| low[i].min(p[i]))
    });
    let anchor = request
        .anchors
        .get(&receiver.id)
        .copied()
        .unwrap_or(super::super::Anchor {
            origin: [0.; 3],
            u: [1., 0., 0.],
            v: [0., 1., 0.],
        });
    let anchor_frame = if request.mapping == Mapping::Anchored {
        if anchor
            .origin
            .iter()
            .any(|v| !v.is_finite() || v.abs() > 1e9)
        {
            return Err("mesh: anchor");
        }
        let u = unit(anchor.u).map_err(|_| "mesh: anchor")?;
        let v = unit(sub(
            anchor.v,
            superspec_geometry::math::scale(u, dot(anchor.v, u)),
        ))
        .map_err(|_| "mesh: anchor")?;
        Some([u, v, cross(u, v)])
    } else {
        None
    };
    let mut positions = Vec::with_capacity(receiver.indices.len());
    let mut normals = Vec::with_capacity(receiver.indices.len());
    let mut uvs = Vec::with_capacity(receiver.indices.len());
    let unfolded = if layout == Layout::Projected {
        Vec::new()
    } else {
        unfolded_patches(receiver)
    };
    // The point in the frame the request's mapping measures in.
    let framed = |p: V3| {
        if let Some(axes) = anchor_frame {
            axes.map(|axis| dot(sub(p, anchor.origin), axis))
        } else if request.mapping == Mapping::Object {
            transform
                .as_ref()
                .map_or_else(|| sub(p, origin), |m| receiver::inverse_point(m, p))
        } else {
            p
        }
    };
    for (index, triangle) in receiver.indices.chunks_exact(3).enumerate() {
        let ids = [triangle[0], triangle[1], triangle[2]].map(|i| i as usize);
        let p = ids.map(point);
        let face = cross(sub(p[1], p[0]), sub(p[2], p[0]));
        let own_plane = || {
            let (_, axes) = metric_plane_axes(face)?;
            Some(p.map(|p| axes.map(|axis| dot(p, axis))))
        };
        let undistorted = |projected: &[[f64; 2]; 3]| {
            [(0, 1), (1, 2), (2, 0)].into_iter().all(|(a, b)| {
                let edge = sub(p[a], p[b]);
                let distance = dot(edge, edge);
                let projected_distance = (projected[a][0] - projected[b][0]).powi(2)
                    + (projected[a][1] - projected[b][1]).powi(2);
                distance > 1e-18
                    && projected_distance.is_finite()
                    && (distance - projected_distance).abs() <= distance * 1e-5
            })
        };
        // A recipe with its own pattern keeps it in the mapping's frame, as its projection does.
        let framed_plane = || {
            let q = p.map(framed);
            let (_, axes) = metric_plane_axes(cross(sub(q[1], q[0]), sub(q[2], q[0])))?;
            Some(q.map(|q| axes.map(|axis| dot(q, axis))))
        };
        let projected = match request.mapping {
            Mapping::Metric => own_plane(),
            Mapping::Uv => Some(ids.map(|i| {
                [
                    receiver.uvs[i * 2] * request.domain[0],
                    receiver.uvs[i * 2 + 1] * request.domain[1],
                ]
            })),
            mapping => 'boxed: {
                let axes = ids.map(|i| {
                    let normal = normal(i);
                    let n = if let Some(axes) = anchor_frame {
                        axes.map(|axis| dot(normal, axis))
                    } else if let (Mapping::Object, Some(m)) = (mapping, transform) {
                        [
                            dot([m[0], m[1], m[2]], normal),
                            dot([m[4], m[5], m[6]], normal),
                            dot([m[8], m[9], m[10]], normal),
                        ]
                    } else {
                        normal
                    };
                    dominant_axes(n)
                });
                // Opposite corner normals can cancel, changing the dominant projection in the interior.
                let axis = axes[0];
                if axes.iter().any(|other| *other != axis) {
                    break 'boxed None;
                }
                Some(p.map(|p| {
                    let p = framed(p);
                    axis.0.map(|i| p[i])
                }))
            }
        };
        let laid_flat = unfolded.get(index).copied().flatten();
        // Authored coordinates that keep the surface's size already run along it.
        let projected = match (request.mapping, laid_flat) {
            (Mapping::Uv, _) => projected.filter(undistorted).or(laid_flat),
            (_, Some(laid_flat)) => Some(laid_flat),
            _ => projected.filter(undistorted),
        };
        let projected = match (projected, layout) {
            (Some(projected), _) => projected,
            (None, Layout::Projected) => return Err("mesh: stretched face"),
            (None, Layout::Patterned) => framed_plane()
                .filter(undistorted)
                .or_else(|| own_plane().filter(undistorted))
                .ok_or("mesh: degenerate face")?,
            (None, Layout::Blended) => own_plane()
                .filter(undistorted)
                .ok_or("mesh: degenerate face")?,
        };
        normals.extend(
            ids.map(normal)
                .map(unit)
                .into_iter()
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "mesh: normal")?,
        );
        positions.extend(p);
        // Integer repeats do not affect phase. Rebase all three corners together before f32 UV
        // delivery so a large translated world does not lose the fractional part of the tile.
        let start: [f64; 2] =
            std::array::from_fn(|axis| (projected[0][axis] / period[axis]).floor() * period[axis]);
        uvs.extend(
            projected.map(|value| {
                std::array::from_fn(|axis| (value[axis] - start[axis]) / period[axis])
            }),
        );
    }
    let vertices = positions.len();
    Ok(LocalMesh {
        positions,
        normals,
        uvs,
        colors: vec![[1.; 3]; vertices],
        indices: (0..vertices as u32).collect(),
        tangents: vec![],
        vertex_attributes: receiver
            .vertex_attributes
            .iter()
            .map(|(name, attribute)| {
                (
                    name.clone(),
                    attribute.select(receiver.indices.iter().map(|i| *i as usize)),
                )
            })
            .collect(),
    })
}

/// Tile coordinates in meters for the triangles of curved, smoothly shaded patches, and `None`
/// for every other triangle. A patch is the triangles joined by edges whose corner normals
/// agree, which is how a mesh says the surface continues there. Its first triangle lies in its
/// own plane and each next one is turned about the edge it shares with a placed neighbor, so
/// every triangle keeps its true size and the tile runs on across those edges. A pipe or an
/// arch gets one line where the tile jumps instead of one at every facet; a surface that
/// cannot lie flat, such as a dome, gets a few.
fn unfolded_patches(receiver: &Receiver) -> Vec<Option<[[f64; 2]; 3]>> {
    const WELD: f64 = 1e-6;
    // Corner normals this close are the same shading normal.
    const SAME_NORMAL: f64 = 0.9999;
    // Faces bent by less than a degree are one plane, as receiver features treat them.
    let flat = 1f64.to_radians().cos();
    let corner = |i: u32| -> (V3, V3) {
        let i = i as usize * 3;
        (
            receiver.positions[i..i + 3].try_into().unwrap(),
            receiver.normals[i..i + 3].try_into().unwrap(),
        )
    };
    let key = |p: V3| p.map(|x| (x / WELD).round() as i64);
    let triangles: Vec<[(V3, V3); 3]> = receiver
        .indices
        .chunks_exact(3)
        .map(|t| [corner(t[0]), corner(t[1]), corner(t[2])])
        .collect();
    let faces: Vec<Option<V3>> = triangles
        .iter()
        .map(|t| unit(cross(sub(t[1].0, t[0].0), sub(t[2].0, t[0].0))).ok())
        .collect();
    let mut edges: BTreeMap<[[i64; 3]; 2], Vec<(usize, usize)>> = BTreeMap::new();
    for (index, triangle) in triangles.iter().enumerate() {
        for side in 0..3 {
            let mut ends = [key(triangle[side].0), key(triangle[(side + 1) % 3].0)];
            if ends[0] == ends[1] {
                continue;
            }
            ends.sort();
            edges.entry(ends).or_default().push((index, side));
        }
    }
    // Neighbors across smooth edges, with the side of each triangle that holds the edge.
    let mut joined: Vec<Vec<(usize, usize, usize)>> = vec![Vec::new(); triangles.len()];
    let mut bends = vec![false; triangles.len()];
    for sides in edges.values() {
        let [(a, a_side), (b, b_side)] = sides[..] else {
            continue;
        };
        let (Some(a_face), Some(b_face)) = (faces[a], faces[b]) else {
            continue;
        };
        let facing = dot(a_face, b_face);
        let shaded_as_one = [a_side, (a_side + 1) % 3].into_iter().all(|corner| {
            let (position, normal) = triangles[a][corner];
            [b_side, (b_side + 1) % 3].into_iter().any(|other| {
                let (other_position, other_normal) = triangles[b][other];
                key(position) == key(other_position)
                    && unit(normal)
                        .ok()
                        .zip(unit(other_normal).ok())
                        .is_some_and(|(n, m)| dot(n, m) >= SAME_NORMAL)
            })
        });
        if facing <= 0. || !shaded_as_one {
            continue;
        }
        joined[a].push((b, a_side, b_side));
        joined[b].push((a, b_side, a_side));
        if facing < flat {
            bends[a] = true;
            bends[b] = true;
        }
    }
    let mut placed: Vec<Option<[[f64; 2]; 3]>> = vec![None; triangles.len()];
    let mut seen = vec![false; triangles.len()];
    for seed in 0..triangles.len() {
        if seen[seed] {
            continue;
        }
        let mut patch = vec![seed];
        seen[seed] = true;
        let mut next = 0;
        while let Some(&at) = patch.get(next) {
            next += 1;
            for &(other, ..) in &joined[at] {
                if !std::mem::replace(&mut seen[other], true) {
                    patch.push(other);
                }
            }
        }
        if !patch.iter().any(|triangle| bends[*triangle]) {
            continue;
        }
        let Some((_, axes)) = faces[seed].and_then(metric_plane_axes) else {
            continue;
        };
        placed[seed] = Some(triangles[seed].map(|(p, _)| axes.map(|axis| dot(p, axis))));
        // The patch was gathered breadth first from the seed, so walking it again in the same
        // order places every triangle from one already placed.
        for &at in &patch {
            let Some(from) = placed[at] else { continue };
            for &(other, side, other_side) in &joined[at] {
                if placed[other].is_some() {
                    continue;
                }
                let target = triangles[other];
                let ends = [other_side, (other_side + 1) % 3];
                let apex = (other_side + 2) % 3;
                // The shared edge's coordinates, matched by position: neighbors wind it in
                // opposite directions.
                let held = ends.map(|corner| {
                    [side, (side + 1) % 3]
                        .into_iter()
                        .find(|own| key(triangles[at][*own].0) == key(target[corner].0))
                        .map(|own| from[own])
                });
                let [Some(a), Some(b)] = held else { continue };
                let edge = sub(target[ends[1]].0, target[ends[0]].0);
                let length = dot(edge, edge).sqrt();
                let span = ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt();
                if !(length > 1e-9 && span > 1e-9) {
                    continue;
                }
                let reach = sub(target[apex].0, target[ends[0]].0);
                let along = dot(reach, edge) / length;
                let height = (dot(reach, reach) - along * along).max(0.).sqrt();
                let direction = [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
                let opposite = from[(side + 2) % 3];
                let parent_side = direction[0] * (opposite[1] - a[1])
                    - direction[1] * (opposite[0] - a[0]);
                let turn = if parent_side >= 0. { -height } else { height };
                let mut coordinates = [[0.; 2]; 3];
                coordinates[ends[0]] = a;
                coordinates[ends[1]] = b;
                coordinates[apex] = [
                    a[0] + direction[0] * along - direction[1] * turn,
                    a[1] + direction[1] * along + direction[0] * turn,
                ];
                placed[other] = Some(coordinates);
            }
        }
    }
    placed
}

fn dominant_axes(normal: V3) -> ([usize; 2], bool) {
    if normal[2].abs() >= normal[0].abs().max(normal[1].abs()) {
        ([0, 1], normal[2].is_sign_negative())
    } else if normal[1].abs() >= normal[0].abs() {
        ([0, 2], normal[1].is_sign_negative())
    } else {
        ([1, 2], normal[0].is_sign_negative())
    }
}

#[cfg(test)]
mod border_tests {
    use super::blend_borders;

    // A raster whose texel value is its position along one axis, one channel, baked a margin past the tile.
    fn ramp(size: [usize; 2], margin: [usize; 2], value: impl Fn(f64, f64) -> f64) -> Vec<u8> {
        let (width, height) = (size[0] + margin[0], size[1] + margin[1]);
        let mut raster = Vec::new();
        for y in 0..height {
            for x in 0..width {
                // Rows run from the top: the last row has the lowest v.
                let level = value(x as f64, (height - 1 - y) as f64).round() as u8;
                raster.extend([level, level, level, 255]);
            }
        }
        raster
    }

    #[test]
    fn a_blended_tile_meets_itself_across_both_borders_and_keeps_its_interior() {
        let (size, margin) = ([16, 12], [4, 3]);
        let step = |values: &[u8], [width, height]: [usize; 2]| {
            let at = |x: usize, y: usize| i32::from(values[(y * width + x) * 4]);
            let across_u = (0..height).map(|y| (at(0, y) - at(width - 1, y)).abs()).max().unwrap();
            let across_v = (0..width).map(|x| (at(x, 0) - at(x, height - 1)).abs()).max().unwrap();
            (across_u, across_v)
        };
        // Unblended, a ramp jumps by its whole range where the tile repeats.
        let raster = ramp(size, margin, |u, v| u * 8. + v * 8.);
        let tile = blend_borders(&raster, size, margin);
        assert_eq!(tile.len(), size[0] * size[1] * 4);
        let (u, v) = step(&tile, size);
        assert!(u <= 16 && v <= 16, "the repeat steps by {u} and {v}, a ramp by over 80");
        // Away from the near borders the tile is the raster's own texels.
        let own = |x: usize, y: usize| raster[((y + margin[1]) * (size[0] + margin[0]) + x) * 4];
        for y in 0..size[1] - margin[1] {
            for x in margin[0]..size[0] {
                assert_eq!(tile[(y * size[0] + x) * 4], own(x, y), "{x},{y}");
            }
        }
        assert!(tile.chunks_exact(4).all(|texel| texel[3] == 255));
    }
}

#[cfg(test)]
mod unfolding_tests {
    use super::{Receiver, unfolded_patches};

    /// A tube of `facets` flat strips around the z axis over `sweep` radians, one meter in
    /// radius and two long, with the radial normals of smooth shading or each strip's own.
    fn tube(facets: usize, sweep: f64, smooth: bool) -> Receiver {
        let (mut positions, mut normals, mut indices) = (Vec::new(), Vec::new(), Vec::new());
        for facet in 0..facets {
            let angles = [facet, facet + 1].map(|step| sweep * step as f64 / facets as f64);
            let middle = (angles[0] + angles[1]) / 2.;
            let base = (positions.len() / 3) as u32;
            for (angle, z) in [(angles[0], 0.), (angles[1], 0.), (angles[1], 2.), (angles[0], 2.)] {
                positions.extend([angle.cos(), angle.sin(), z]);
                let shading = if smooth { angle } else { middle };
                normals.extend([shading.cos(), shading.sin(), 0.]);
            }
            indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
        }
        Receiver {
            vertex_attributes: Default::default(),
            id: "tube".into(),
            object_id: "tube".into(),
            uvs: vec![0.; positions.len() / 3 * 2],
            positions,
            normals,
            indices,
            object_to_world: None,
            contacts: Vec::new(),
        }
    }

    /// The triangle edges whose two sides give a shared corner different coordinates.
    fn jumps(receiver: &Receiver, placed: &[Option<[[f64; 2]; 3]>]) -> usize {
        let corner = |triangle: usize, corner: usize| {
            let at = receiver.indices[triangle * 3 + corner] as usize * 3;
            let position: [i64; 3] =
                std::array::from_fn(|axis| (receiver.positions[at + axis] * 1e6).round() as i64);
            (position, placed[triangle].expect("placed")[corner])
        };
        let mut sides = std::collections::BTreeMap::<_, Vec<_>>::new();
        for triangle in 0..placed.len() {
            for side in 0..3 {
                let mut ends = [corner(triangle, side), corner(triangle, (side + 1) % 3)];
                ends.sort_by_key(|end| end.0);
                sides.entry(ends.map(|end| end.0)).or_default().push(ends.map(|end| end.1));
            }
        }
        sides
            .values()
            .filter(|sides| {
                sides.len() == 2
                    && sides[0].iter().zip(&sides[1]).any(|(a, b)| {
                        (a[0] - b[0]).abs() > 1e-9 || (a[1] - b[1]).abs() > 1e-9
                    })
            })
            .count()
    }

    fn true_size(receiver: &Receiver, placed: &[Option<[[f64; 2]; 3]>]) -> bool {
        placed.iter().enumerate().all(|(triangle, coordinates)| {
            let coordinates = coordinates.expect("placed");
            [(0, 1), (1, 2), (2, 0)].into_iter().all(|(a, b)| {
                let at = |corner: usize| receiver.indices[triangle * 3 + corner] as usize * 3;
                let length = (0..3)
                    .map(|axis| (receiver.positions[at(a) + axis] - receiver.positions[at(b) + axis]).powi(2))
                    .sum::<f64>()
                    .sqrt();
                let laid = ((coordinates[a][0] - coordinates[b][0]).powi(2)
                    + (coordinates[a][1] - coordinates[b][1]).powi(2))
                .sqrt();
                (length - laid).abs() < 1e-9
            })
        })
    }

    #[test]
    fn a_smooth_arch_lies_flat_at_true_size_with_no_jump_between_facets() {
        let arch = tube(8, std::f64::consts::PI, true);
        let placed = unfolded_patches(&arch);
        assert!(true_size(&arch, &placed));
        assert_eq!(jumps(&arch, &placed), 0);
        // Laid flat, the arch is as wide as its facets together, not as its chord.
        let across = |pick: fn(f64, f64) -> f64, start: f64| {
            placed.iter().flatten().flatten().fold([start; 2], |extent, uv| {
                [pick(extent[0], uv[0]), pick(extent[1], uv[1])]
            })
        };
        let (low, high) = (across(f64::min, f64::INFINITY), across(f64::max, f64::NEG_INFINITY));
        let mut size = [high[0] - low[0], high[1] - low[1]];
        size.sort_by(f64::total_cmp);
        let facet = 2. * (std::f64::consts::PI / 16.).sin();
        assert!((size[0] - 2.).abs() < 1e-9 && (size[1] - 8. * facet).abs() < 1e-9, "{size:?}");
    }

    #[test]
    fn a_closed_pipe_jumps_along_one_line() {
        let pipe = tube(16, std::f64::consts::TAU, true);
        let placed = unfolded_patches(&pipe);
        assert!(true_size(&pipe, &placed));
        assert_eq!(jumps(&pipe, &placed), 1);
    }

    #[test]
    fn flat_shaded_facets_and_flat_faces_keep_their_own_planes() {
        assert!(unfolded_patches(&tube(8, std::f64::consts::PI, false)).iter().all(Option::is_none));
        assert!(unfolded_patches(&tube(1, 0.5, true)).iter().all(Option::is_none));
    }
}
