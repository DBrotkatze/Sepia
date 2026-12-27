//! Short cache for the unbounded `period=all` aggregates. They scan the whole
//! request table, so a console refresh per finished request would stack full
//! scans on a large gateway. A value is served while it is younger than the
//! TTL; once it is older, the next reader recomputes, and readers arriving
//! during that recomputation still get the previous value (at most one refresh
//! old). Writes never invalidate: the staleness bound IS the TTL.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

#[derive(Clone)]
pub struct AllTimeCache {
    inner: Arc<Mutex<HashMap<String, Cached>>>,
    ttl: Duration,
}

#[derive(Clone)]
struct Cached {
    value: Value,
    at: Instant,
    refreshing: bool,
}

impl Default for AllTimeCache {
    fn default() -> Self {
        Self::shared(Duration::from_secs(60))
    }
}

impl AllTimeCache {
    /// A zero TTL never serves a stored value: every reader computes.
    pub fn disabled() -> Self {
        Self::shared(Duration::ZERO)
    }

    pub fn shared(ttl: Duration) -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            ttl,
        }
    }

    /// The stored value while it is within the TTL.
    pub fn fresh(&self, key: &str) -> Option<Value> {
        let entries = self.inner.lock().unwrap();
        entries
            .get(key)
            .filter(|entry| entry.at.elapsed() < self.ttl)
            .map(|entry| entry.value.clone())
    }

    /// The stored value regardless of age; `None` while the very first read of
    /// the key is still running (its placeholder is null).
    pub fn stale(&self, key: &str) -> Option<Value> {
        let entries = self.inner.lock().unwrap();
        entries
            .get(key)
            .filter(|entry| !entry.value.is_null())
            .map(|entry| entry.value.clone())
    }

    /// Claims the refresh for `key`; `false` when another reader already holds it.
    pub fn begin_refresh(&self, key: &str) -> bool {
        let mut entries = self.inner.lock().unwrap();
        match entries.get_mut(key) {
            Some(entry) if entry.refreshing => false,
            Some(entry) => {
                entry.refreshing = true;
                true
            }
            None => {
                entries.insert(
                    key.to_string(),
                    Cached {
                        value: Value::Null,
                        at: Instant::now(),
                        refreshing: true,
                    },
                );
                true
            }
        }
    }

    pub fn store(&self, key: &str, value: Value) {
        let mut entries = self.inner.lock().unwrap();
        entries.insert(
            key.to_string(),
            Cached {
                value,
                at: Instant::now(),
                refreshing: false,
            },
        );
    }

    /// Releases a failed refresh; the previous value is kept.
    pub fn end_refresh(&self, key: &str) {
        if let Some(entry) = self.inner.lock().unwrap().get_mut(key) {
            entry.refreshing = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cache(ttl: Duration) -> AllTimeCache {
        AllTimeCache::shared(ttl)
    }

    #[test]
    fn a_stored_value_is_fresh_within_the_ttl_and_stale_after_it() {
        let cache = cache(Duration::from_millis(40));
        assert!(cache.fresh("k").is_none());
        assert!(cache.begin_refresh("k"));
        cache.store("k", json!({"requests": 1}));
        assert_eq!(cache.fresh("k"), Some(json!({"requests": 1})));
        std::thread::sleep(Duration::from_millis(60));
        assert!(cache.fresh("k").is_none());
        assert_eq!(cache.stale("k"), Some(json!({"requests": 1})));
    }

    #[test]
    fn one_refresh_at_a_time_and_no_value_before_the_first_computation() {
        let cache = cache(Duration::from_millis(40));
        assert!(cache.begin_refresh("k"));
        assert!(!cache.begin_refresh("k"));
        // Nothing was computed yet: a concurrent reader gets no value and must compute.
        assert!(cache.stale("k").is_none());
        cache.store("k", json!({"requests": 1}));
        assert!(cache.begin_refresh("k"));
        assert_eq!(cache.stale("k"), Some(json!({"requests": 1})));
    }

    #[test]
    fn a_failed_refresh_releases_the_claim_and_keeps_the_previous_value() {
        let cache = cache(Duration::from_millis(40));
        assert!(cache.begin_refresh("k"));
        cache.store("k", json!({"requests": 1}));
        assert!(cache.begin_refresh("k"));
        cache.end_refresh("k");
        assert!(cache.begin_refresh("k"));
        assert_eq!(cache.stale("k"), Some(json!({"requests": 1})));
    }

    #[test]
    fn a_zero_ttl_never_serves_a_stored_value() {
        let cache = AllTimeCache::disabled();
        assert!(cache.begin_refresh("k"));
        cache.store("k", json!({"requests": 1}));
        assert!(cache.fresh("k").is_none());
        // Still exact: the next reader computes.
        assert!(cache.begin_refresh("k"));
    }
}
