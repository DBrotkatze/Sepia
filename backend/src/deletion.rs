//! Finishes staged removals of a client key or a channel (issue #23).
//!
//! `Store::begin_delete_*` stages a removal in one short transaction: the row
//! is disabled and stamped, so it stops serving and disappears from every
//! list at once. Rewriting the history rows that referenced it is the slow
//! part on a large table, so it runs here in small batches on a background
//! task and the row is removed once nothing refers to it. A process that
//! stops mid-way resumes on startup from the stamps.

use crate::server::AppState;
use crate::store::Deletion;

/// Removes the staged row now (all remaining stages, in the caller's task).
pub async fn finish(state: &AppState, deletion: Deletion) -> Result<(), String> {
    match deletion {
        Deletion::ClientKey(id) => {
            state.store.detach_client_key(id).await?;
            state.store.finish_delete_client_key(id).await?;
        }
        Deletion::Provider(id) => {
            state.store.detach_provider(id).await?;
            state.store.finish_delete_provider(id).await?;
        }
    }
    Ok(())
}

fn domains(deletion: Deletion) -> &'static [&'static str] {
    match deletion {
        Deletion::ClientKey(_) => &["keys"],
        Deletion::Provider(_) => &["providers", "routes", "keys"],
    }
}

/// Finishes a staged removal on a background task and tells open consoles.
/// A failed batch leaves the row staged; startup retries it.
pub fn spawn(state: AppState, deletion: Deletion) {
    tokio::spawn(async move {
        let mut attempt = 0;
        loop {
            match finish(&state, deletion).await {
                Ok(()) => {
                    state.events.publish(domains(deletion));
                    return;
                }
                Err(message) if attempt < 2 => {
                    attempt += 1;
                    eprintln!("staged deletion failed (will retry): {deletion:?}: {message}");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
                Err(message) => {
                    eprintln!(
                        "staged deletion failed (resumes on next start): {deletion:?}: {message}"
                    );
                    return;
                }
            }
        }
    });
}

/// Finishes every removal an earlier process staged and did not complete. A
/// replica only mirrors its primary's stamps; the primary finishes them.
pub fn resume(state: AppState) {
    tokio::spawn(async move {
        if state.store.site_role().await == crate::replication::SiteRole::Replica {
            return;
        }
        let pending = match state.store.pending_deletions().await {
            Ok(pending) => pending,
            Err(message) => {
                eprintln!("staged deletion check failed: {message}");
                return;
            }
        };
        for deletion in pending {
            eprintln!("resuming staged deletion: {deletion:?}");
            spawn(state.clone(), deletion);
        }
    });
}
