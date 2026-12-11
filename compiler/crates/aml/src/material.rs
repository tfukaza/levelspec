//! Lower an AML material declaration to the renderer material contract.
use crate::{architecture::Node, diagnostic::Diagnostic};
pub use superspec_types::material::*;

fn image(node: &Node, name: &str) -> Option<String> {
    node.text(name)
        .map(|value| image_identity(value).unwrap_or_else(|| value.to_owned()))
}

    pub fn read(node: &Node) -> Result<Material, Diagnostic> {
        let material = Material {
            id: node.id.clone(),
            color: node.string("color", "#b9c7d1"),
            repeat: node.number("repeat", 1.),
            roughness: node.number("roughness", 0.8),
            metalness: node.number("metalness", 0.),
            emissive: node.text("emissive").map(str::to_owned),
            emissive_strength: node.optional_number("emissive-strength"),
            texture: image(node, "texture"),
            normal_texture: image(node, "normal-texture"),
            normal_scale: node.optional_number("normal-scale"),
            metallic_roughness_texture: image(node, "metallic-roughness-texture"),
            height_texture: image(node, "height-texture"),
            height_scale: node.optional_number("height-scale"),
            height_offset: node.optional_number("height-offset"),
            opacity: node.optional_number("opacity"),
            alpha_cutoff: node.optional_number("alpha-cutoff"),
            ..Material::default()
        };
        material
            .validate()
            .map_err(|message| node.fail("AML_MATERIAL", message))?;
        Ok(material)
    }
