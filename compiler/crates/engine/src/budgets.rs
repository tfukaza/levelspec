//! The budgets one build shares between all of its elements. A retained Draft scene
//! (`worldspec::retained`) builds its parts apart and must refuse to join them wherever the
//! document built whole would exceed one of these, so each part reports what it counted
//! ([`Usage`]) and the join sums the parts against the same [`Limits`].
//!
//! A test may lower the limits on its own thread ([`lower_for_test`]): both the part builds and
//! the whole build then read the lowered limits, so the boundary can be reached with a small
//! scene. Builds can also be observed ([`recording`]).
use std::cell::{Cell, RefCell};

/// Floats of positions (nine per triangle) the physical layer may hold, as
/// `architecture::Compiler::append_nodes` checks before each triangle.
pub(crate) const MAX_PHYSICAL_POSITIONS: usize = 18_000_000;
/// Indices (three per triangle) the physical layer may hold.
pub(crate) const MAX_PHYSICAL_INDICES: usize = 6_000_000;
/// Resolved elements, authored and generated, one build may hold.
pub(crate) const MAX_EXPANDED_ELEMENTS: usize = 100_000;
/// Triangles the architectural lowering may generate in one build.
pub(crate) const MAX_GENERATED_TRIANGLES: usize = 4_000_000;
/// Coplanar candidates and region passes face painting may visit in one build.
pub(crate) const MAX_PAINT_WORK: usize = 20_000_000;

/// The limits a build checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub physical_positions: usize,
    pub physical_indices: usize,
    pub generated_triangles: usize,
    pub expanded_elements: usize,
    pub paint_work: usize,
}

impl Limits {
    /// The limits of every build outside a test that lowered them.
    pub const WHOLE: Self = Self {
        physical_positions: MAX_PHYSICAL_POSITIONS,
        physical_indices: MAX_PHYSICAL_INDICES,
        generated_triangles: MAX_GENERATED_TRIANGLES,
        expanded_elements: MAX_EXPANDED_ELEMENTS,
        paint_work: MAX_PAINT_WORK,
    };

    /// Each limit no higher than its whole-build value.
    fn at_most_whole(self) -> Self {
        let whole = Self::WHOLE;
        Self {
            physical_positions: self.physical_positions.min(whole.physical_positions),
            physical_indices: self.physical_indices.min(whole.physical_indices),
            generated_triangles: self.generated_triangles.min(whole.generated_triangles),
            expanded_elements: self.expanded_elements.min(whole.expanded_elements),
            paint_work: self.paint_work.min(whole.paint_work),
        }
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self::WHOLE
    }
}

/// What one build counted against the budgets.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Usage {
    /// Position floats and indices right after the physical lowering (collision geometry).
    pub lowered_positions: usize,
    pub lowered_indices: usize,
    /// Position floats and indices once the rendered structure is appended, the most the
    /// physical layer holds while its budget is checked.
    pub physical_positions: usize,
    pub physical_indices: usize,
    pub generated_triangles: usize,
    /// Resolved elements, declarations and metadata the build generated, or the objects its
    /// prefab expansion claimed, whichever is more. At least what each element budget counts.
    pub elements: usize,
    /// Face painting's work, how many triangles looked for coplanar candidates among every
    /// authored triangle, and how many authored triangles this build had.
    pub paint_work: usize,
    pub paint_searches: usize,
    pub authored_triangles: usize,
}

thread_local! {
    static LIMITS: Cell<Limits> = const { Cell::new(Limits::WHOLE) };
    static RECORDED: RefCell<Option<Vec<Usage>>> = const { RefCell::new(None) };
}

/// The limits builds on this thread check.
pub(crate) fn limits() -> Limits {
    LIMITS.get()
}

/// Restores the limits it replaced when dropped.
#[doc(hidden)]
#[must_use = "the limits return when this is dropped"]
pub struct Lowered(Limits);

impl Drop for Lowered {
    fn drop(&mut self) {
        LIMITS.set(self.0);
    }
}

/// Builds on this thread check `limits` until the returned guard is dropped. For tests that
/// reach a budget's boundary with a small scene. Limits can only be lowered: each is held to
/// its whole-build value, so no caller can let a build exceed what the shipped engine allows.
#[doc(hidden)]
pub fn lower_for_test(limits: Limits) -> Lowered {
    Lowered(LIMITS.replace(limits.at_most_whole()))
}

/// Puts back the recording it replaced when dropped, also while unwinding.
struct Recording(Option<Option<Vec<Usage>>>);

impl Drop for Recording {
    fn drop(&mut self) {
        if let Some(outer) = self.0.take() {
            RECORDED.replace(outer);
        }
    }
}

/// Runs `run` and returns, beside its result, what each build on this thread counted, in order.
/// A retained Draft scene's parts each report one; a document built whole reports one. A panic
/// in `run` leaves the thread recording as it was before.
#[doc(hidden)]
pub fn recording<R>(run: impl FnOnce() -> R) -> (R, Vec<Usage>) {
    let mut guard = Recording(Some(RECORDED.replace(Some(Vec::new()))));
    let result = run();
    let outer = guard.0.take().expect("restored only here or on drop");
    let recorded = RECORDED.replace(outer).unwrap_or_default();
    (result, recorded)
}

pub(crate) fn record(usage: Usage) {
    RECORDED.with_borrow_mut(|recorded| {
        if let Some(recorded) = recorded {
            recorded.push(usage);
        }
    });
}
