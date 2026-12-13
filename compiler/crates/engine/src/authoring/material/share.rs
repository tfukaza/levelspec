//! Admission, serialization and bounded buffering for material rows shared between sessions.

use super::session::{Built, Selection};
use super::{Diagnostic, Group, Groups, Request, Row, Session};
use crate::runtime::store::ContentKey;
use std::{collections::BTreeMap, sync::Arc};

/// One worker's part of a distributed bake: run `index` of `count` equal runs of consecutive
/// rows, for the bakes with these content keys.
pub(super) struct Share<'a> {
    pub(super) index: usize,
    pub(super) count: usize,
    pub(super) keys: &'a [ContentKey],
    pub(super) generation: u64,
    /// The per-texel data wanted of each bake, parallel to `keys`.
    pub(super) groups: &'a [Groups],
}

impl Session {
    /// Lets a host that can run several engine instances (browser workers) bake rows in
    /// parallel. While enabled, a build that needs a large uncached bake stops with a
    /// `BAKE_PENDING` diagnostic and [`Self::take_pending_bake`] describes the work; the host
    /// has other sessions compute [`Self::bake_share`]s, hands them to
    /// [`Self::provide_bake_share`] and builds again. A project of several materials reports
    /// every such bake of one build, so the host takes them until none is left before it builds
    /// again. Rows are the same bytes wherever they are evaluated, so the result is identical to
    /// an undistributed build. Disabling drops reported bakes and rows that were never used.
    pub fn distribute_bakes(&mut self, enabled: bool) {
        let distribution = self.distribution.get_mut();
        if !enabled && distribution.enabled {
            distribution.reset();
        }
        distribution.enabled = enabled;
    }

    /// The next bake the last build stopped for, if any, in the order they were reported.
    pub fn take_pending_bake(&mut self) -> Option<PendingBake> {
        self.distribution.get_mut().pending.pop_front()
    }

    /// Evaluates one share of a pending bake. Runs in any session given the same assets; the
    /// result goes to [`Self::provide_bake_share`] of the session that reported the bake.
    pub fn bake_share(
        &mut self,
        pending: &PendingBake,
        index: usize,
        count: usize,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<u8>, Vec<Diagnostic>> {
        let fail = |message: &str| vec![Diagnostic::message(&pending.request.entry, message)];
        if count == 0 || index >= count || count > 64 {
            return Err(fail(
                "A bake share needs an index below a count of at most 64.",
            ));
        }
        let keys = pending
            .keys
            .iter()
            .map(|key| parse_key(key))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| fail("Invalid bake key."))?;
        // A description without masks (an older host) wants every map of every bake.
        let groups: Vec<Groups> = if pending.groups.is_empty() {
            vec![Groups::MAPS; keys.len()]
        } else {
            pending.groups.iter().map(|bits| Groups(*bits)).collect()
        };
        if groups.len() != keys.len() || groups.iter().any(|g| g.0 & !Groups::MAPS.0 != 0) {
            return Err(fail("Invalid bake groups."));
        }
        let revision = self.authoring_revision.get().unwrap_or(0);
        self.begin_authoring(revision, &pending.request.entry)?;
        let share = Share {
            index,
            count,
            keys: &keys,
            generation: pending.generation,
            groups: &groups,
        };
        match self.material_with(
            &pending.request,
            revision,
            assets,
            cancelled,
            Selection::Share(share),
        )? {
            Built::Share(bytes) => Ok(bytes),
            Built::Output(..) | Built::Normal(_) => unreachable!("a share was requested"),
        }
    }

    /// Accepts rows computed by [`Self::bake_share`] for a bake this session reported.
    pub fn provide_bake_share(&mut self, bytes: &[u8]) -> Result<(), String> {
        let distribution = self.distribution.get_mut();
        for (key, groups, total, rows) in read_shares(bytes)? {
            // Rows of a bake this session is not waiting for (a superseded edit, or one already
            // built) are dropped: no later build would ask for them.
            if !distribution.reported.contains_key(&key) {
                continue;
            }
            let provided = distribution.provided.entry(key).or_default();
            // Rows of another mask do not mix with these: they hold other data.
            if provided.slots.len() != total || provided.groups != groups {
                provided.groups = groups;
                provided.slots.clear();
                provided.slots.resize_with(total, || None);
                provided.bytes = 0;
            }
            for (ordinal, row) in rows {
                let slot = provided
                    .slots
                    .get_mut(ordinal)
                    .ok_or("A provided row is outside its bake.")?;
                provided.bytes += row.bytes();
                if let Some(old) = slot.replace(row) {
                    provided.bytes -= old.bytes();
                }
            }
            // Over the budget, the rows of the oldest other reports go first.
            while distribution.provided_bytes() > PROVIDED_BYTES
                && distribution.forget_oldest(Some(&key))
            {}
        }
        Ok(())
    }
}

