//! Index-only worker dispatch; producers own admission, budgets and publication.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) type Joined<T> = Vec<std::thread::Result<Vec<(usize, Result<T, String>)>>>;

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn selected<T: Send>(
    indices: &[usize],
    workers: usize,
    operation: &(impl Fn(usize) -> Result<T, String> + Sync),
) -> Joined<T> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let mut handles = vec![];
        for _ in 0..workers {
            let next = &next;
            handles.push(scope.spawn(move || {
                let mut result = vec![];
                while let Some(&i) = indices.get(next.fetch_add(1, Ordering::Relaxed)) {
                    result.push((i, operation(i)));
                }
                result
            }));
        }
        handles.into_iter().map(|h| h.join()).collect::<Vec<_>>()
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn named<T: Send>(
    count: usize,
    workers: usize,
    prefix: &str,
    operation: &(impl Fn(usize) -> Result<T, String> + Sync),
) -> (Joined<T>, Option<String>) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        let mut start_error = None;
        for worker in 0..workers {
            let started = std::thread::Builder::new()
                .name(format!("{prefix}-{worker}"))
                .spawn_scoped(scope, || {
                    let mut results = Vec::new();
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= count {
                            break;
                        }
                        results.push((i, operation(i)));
                    }
                    results
                });
            match started {
                Ok(handle) => handles.push(handle),
                Err(error) => {
                    start_error = Some(error.to_string());
                    break;
                }
            }
        }
        // Every started worker joins before the caller observes a startup or operation failure.
        (
            handles.into_iter().map(|h| h.join()).collect::<Vec<_>>(),
            start_error,
        )
    })
}

#[cfg(all(target_arch = "wasm32", feature = "wasm-threads"))]
pub(crate) fn lanes<T: Send>(
    indices: &[usize],
    lanes: usize,
    operation: &(impl Fn(usize) -> Result<T, String> + Sync),
) -> Vec<Vec<(usize, Result<T, String>)>> {
    use rayon::prelude::*;
    (0..lanes)
        .into_par_iter()
        .map(|lane| {
            (lane..indices.len())
                .step_by(lanes)
                .map(|n| {
                    let i = indices[n];
                    (i, operation(i))
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

/// Waits until `finished` while asking the caller's cancellation on this thread, since it need
/// not be `Sync`. A cancellation raises `stop`, which the workers poll. Returns whether the
/// caller cancelled during the wait.
#[cfg(any(feature = "authoring", not(target_arch = "wasm32")))]
pub(crate) fn wait_cancellable(
    finished: impl Fn() -> bool,
    stop: &std::sync::atomic::AtomicBool,
    cancelled: &dyn Fn() -> bool,
) -> bool {
    let mut seen = false;
    while !finished() {
        if !seen && cancelled() {
            seen = true;
            stop.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        std::thread::park_timeout(std::time::Duration::from_millis(1));
    }
    seen
}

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

/// Runs `operation` on each index with up to `workers` workers on this target: native threads,
/// Wasm shared-memory lanes, or in order on single-threaded Wasm. Results keep their index; the
/// first failure in index order wins.
pub(crate) fn run<T: Send>(
    indices: &[usize],
    workers: usize,
    operation: &(impl Fn(usize) -> Result<T, String> + Sync),
) -> Result<Vec<(usize, T)>, String> {
    let mut done = Vec::with_capacity(indices.len());
    #[cfg(not(target_arch = "wasm32"))]
    for joined in selected(indices, workers, operation) {
        for (i, value) in joined.map_err(|_| "Native worker panicked.")? {
            done.push((i, value?));
        }
    }
    #[cfg(all(target_arch = "wasm32", feature = "wasm-threads"))]
    for lane in lanes(indices, workers, operation) {
        for (i, value) in lane {
            done.push((i, value?));
        }
    }
    #[cfg(all(target_arch = "wasm32", not(feature = "wasm-threads")))]
    {
        let _ = workers;
        for &i in indices {
            done.push((i, operation(i)?));
        }
    }
    Ok(done)
}
