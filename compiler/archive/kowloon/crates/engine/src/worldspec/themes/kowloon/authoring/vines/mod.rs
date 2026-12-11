//! Survey physical supports and author climbing foliage for the Kowloon theme.
mod geometry;
mod pier;
mod planter;

use serde::{Deserialize, Serialize};
use superspec_geometry::V3;

pub use geometry::Vine;

const UP: V3 = [0., 0., 1.];
const MAX_SITES: usize = 64;

#[derive(Clone, Copy, Deserialize, Serialize)]
struct PathPoint {
    p: V3,
    n: V3,
}

#[derive(Deserialize, Serialize)]
struct GrowthPath {
    r: f64,
    #[serde(default = "unit_scale", skip_serializing_if = "is_unit_scale")]
    scale: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    points: Vec<PathPoint>,
}

fn unit_scale() -> f64 {
    1.
}

fn is_unit_scale(scale: &f64) -> bool {
    *scale == 1.
}

impl GrowthPath {
    fn new(r: f64, scale: f64, points: Vec<PathPoint>) -> Self {
        Self {
            r,
            scale,
            role: None,
            points,
        }
    }

    fn shoot(r: f64, scale: f64, role: &str, points: Vec<PathPoint>) -> Self {
        let mut path = Self::new(r, scale, points);
        path.role = Some(role.into());
        path
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Bounds {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    lo: V3,
    hi: V3,
}

impl Bounds {
    fn span(&self, axis: usize) -> f64 {
        self.hi[axis] - self.lo[axis]
    }

    fn midpoint(&self, axis: usize) -> f64 {
        (self.lo[axis] + self.hi[axis]) * 0.5
    }
}

#[derive(Deserialize, Serialize)]
struct Site {
    id: String,
    seed: u32,
    paths: Vec<GrowthPath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outward: Option<V3>,
    #[serde(skip_serializing_if = "Option::is_none")]
    axis: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    coping: Option<Bounds>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<Bounds>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Layout {
    boxes: Vec<Bounds>,
    beds: Vec<Bounds>,
    beams: Vec<Bounds>,
}

impl Layout {
    fn sites(&self, cancelled: &dyn Fn() -> bool) -> Result<Vec<Site>, String> {
        if self.boxes.len() > 16_384 || self.beds.len() > 256 || self.beams.len() > 256 {
            return Err("The vine survey exceeds its support allowance.".into());
        }
        let mut sites = Vec::new();
        let mut push = |site| {
            if sites.len() >= MAX_SITES {
                return Err("Too many climbing plant sites.".to_owned());
            }
            sites.push(site);
            Ok(())
        };
        for beam in &self.beams {
            if cancelled() {
                return Err("Vine survey cancelled.".into());
            }
            if let Some(site) = pier::around_bearing(&self.boxes, beam) {
                push(site)?;
            }
        }
        for body in &self.boxes {
            let Some(id) = body.id.as_deref().filter(|id| id.contains("planter")) else {
                continue;
            };
            let Some(stem) = id.strip_suffix("-body-solid") else {
                continue;
            };
            if cancelled() {
                return Err("Vine survey cancelled.".into());
            }
            let coping = format!("{stem}-coping-solid");
            let Some(cap) = self.boxes.iter().find(|b| b.id.as_deref() == Some(&coping)) else {
                continue;
            };
            let axis = usize::from(body.span(0) >= body.span(1));
            if let Some(site) = self
                .beds
                .iter()
                .find_map(|bed| planter::over_coping(body, cap, bed, axis))
            {
                push(site)?;
            }
        }
        Ok(sites)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Source {
    Paths(Vec<Site>),
    Survey(Layout),
}

pub(crate) fn meshes(source: &str, cancelled: &dyn Fn() -> bool) -> Result<Vec<Vine>, String> {
    let source = serde_json::from_str(source).map_err(|error| error.to_string())?;
    let sites = match source {
        Source::Survey(layout) => layout.sites(cancelled)?,
        Source::Paths(sites) => sites,
    };
    geometry::geometry(sites, cancelled)
}

pub(crate) fn survey(source: &str) -> Result<String, String> {
    let layout: Layout = serde_json::from_str(source).map_err(|error| error.to_string())?;
    serde_json::to_string(&layout.sites(&|| false)?).map_err(|error| error.to_string())
}