/// Bakes below this many requested texels are evaluated where they are requested.
pub(super) const DISTRIBUTE_TEXELS: usize = 8192;

/// A session's state for baking rows in other sessions (see [`Session::distribute_bakes`]).
#[derive(Default)]
pub(crate) struct Distribution {
    enabled: bool,
    generation: u64,
    /// Bakes reported by builds and not yet taken by the host.
    pending: std::collections::VecDeque<PendingBake>,
    /// Rows received so far for a reported bake, by row ordinal.
    provided: BTreeMap<ContentKey, ProvidedRows>,
    /// The bakes this session reported and has not built since, with when each was reported.
    /// Rows are accepted only for these, so nothing can be parked under a key no build will ask for.
    reported: BTreeMap<ContentKey, u64>,
    /// Counts reports, to tell the oldest.
    clock: u64,
}

/// Bakes reported and waiting at most; reporting more forgets the oldest and their rows.
const MAX_REPORTED: usize = 512;
/// Pending descriptions kept for a host that does not take them; more drop the oldest.
const MAX_PENDING: usize = 256;
/// Bytes of provided rows kept at most; more drop the rows of the oldest reported bakes. One 2048 px
/// bake's rows are about 40 MiB.
const PROVIDED_BYTES: usize = 256 * 1024 * 1024;

impl Distribution {
    pub(crate) fn reset(&mut self) {
        *self = Self {
            enabled: self.enabled,
            generation: self.generation + 1,
            ..Self::default()
        };
    }

    pub(super) fn enabled(&self) -> bool {
        self.enabled
    }

    pub(super) fn generation(&self) -> u64 {
        self.generation
    }

    pub(super) fn has_rows(&self, key: &ContentKey, wanted: Groups) -> bool {
        self.provided.get(&self.share_key(key)).is_some_and(|rows| {
            rows.groups.contains_all(wanted.rows()) && rows.slots.iter().all(Option::is_some)
        })
    }

    /// A bake consumes a report once, even when the supplied rows are incomplete.
    pub(super) fn take_rows(
        &mut self,
        key: &ContentKey,
        wanted: Groups,
    ) -> Option<(Groups, Vec<Row>)> {
        let key = self.share_key(key);
        self.reported.remove(&key);
        let provided = self.provided.remove(&key)?;
        if !provided.groups.contains_all(wanted.rows()) {
            return None;
        }
        let rows = provided.slots.into_iter().collect::<Option<Vec<Row>>>()?;
        Some((provided.groups, rows))
    }

    fn share_key(&self, content: &ContentKey) -> ContentKey {
        bake_share_key(self.generation, content)
    }

    pub(super) fn enqueue(&mut self, pending: PendingBake) {
        self.pending
            .retain(|queued| queued.keys != pending.keys || queued.groups != pending.groups);
        for key in pending.keys.iter().filter_map(|key| parse_key(key)) {
            self.report(self.share_key(&key));
        }
        self.pending.push_back(pending);
        if self.pending.len() > MAX_PENDING {
            self.pending.pop_front();
        }
    }

    /// Notes that `key` was reported now, forgetting the oldest reports beyond the bound.
    fn report(&mut self, key: ContentKey) {
        self.clock += 1;
        self.reported.insert(key, self.clock);
        while self.reported.len() > MAX_REPORTED {
            self.forget_oldest(None);
        }
    }

    /// Forgets the oldest reported bake other than `keep`, with its rows; false when there is none.
    fn forget_oldest(&mut self, keep: Option<&ContentKey>) -> bool {
        let oldest = self
            .reported
            .iter()
            .filter(|(key, _)| Some(*key) != keep)
            .min_by_key(|(_, stamp)| **stamp)
            .map(|(key, _)| *key);
        match oldest {
            Some(key) => {
                self.reported.remove(&key);
                self.provided.remove(&key);
                true
            }
            None => false,
        }
    }

    fn provided_bytes(&self) -> usize {
        self.provided.values().map(|rows| rows.bytes).sum()
    }
}

/// Rows other sessions evaluated for one bake, with the data they carry.
#[derive(Default)]
struct ProvidedRows {
    groups: Groups,
    slots: Vec<Option<Row>>,
    /// Bytes the rows received so far hold.
    bytes: usize,
}

