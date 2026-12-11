//! Graphics detail for the Kowloon generator active on the current thread.
use std::cell::Cell;
use superspec_graphics::GraphicsDetail;

thread_local! {
    static REQUESTED: Cell<GraphicsDetail> = const { Cell::new(GraphicsDetail::Full) };
}

/// The level of the native generator running on this thread; level 0 outside one.
pub(super) fn requested() -> GraphicsDetail {
    REQUESTED.with(Cell::get)
}

/// Runs `generate` as a native generator asked for `level`, restoring the caller's level.
pub(super) fn with_requested<T>(level: GraphicsDetail, generate: impl FnOnce() -> T) -> T {
    struct Restore(GraphicsDetail);
    impl Drop for Restore {
        fn drop(&mut self) {
            REQUESTED.with(|cell| cell.set(self.0));
        }
    }
    let _restore = Restore(REQUESTED.with(|cell| cell.replace(level)));
    generate()
}
