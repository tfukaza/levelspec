//! A stencil sheet mounted against the wall, with its full artwork in UV0.
use super::Arguments;
use crate::itemspec::definition::{ItemMesh, NativeOutput, Values};

pub(super) fn stencil(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut arguments = Arguments::new(name, values);
    let half_width = 0.5 * arguments.bounded("width", 1.5, 0.2..=4.)?;
    let half_height = 0.5 * arguments.bounded("height", 0.5625, 0.08..=2.)?;
    arguments.finish()?;
    if cancelled() {
        return Err("Passage stencil cancelled.".into());
    }
    Ok(NativeOutput {
        meshes: vec![ItemMesh {
            vertex_attributes: Default::default(),
            id: "stencil".into(),
            material_slot: "pigment".into(),
            positions: vec![
                [-half_width, 0., -half_height],
                [half_width, 0., -half_height],
                [half_width, 0., half_height],
                [-half_width, 0., half_height],
            ],
            normals: vec![[0., -1., 0.]; 4],
            uvs: vec![[0., 0.], [1., 0.], [1., 1.], [0., 1.]],
            additional_uvs: Default::default(),
            colors: vec![[1.; 4]; 4],
            tangents: vec![],
            indices: vec![0, 1, 2, 0, 2, 3],
            roles: vec![],
        }],
        attachments: vec![],
    })
}