/// A bake other sessions can share: the material request, the content keys of its receivers'
/// uncached bakes and the images the request reads. `groups` says, per key, which maps' rows to
/// evaluate (a bit per [`Group`]); a build after a small edit needs only the maps the edit can
/// change. An absent list wants every map.
#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingBake {
    pub request: Request,
    pub keys: Vec<String>,
    pub images: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<u8>,
    /// Assets holding the planes the request binds to external inputs the program reads; a
    /// session that bakes a share needs them like the images.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub planes: Vec<String>,
    /// Separates responses issued before and after a host resets the reporting session.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub generation: u64,
}

fn is_zero(value: &u64) -> bool {
    *value == 0
}

pub(super) fn bake_share_key(generation: u64, content: &ContentKey) -> ContentKey {
    if generation == 0 {
        return *content;
    }
    let mut input = [0; 40];
    input[..8].copy_from_slice(&generation.to_le_bytes());
    input[8..].copy_from_slice(content);
    crate::runtime::dependencies::producer_key("distributed-bake-share-v1", &input)
}

pub(super) fn format_key(key: &ContentKey) -> String {
    key.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn parse_key(text: &str) -> Option<ContentKey> {
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut key = [0u8; 32];
    for (slot, pair) in key.iter_mut().zip(text.as_bytes().chunks(2)) {
        *slot = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(key)
}

const SHARE_MAGIC: &[u8; 4] = b"SBR2";

/// Appends one bake's rows: key, the groups whose data the rows carry, total row count, then each
/// row with its ordinal. Numbers are little-endian and floats keep their bits, so a row is the
/// same wherever it is merged.
pub(super) fn write_share(
    bytes: &mut Vec<u8>,
    key: &ContentKey,
    groups: Groups,
    total: usize,
    rows: &[(usize, Row)],
) {
    let word = |bytes: &mut Vec<u8>, value: usize| bytes.extend((value as u32).to_le_bytes());
    bytes.extend(SHARE_MAGIC);
    bytes.extend(key);
    bytes.push(groups.0);
    word(bytes, total);
    word(bytes, rows.len());
    for (ordinal, row) in rows {
        word(bytes, *ordinal);
        word(bytes, row.cell);
        word(bytes, row.live.len());
        bytes.push(u8::from(row.blend) | u8::from(row.emits) << 1);
        bytes.extend(row.strength.to_le_bytes());
        if groups.contains(Group::Color) {
            bytes.extend(&row.color);
        }
        if groups.contains(Group::Normal) {
            bytes.extend(&row.normal);
        }
        if groups.contains(Group::Properties) {
            bytes.extend(&row.roughness);
            bytes.extend(&row.metalness);
        }
        if groups.contains(Group::Emissive) && row.emits {
            for value in row.emitted.iter().flatten() {
                bytes.extend(value.to_le_bytes());
            }
        }
        for value in row.live.iter().flatten() {
            bytes.extend(value.to_le_bytes());
        }
    }
}

type Shares = Vec<(ContentKey, Groups, usize, Vec<(usize, Row)>)>;

fn read_shares(mut bytes: &[u8]) -> Result<Shares, String> {
    fn take<'a>(bytes: &mut &'a [u8], count: usize) -> Result<&'a [u8], String> {
        if bytes.len() < count {
            return Err("Truncated bake share.".into());
        }
        let (head, tail) = bytes.split_at(count);
        *bytes = tail;
        Ok(head)
    }
    fn word(bytes: &mut &[u8]) -> Result<usize, String> {
        Ok(u32::from_le_bytes(take(bytes, 4)?.try_into().unwrap()) as usize)
    }
    fn floats(bytes: &mut &[u8], count: usize) -> Result<Vec<f64>, String> {
        Ok(
            take(bytes, count.checked_mul(8).ok_or("Invalid bake share.")?)?
                .chunks_exact(8)
                .map(|chunk| f64::from_le_bytes(chunk.try_into().unwrap()))
                .collect(),
        )
    }
    let mut shares = Vec::new();
    while !bytes.is_empty() {
        if take(&mut bytes, 4)? != SHARE_MAGIC {
            return Err("This is not a bake share.".into());
        }
        let key: ContentKey = take(&mut bytes, 32)?.try_into().unwrap();
        let groups = Groups(take(&mut bytes, 1)?[0]);
        if groups.0 & !Groups::MAPS.0 != 0 {
            return Err("Invalid bake share groups.".into());
        }
        let total = word(&mut bytes)?;
        let count = word(&mut bytes)?;
        // A row takes at least 21 bytes, and a share is one of at most 64 equal runs of a bake's
        // rows, so neither count can ask for more memory than the bytes received account for.
        if total > 1 << 20
            || count > total
            || count > bytes.len() / 21
            || total > 64 * (count + 1) + 64
        {
            return Err("Invalid bake share row count.".into());
        }
        let mut rows = Vec::with_capacity(count);
        for _ in 0..count {
            let ordinal = word(&mut bytes)?;
            let cell = word(&mut bytes)?;
            let live = word(&mut bytes)?;
            if cell > 4096 || live > 256 {
                return Err("Invalid bake share row.".into());
            }
            let flags = take(&mut bytes, 1)?[0];
            let strength = floats(&mut bytes, 1)?[0];
            // Evaluated rows hold finite values only; anything else would reach the encoders.
            if !(strength.is_finite() && strength >= 1.) {
                return Err("Invalid bake share emission strength.".into());
            }
            let mut bytes_of = |wanted: bool, count: usize| -> Result<Vec<u8>, String> {
                Ok(if wanted {
                    take(&mut bytes, count)?.to_vec()
                } else {
                    Vec::new()
                })
            };
            let color = bytes_of(groups.contains(Group::Color), cell * 4)?;
            let normal = bytes_of(groups.contains(Group::Normal), cell * 4)?;
            let roughness = bytes_of(groups.contains(Group::Properties), cell)?;
            let metalness = bytes_of(groups.contains(Group::Properties), cell)?;
            let emits = flags & 2 != 0;
            let emitted = if groups.contains(Group::Emissive) && emits {
                floats(&mut bytes, cell * 3)?
                    .chunks_exact(3)
                    .map(|rgb| [rgb[0], rgb[1], rgb[2]])
                    .collect()
            } else {
                Vec::new()
            };
            let live = (0..live)
                .map(|_| floats(&mut bytes, cell))
                .collect::<Result<Vec<_>, _>>()?;
            if emitted
                .iter()
                .flatten()
                .any(|v: &f64| !(v.is_finite() && *v >= 0. && *v <= strength))
                || live.iter().flatten().any(|v| !v.is_finite())
            {
                return Err("Invalid bake share values.".into());
            }
            rows.push((
                ordinal,
                Row {
                    cell,
                    color,
                    normal,
                    roughness,
                    metalness,
                    emitted,
                    live,
                    blend: flags & 1 != 0,
                    emits,
                    strength,
                },
            ));
        }
        shares.push((key, groups, total, rows));
    }
    Ok(shares)
}

