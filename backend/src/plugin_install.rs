//! The console's plugin installation as a background job. `POST
//! /plugins/install` reads and unpacks the package — a malformed package is
//! still refused at once — and answers `202` with the job; validating the
//! module, the `plugin.migrate` hook of an enabled replacement, storing the
//! record and reloading the runtime run off the request.
//!
//! There is no cancellation: a WASM migration cannot be interrupted safely,
//! and a half-stored plugin is worse than a finished one. A failed migration
//! stores nothing — the record is inserted only after the migration
//! succeeded, so the previously installed version stays active.

use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::{plugin::Package, server::AppState, store::PluginRecord};

/// The plugin installation job as the console follows it.
#[derive(Debug, Clone, Serialize)]
pub struct PluginInstallSnapshot {
    pub started_at: String,
    pub plugin_id: String,
    pub version: String,
    /// The version the package replaces; `null` for a fresh install.
    pub from_version: Option<String>,
    /// `validating`, `migrating`, `storing`, `reloading`, `done` or `failed`.
    pub phase: &'static str,
    /// Why nothing was stored, when the job ended failed.
    pub error: Option<String>,
}

#[derive(Default)]
struct Progress {
    phase: &'static str,
    outcome: Option<Result<(), String>>,
}

pub struct PluginInstallJob {
    plugin_id: String,
    version: String,
    from_version: Option<String>,
    started_at: String,
    progress: Mutex<Progress>,
}

impl PluginInstallJob {
    pub fn snapshot(&self) -> PluginInstallSnapshot {
        let progress = self.progress.lock().unwrap();
        PluginInstallSnapshot {
            started_at: self.started_at.clone(),
            plugin_id: self.plugin_id.clone(),
            version: self.version.clone(),
            from_version: self.from_version.clone(),
            phase: progress.phase,
            error: progress
                .outcome
                .as_ref()
                .and_then(|outcome| outcome.clone().err()),
        }
    }

    fn set_phase(&self, phase: &'static str) {
        self.progress.lock().unwrap().phase = phase;
    }

    fn end(&self, phase: &'static str, outcome: Result<(), String>) {
        let mut progress = self.progress.lock().unwrap();
        progress.phase = phase;
        progress.outcome = Some(outcome);
    }
}

/// The plugin installation started last in this process, running or
/// finished. Progress lives here only — the stored record is the outcome.
#[derive(Clone, Default)]
pub struct PluginInstallJobs(Arc<Mutex<Option<Arc<PluginInstallJob>>>>);

impl PluginInstallJobs {
    fn set(&self, job: Arc<PluginInstallJob>) {
        *self.0.lock().unwrap() = Some(job);
    }

    /// The installation started last in this process, if any.
    pub fn get(&self) -> Option<Arc<PluginInstallJob>> {
        self.0.lock().unwrap().clone()
    }
}

/// The record an install stores: an upgrade keeps the installed plugin's
/// config and enabled state; a fresh install starts disabled. The one
/// refusal is a downgrade.
fn install_record(
    existing: Option<PluginRecord>,
    parsed: &Package,
) -> Result<(PluginRecord, bool), String> {
    let mut ui_bundle = serde_json::Map::new();
    for (path, bytes) in &parsed.ui {
        use base64::Engine;
        ui_bundle.insert(
            path.clone(),
            serde_json::json!(base64::engine::general_purpose::STANDARD.encode(bytes)),
        );
    }
    let now = chrono::Utc::now().to_rfc3339();
    let Some(mut record) = existing else {
        return Ok((
            PluginRecord {
                id: parsed.manifest.id.clone(),
                name: parsed.manifest.name.clone(),
                version: parsed.manifest.version.clone(),
                enabled: false,
                status: "disabled".into(),
                manifest: parsed.manifest.clone(),
                config: serde_json::json!({}),
                wasm: parsed.wasm.clone(),
                ui_bundle: serde_json::Value::Object(ui_bundle),
                sha256: parsed.sha256.clone(),
                installed_at: now.clone(),
                updated_at: now,
            },
            false,
        ));
    };
    let old = semver::Version::parse(&record.version).ok();
    let new = semver::Version::parse(&parsed.manifest.version).ok();
    if let (Some(old), Some(new)) = (old, new)
        && new < old
    {
        return Err("downgrade not allowed".into());
    }
    record.name = parsed.manifest.name.clone();
    record.version = parsed.manifest.version.clone();
    record.manifest = parsed.manifest.clone();
    record.wasm = parsed.wasm.clone();
    record.ui_bundle = serde_json::Value::Object(ui_bundle);
    record.sha256 = parsed.sha256.clone();
    record.updated_at = now;
    record.status = if record.enabled {
        "enabled"
    } else {
        "disabled"
    }
    .into();
    Ok((record, true))
}

/// Starts the installation of the unpacked package and returns at once. The
/// job publishes `plugins` when it stored the plugin: the install request
/// already answered `202` before anything existed, so this later publish is
/// the one other consoles need.
pub fn start_install(
    state: &AppState,
    parsed: Package,
    existing: Option<PluginRecord>,
) -> Result<Arc<PluginInstallJob>, String> {
    let previous_version = existing.as_ref().map(|record| record.version.clone());
    let (record, replace) = install_record(existing, &parsed)?;
    let job = Arc::new(PluginInstallJob {
        plugin_id: parsed.manifest.id.clone(),
        version: parsed.manifest.version.clone(),
        from_version: previous_version.clone(),
        started_at: chrono::Utc::now().to_rfc3339(),
        progress: Progress {
            phase: "validating",
            ..Default::default()
        }
        .into(),
    });
    state.plugin_install_jobs.set(job.clone());
    let (task_state, task_job) = (state.clone(), job.clone());
    let activity = state.maintenance().track();
    tokio::spawn(async move {
        let _activity = activity;
        let outcome = run(
            &task_state,
            &task_job,
            &parsed.wasm,
            &record,
            replace,
            previous_version.as_deref(),
        )
        .await;
        let done = outcome.is_ok();
        task_job.end(if done { "done" } else { "failed" }, outcome);
        if done {
            // Plugins are mirrored to replicas: they learn of the newer
            // configuration here, since the install request's own bump
            // happened before the plugin existed.
            if let Err(error) = task_state.store.bump_config_version().await {
                eprintln!("config version bump failed: {error}");
            }
            task_state.events.publish(&["plugins"]);
        }
    });
    Ok(job)
}

async fn run(
    state: &AppState,
    job: &PluginInstallJob,
    wasm: &[u8],
    record: &PluginRecord,
    replace: bool,
    previous_version: Option<&str>,
) -> Result<(), String> {
    job.set_phase("validating");
    state.plugins.read().await.validate_module(wasm)?;
    // The migration runs the NEW module against the installed record before
    // anything is stored: when it fails, the previous version stays active.
    if replace && record.enabled {
        job.set_phase("migrating");
        let runtime = state.plugins.read().await;
        let selection = crate::plugin::host_http_client(state).await;
        runtime
            .invoke_module(
                &state.store,
                &state.keys,
                &selection.client,
                record,
                wasm,
                "plugin.migrate",
                serde_json::json!({"from_version": previous_version.unwrap_or_default()}),
                None,
            )
            .await
            .map_err(|message| format!("plugin migration failed: {message}"))?;
    }
    job.set_phase("storing");
    state.store.insert_plugin(record, replace).await?;
    job.set_phase("reloading");
    state.plugins.write().await.reload(&state.store).await
}
