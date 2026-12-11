//! Triangulated profiles kept between builds. Every edit of a world triangulates the outlines
//! it left alone again, and a triangulation is a function of its points alone.
use std::{cell::RefCell, collections::HashMap};
use superspec_geometry::{Profile, V3};

/// Coordinates kept per generation. The older generation leaves when the newer one fills.
const LIMIT: usize = 1 << 20;

#[derive(Default)]
struct Kept {
    recent: HashMap<Vec<u64>, Result<Profile, String>>,
    older: HashMap<Vec<u64>, Result<Profile, String>>,
    size: usize,
}

thread_local! {
    static KEPT: RefCell<Kept> = RefCell::default();
}

/// [`superspec_geometry::triangulate`], answered from an earlier call with the same points.
pub(crate) fn triangulate(
    loops: Vec<Vec<V3>>,
    interior: &[V3],
    breaklines: &[Vec<V3>],
) -> Result<Profile, String> {
    // Each list is written after its length, and each kind of input after its count.
    let mut key = vec![loops.len() as u64, breaklines.len() as u64];
    for points in loops
        .iter()
        .map(Vec::as_slice)
        .chain([interior])
        .chain(breaklines.iter().map(Vec::as_slice))
    {
        key.push(points.len() as u64);
        key.extend(points.iter().flatten().map(|value| value.to_bits()));
    }
    let known = KEPT.with_borrow_mut(|kept| {
        if let Some(result) = kept.recent.get(&key) {
            return Some(result.clone());
        }
        let result = kept.older.remove(&key)?;
        kept.size += key.len();
        kept.recent.insert(key.clone(), result.clone());
        Some(result)
    });
    if let Some(result) = known {
        return result;
    }
    let result = superspec_geometry::triangulate(loops, interior, breaklines);
    KEPT.with_borrow_mut(|kept| {
        if kept.size + key.len() > LIMIT {
            kept.older = std::mem::take(&mut kept.recent);
            kept.size = 0;
        }
        kept.size += key.len();
        kept.recent.insert(key, result.clone());
    });
    result
}

#[cfg(test)]
mod tests {
    use super::triangulate;

    #[test]
    fn kept_profiles_answer_as_the_triangulation_does() {
        let square = vec![[0., 0., 0.], [2., 0., 0.], [2., 2., 0.], [0., 2., 0.]];
        let hole = vec![[0.5, 0.5, 0.], [1., 0.5, 0.], [1., 1., 0.], [0.5, 1., 0.]];
        let crossed = vec![[0., 0., 0.], [2., 2., 0.], [2., 0., 0.], [0., 2., 0.]];
        for (loops, interior) in [
            (vec![square.clone()], vec![]),
            (vec![square.clone(), hole], vec![]),
            (vec![square], vec![[1.5, 1.5, 0.]]),
            (vec![crossed], vec![]),
        ] {
            let direct = superspec_geometry::triangulate(loops.clone(), &interior, &[]);
            for _ in 0..2 {
                let kept = triangulate(loops.clone(), &interior, &[]);
                assert_eq!(
                    kept.as_ref().map(|p| (&p.points, &p.triangles, &p.loops)),
                    direct.as_ref().map(|p| (&p.points, &p.triangles, &p.loops)),
                );
            }
        }
    }
}