#[cfg(test)]
mod tests {
    use super::super::tests::{no_assets, request};
    use super::*;
    use serde_json::json;

    #[test]
    fn shares_are_kept_only_for_reported_bakes_and_within_bounds() {
        let mut session = Session::default();
        session.distribute_bakes(true);
        let first = request(json!({}), 0, 96);
        assert!(session.build(&first, 1, &no_assets, &|| false).is_err());
        let pending = session.take_pending_bake().unwrap();
        let share = Session::default()
            .bake_share(&pending, 0, 2, &no_assets, &|| false)
            .unwrap_or_else(|e| panic!("{e:?}"));
        // A session that reported nothing keeps nothing of it.
        let mut stranger = Session::default();
        stranger.distribute_bakes(true);
        stranger.provide_bake_share(&share).unwrap();
        assert!(stranger.distribution.get_mut().provided.is_empty());
        // The reporting session keeps it until a build takes it.
        session.provide_bake_share(&share).unwrap();
        assert_eq!(session.distribution.get_mut().provided.len(), 1);
        // Many superseded edits: reports, descriptions and rows stay bounded.
        for edit in 0..(MAX_REPORTED + 40) {
            let edited = request(json!({ "tint": edit as f64 / 2000. }), 1, 96);
            assert!(
                session
                    .build(&edited, 2 + edit as u64, &no_assets, &|| false)
                    .is_err()
            );
        }
        let distribution = session.distribution.get_mut();
        assert!(distribution.reported.len() <= MAX_REPORTED);
        assert!(distribution.pending.len() <= MAX_PENDING);
        assert!(
            distribution.provided.is_empty(),
            "the rows of the forgotten first report went with it"
        );
        session.provide_bake_share(&share).unwrap();
        assert!(
            session.distribution.get_mut().provided.is_empty(),
            "a forgotten bake's rows are dropped"
        );
        // Disabling drops everything.
        session.distribute_bakes(false);
        let distribution = session.distribution.get_mut();
        assert!(distribution.reported.is_empty() && distribution.pending.is_empty());
    }

