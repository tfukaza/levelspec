//! Index-only worker dispatch with shared cancellation.
#[cfg(any(feature = "authoring", not(target_arch = "wasm32")))]
pub(crate) use superspec_transport::wait_cancellable;

#[cfg(not(target_arch = "wasm32"))]
fn authoring_pool() -> Option<&'static rayon::ThreadPool> {
    static POOL: std::sync::OnceLock<Option<rayon::ThreadPool>> = std::sync::OnceLock::new();
    POOL.get_or_init(|| {
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get().min(8));
        if threads < 2 {
            return None;
        }
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|index| format!("superspec-authoring-{index}"))
            .build()
            .ok()
    })
    .as_ref()
}

pub(crate) fn authoring_threads() -> usize {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(pool) = authoring_pool() {
        return pool.current_num_threads();
    }
    1
}

pub(crate) fn on_authoring_worker() -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(pool) = authoring_pool() {
        return pool.current_thread_index().is_some();
    }
    false
}

/// Runs a bounded batch of independent jobs and returns results in submission order. The caller
/// polls its own cancellation while work is in flight. A completed job wakes it immediately.
/// A cancelled batch finishes joining its jobs and returns no results.
pub(crate) fn authoring_tasks<I: Send, T: Send>(
    jobs: impl ExactSizeIterator<Item = I>,
    work: impl Fn(I, &dyn Fn() -> bool) -> T + Sync,
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<T>> {
    if cancelled() {
        return None;
    }
    #[cfg(not(target_arch = "wasm32"))]
    if jobs.len() > 1
        && let Some(pool) = authoring_pool()
        && pool.current_thread_index().is_none()
    {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            mpsc::{RecvTimeoutError, channel},
        };
        let stop = AtomicBool::new(false);
        let stopped = || stop.load(Ordering::Relaxed);
        let mut done = Vec::with_capacity(jobs.len());
        let (send, results) = channel();
        pool.in_place_scope(|scope| {
            for (index, job) in jobs.enumerate() {
                let send = send.clone();
                let (work, stopped) = (&work, &stopped);
                scope.spawn(move |_| {
                    let result = work(job, stopped);
                    let _ = send.send((index, result));
                });
            }
            drop(send);
            loop {
                if !stopped() && cancelled() {
                    stop.store(true, Ordering::Relaxed);
                }
                match results.recv_timeout(std::time::Duration::from_millis(8)) {
                    Ok(result) => done.push(result),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        });
        if stop.into_inner() || cancelled() {
            return None;
        }
        done.sort_unstable_by_key(|(index, _)| *index);
        return Some(done.into_iter().map(|(_, result)| result).collect());
    }
    // Waiting for a batch on one of its own workers could starve the pool.
    let mut done = Vec::with_capacity(jobs.len());
    for job in jobs {
        if cancelled() {
            return None;
        }
        done.push(work(job, cancelled));
    }
    (!cancelled()).then_some(done)
}
