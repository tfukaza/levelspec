//! Real compiler/producer fixture shared by native integration and browser Wasm acceptance.
use std::collections::BTreeMap;
use superspec_codec::image::{Image, encode};
use superspec_engine::{Scene, compile_with_assets};
use superspec_model::visual::{Surface, Vertex, VisualInput};

#[derive(Default)]
pub struct Drawing {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub surfaces: Vec<Surface>,
    pub triangle_surfaces: Vec<usize>,
}

impl Drawing {
    pub fn quad(
        &mut self,
        part: &str,
        slot: &str,
        positions: [[f64; 3]; 4],
        color: [f64; 3],
        uv: [[f64; 2]; 4],
    ) {
        let surface = self
            .surfaces
            .iter()
            .position(|s| s.part == part && s.slot == slot)
            .unwrap_or_else(|| {
                let index = self.surfaces.len();
                self.surfaces.push(Surface {
                    part: part.into(),
                    slot: slot.into(),
                });
                index
            });
        let first = self.vertices.len() as u32;
        self.vertices
            .extend(positions.into_iter().zip(uv).map(|(position, uv)| Vertex {
                position,
                uv,
                normal: [0., 0., 1.],
                color,
            }));
        self.indices
            .extend([0, 1, 2, 0, 2, 3].map(|index| first + index));
        self.triangle_surfaces.extend([surface; 2]);
    }
}

impl VisualInput for Drawing {
    fn vertices(&self) -> &[Vertex] {
        &self.vertices
    }
    fn indices(&self) -> &[u32] {
        &self.indices
    }
    fn surfaces(&self) -> &[Surface] {
        &self.surfaces
    }
    fn triangle_surfaces(&self) -> &[usize] {
        &self.triangle_surfaces
    }
    fn surveying(&self) -> bool {
        false
    }
}

pub fn architecture() -> Scene {
    let image = encode(&Image {
        width: 2,
        height: 2,
        rgba: vec![
            231, 48, 72, 255, 92, 183, 56, 255, 17, 35, 201, 255, 255, 255, 255, 255,
        ],
        mime: "image/png",
    })
    .unwrap();
    compile_with_assets(r##"<architecture version="1" id="procedural-preview">
    <material id="finish" color="#ffffff" texture="detail.png"/>
    <definition id="kit"><box id="host" width="1" depth="1" height="1" material="finish"/></definition>
    <instance id="placement" ref="kit"/>
    </architecture>"##,71,&|path|if path=="detail.png"{Ok(image.clone())}else{Err("unknown fixture asset".into())}).unwrap()
}
pub fn drawing() -> Drawing {
    let mut drawing = Drawing::default();
    let uv = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    drawing.quad(
        "assembly",
        "paint",
        [[1.3, 0., 0.], [2.3, 0., 0.], [2.3, 1., 0.], [1.3, 1., 0.]],
        [0.25, 0.5, 1.5],
        uv,
    );
    drawing.quad(
        "rail",
        "metal",
        [[2.7, 0., 0.], [3., 0., 0.], [3., 1., 0.], [2.7, 1., 0.]],
        [0.75, 0., 0.25],
        uv,
    );
    drawing.quad(
        "assembly",
        "paint",
        [
            [1.5, 0.2, 1.],
            [2.1, 0.2, 1.],
            [2.1, 0.8, 1.],
            [1.5, 0.8, 1.],
        ],
        [0.25, 0.5, 1.5],
        uv,
    );
    drawing
}
pub fn bindings() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("paint".into(), "finish".into()),
        ("metal".into(), "finish".into()),
    ])
}
pub fn scene() -> Scene {
    let mut scene = architecture();
    scene
        .append_visual("placement/host", &drawing(), &bindings())
        .unwrap();
    scene
}