    #[test]
    fn a_share_described_as_json_is_baked_for_a_receiver_with_part_edges() {
        // Hosts hand a pending bake to helper sessions as JSON (the browser's bake workers).
        // The edges a receiver shares with the other faces of its solid key its layout, so a
        // helper must see them to bake the rows the reporting session waits for.
        let mut session = Session::default();
        session.distribute_bakes(true);
        let mut recipe = request(json!({}), 0, 96);
        recipe.part_edges.insert(
            "studio/swatch".into(),
            vec![crate::materialspec::program::SharedPartEdge::Coplanar {
                start: [0., 0., 0.],
                end: [0.1, 0., 0.],
            }],
        );
        assert!(session.build(&recipe, 1, &no_assets, &|| false).is_err());
        let pending = session.take_pending_bake().unwrap();
        let described: PendingBake =
            serde_json::from_str(&serde_json::to_string(&pending).unwrap()).unwrap();
        let share = Session::default()
            .bake_share(&described, 0, 1, &no_assets, &|| false)
            .unwrap_or_else(|e| panic!("{e:?}"));
        assert!(!share.is_empty(), "the helper baked the reported bake's rows");
        session.provide_bake_share(&share).unwrap();
        assert!(session.build(&recipe, 1, &no_assets, &|| false).is_ok());
    }

    #[test]
    fn late_rows_do_not_survive_reset_even_when_a_new_build_requests_the_same_content() {
        let mut session = Session::default();
        session.distribute_bakes(true);
        let recipe = request(json!({}), 0, 96);
        let mut helpers = Session::default();
        assert!(session.build(&recipe, 1, &no_assets, &|| false).is_err());
        let before = session.take_pending_bake().unwrap();
        let old_share = helpers
            .bake_share(&before, 0, 1, &no_assets, &|| false)
            .unwrap();
        session.provide_bake_share(&old_share).unwrap();
        session.clear().unwrap();
        assert!(session.take_pending_bake().is_none());
        assert!(session.build(&recipe, 1, &no_assets, &|| false).is_err());
        let after = session.take_pending_bake().unwrap();
        assert_eq!(before.keys, after.keys);
        session.provide_bake_share(&old_share).unwrap();
        let errors = session
            .build(&recipe, 1, &no_assets, &|| false)
            .err()
            .expect("stale rows must leave the new bake pending");
        assert_eq!(errors[0].code, "BAKE_PENDING");
        let after = session.take_pending_bake().unwrap();
        let new_share = helpers
            .bake_share(&after, 0, 1, &no_assets, &|| false)
            .unwrap();
        session.provide_bake_share(&new_share).unwrap();
        assert!(session.build(&recipe, 1, &no_assets, &|| false).is_ok());
    }

    #[test]
    fn malformed_shares_are_refused_without_reserving_what_they_claim() {
        let key = [7u8; 32];
        // A header claiming a million rows in a few bytes.
        let mut claim = Vec::new();
        claim.extend(SHARE_MAGIC);
        claim.extend(key);
        claim.push(Groups::MAPS.0);
        claim.extend((1u32 << 20).to_le_bytes());
        claim.extend((1u32 << 20).to_le_bytes());
        assert!(read_shares(&claim).is_err());
        // A total far beyond what the share's own rows imply.
        let row = |emitted: f64, strength: f64| Row {
            cell: 1,
            color: vec![0; 4],
            normal: vec![0; 4],
            roughness: vec![0],
            metalness: vec![0],
            emitted: vec![[emitted, 0., 0.]],
            live: Vec::new(),
            blend: false,
            emits: true,
            strength,
        };
        let mut sparse = Vec::new();
        write_share(
            &mut sparse,
            &key,
            Groups::MAPS,
            1 << 20,
            &[(0, row(0.5, 1.))],
        );
        assert!(read_shares(&sparse).is_err());
        // Values no evaluation produces.
        for (emitted, strength) in [
            (f64::NAN, 1.),
            (f64::INFINITY, 1.),
            (0.5, f64::NAN),
            (-1., 1.),
            (0.5, 0.),
        ] {
            let mut bytes = Vec::new();
            write_share(
                &mut bytes,
                &key,
                Groups::MAPS,
                1,
                &[(0, row(emitted, strength))],
            );
            assert!(read_shares(&bytes).is_err(), "{emitted} {strength}");
        }
        let mut fine = Vec::new();
        write_share(&mut fine, &key, Groups::MAPS, 1, &[(0, row(0.5, 1.))]);
        assert_eq!(read_shares(&fine).unwrap().len(), 1);
    }
}
