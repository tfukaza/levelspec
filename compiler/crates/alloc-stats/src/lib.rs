//! A counting global allocator for memory measurements: the bytes held now and the most held
//! since the last [`reset_peak`]. Benchmarks and the Wasm binding install it behind a feature:
//!
//! ```ignore
//! #[global_allocator]
//! static ALLOCATOR: levelspec_alloc_stats::Counting = levelspec_alloc_stats::Counting::SYSTEM;
//! ```
#![allow(unsafe_code)]

use std::{
    alloc::{GlobalAlloc, Layout, System},
    sync::atomic::{AtomicUsize, Ordering},
};

static CURRENT: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

/// The system allocator, counting the bytes it hands out.
pub struct Counting(System);

impl Counting {
    pub const SYSTEM: Self = Self(System);
}

fn grew(bytes: usize) {
    let now = CURRENT.fetch_add(bytes, Ordering::Relaxed) + bytes;
    PEAK.fetch_max(now, Ordering::Relaxed);
}

fn shrank(bytes: usize) {
    CURRENT.fetch_sub(bytes, Ordering::Relaxed);
}

// SAFETY: every call is forwarded to `System` unchanged; the counters only observe sizes.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller's contract for `alloc` is passed on.
        let pointer = unsafe { self.0.alloc(layout) };
        if !pointer.is_null() {
            grew(layout.size());
        }
        pointer
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller's contract for `alloc_zeroed` is passed on.
        let pointer = unsafe { self.0.alloc_zeroed(layout) };
        if !pointer.is_null() {
            grew(layout.size());
        }
        pointer
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        // SAFETY: the caller's contract for `dealloc` is passed on.
        unsafe { self.0.dealloc(pointer, layout) };
        shrank(layout.size());
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        // SAFETY: the caller's contract for `realloc` is passed on.
        let moved = unsafe { self.0.realloc(pointer, layout, size) };
        if moved.is_null() {
            // Failed: the old block is still held, unchanged.
        } else if moved == pointer {
            // Resized in place: only the difference was taken or given back.
            if size >= layout.size() {
                grew(size - layout.size());
            } else {
                shrank(layout.size() - size);
            }
        } else {
            // Moved: both blocks were held while the data was copied, so the peak counts both.
            grew(size);
            shrank(layout.size());
        }
        moved
    }
}

/// Bytes held now, and the most held since the last [`reset_peak`].
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub current: usize,
    pub peak: usize,
}

pub fn stats() -> Stats {
    Stats {
        current: CURRENT.load(Ordering::Relaxed),
        peak: PEAK.load(Ordering::Relaxed),
    }
}

/// Starts a new peak from what is held now.
pub fn reset_peak() {
    PEAK.store(CURRENT.load(Ordering::Relaxed), Ordering::Relaxed);
}
