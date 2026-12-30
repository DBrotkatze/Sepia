use axum::{Router, http::StatusCode, routing::get};
use sepia_gateway::{
    NewProvider, Provider, ProviderProtocol, Store, provider_monitor::check_provider,
    proxy::ProxyHealth, server::AppState, store::ProviderMonitor,
};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

#[tokio::test]
async fn provider_monitor_history_keeps_latest_checks_for_enabled_monitors() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&directory.path().join("provider-monitor.db"))
        .await
        .unwrap();
    let provider = store
        .create_provider_without_keys(NewProvider {
            name: "Monitored".into(),
            protocol: ProviderProtocol::OpenAI,
            endpoint: "http://127.0.0.1:9000".into(),
            models: vec!["model".into()],
            plugin_id: None,
            mode: "single".into(),
            rewrite: Default::default(),
        })
        .await
        .unwrap();
    store
        .update_provider_monitor(provider.id, true, 60, 10, 1, 1)
        .await
        .unwrap();

    store
        .record_provider_monitor_check(provider.id, true, Some(120), None)
        .await
        .unwrap();
    store
        .record_provider_monitor_check(provider.id, false, Some(900), Some("upstream unavailable"))
        .await
        .unwrap();

    let history = store.provider_monitor_history(1).await.unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].provider_id, provider.id);
    assert_eq!(history[0].status, "offline");
    assert_eq!(history[0].latency_ms, Some(900));
    assert_eq!(history[0].error, "upstream unavailable");
}

#[tokio::test]
async fn provider_monitor_history_endpoint_requires_session_and_returns_checks() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&directory.path().join("provider-monitor-api.db"))
        .await
        .unwrap();
    let provider = store
        .create_provider_without_keys(NewProvider {
            name: "Monitored API".into(),
            protocol: ProviderProtocol::OpenAI,
            endpoint: "http://127.0.0.1:9000".into(),
            models: vec!["model".into()],
            plugin_id: None,
            mode: "single".into(),
            rewrite: Default::default(),
        })
        .await
        .unwrap();
    store
        .update_provider_monitor(provider.id, true, 60, 10, 1, 1)
        .await
        .unwrap();
    store
        .record_provider_monitor_check(provider.id, true, Some(42), None)
        .await
        .unwrap();

    let state = sepia_gateway::server::AppState::for_testing(store).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(
        axum::serve(
            listener,
            sepia_gateway::server::app(state)
                .into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .into_future(),
    );
    let client = reqwest::Client::new();
    let url = |path: &str| format!("http://{address}{path}");
    let denied = client
        .get(url("/api/v1/providers/monitor/history"))
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), 401);

    let initialized = client
        .post(url("/api/v1/auth/bootstrap"))
        .json(&serde_json::json!({
            "username": "admin",
            "password": "monitor-password",
            "token": "test"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(initialized.status(), 200);
    let login = client
        .post(url("/api/v1/auth/login"))
        .json(&serde_json::json!({
            "username": "admin",
            "password": "monitor-password"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(login.status(), 200);
    let cookie = login
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let response = client
        .get(url("/api/v1/providers/monitor/history?limit=1"))
        .header("cookie", cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body = response.json::<Value>().await.unwrap();
    assert_eq!(body["checks"][0]["provider_id"], provider.id);
    assert_eq!(body["checks"][0]["status"], "online");
    assert_eq!(body["checks"][0]["latency_ms"], 42);
}

#[tokio::test]
async fn monitor_checks_the_base_address_instead_of_the_version_path() {
    let hits = Arc::new(Mutex::new(Vec::<String>::new()));
    let recorded = Arc::clone(&hits);
    let router = Router::new().route(
        "/",
        get(move || {
            let recorded = Arc::clone(&recorded);
            async move {
                recorded.lock().unwrap().push("/".to_string());
                "console"
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(axum::serve(listener, router).into_future());

    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&directory.path().join("monitor-base.db"))
        .await
        .unwrap();
    let provider = store
        .create_provider_without_keys(NewProvider {
            name: "Versioned base".into(),
            protocol: ProviderProtocol::OpenAI,
            endpoint: format!("http://{address}/v1"),
            models: vec!["model".into()],
            plugin_id: None,
            mode: "single".into(),
            rewrite: Default::default(),
        })
        .await
        .unwrap();
    let monitor = store
        .update_provider_monitor(provider.id, true, 5, 10, 1, 1)
        .await
        .unwrap();

    let state = sepia_gateway::server::AppState::for_testing(store).await;
    let changed =
        sepia_gateway::provider_monitor::check_provider(&state, provider.clone(), monitor, 10, &[])
            .await
            .unwrap();
    assert!(changed);

    assert_eq!(&*hits.lock().unwrap(), &["/".to_string()]);
    let history = state.store.provider_monitor_history(1).await.unwrap();
    assert_eq!(history[0].status, "online");
    assert_eq!(history[0].error, "");
    let monitor = state.store.provider_monitor(provider.id).await.unwrap();
    assert_eq!(monitor.status, "online");
    assert!(monitor.last_checked_at.is_some());
}

struct MonitorFixture {
    state: AppState,
    provider: Provider,
    pool_id: i64,
    entry_id: i64,
    _directory: tempfile::TempDir,
}

impl MonitorFixture {
    async fn new(router: Router) -> Self {
        // The same listener can answer both absolute-form proxy requests and
        // origin-form requests when the pool falls back to a direct connection.
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(axum::serve(listener, router).into_future());

        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&directory.path().join("monitor.db"))
            .await
            .unwrap();
        store
            .set_setting("proxy_pool_enabled", &Value::Bool(true))
            .await
            .unwrap();
        let pool = store.create_proxy_pool("monitor", 2, 60).await.unwrap();
        let mut provider = store
            .create_provider_without_keys(NewProvider {
                name: "monitored".into(),
                protocol: ProviderProtocol::OpenAI,
                endpoint: format!("http://{address}"),
                models: vec!["model".into()],
                plugin_id: None,
                mode: "single".into(),
                rewrite: Default::default(),
            })
            .await
            .unwrap();
        provider.proxy_pool_id = Some(pool.id);
        store
            .update_provider_monitor(provider.id, true, 5, 10, 1, 1)
            .await
            .unwrap();

        let state = AppState::for_testing(store).await;
        let entry = state
            .store
            .add_proxy_entry(
                pool.id,
                "http",
                "127.0.0.1",
                i64::from(address.port()),
                "",
                None,
                &state.keys,
            )
            .await
            .unwrap();
        state
            .store
            .record_proxy_outcome(
                entry.id,
                false,
                5,
                "previous failure",
                pool.fail_threshold,
                pool.cooldown_seconds,
            )
            .await
            .unwrap();
        Self {
            state,
            provider,
            pool_id: pool.id,
            entry_id: entry.id,
            _directory: directory,
        }
    }

    async fn with_responses(statuses: &[StatusCode]) -> Self {
        let mut router = Router::new();
        for (index, &status) in statuses.iter().enumerate() {
            router = router.route(
                &format!("/probe-{index}"),
                get(move || async move { status }),
            );
        }
        let fixture = Self::new(router).await;
        let endpoints = (0..statuses.len())
            .map(|index| format!("{}/probe-{index}", fixture.provider.endpoint))
            .collect::<Vec<_>>();
        fixture
            .state
            .store
            .sync_provider_endpoints(fixture.provider.id, &endpoints)
            .await
            .unwrap();
        fixture
    }

    async fn monitor(&self) -> ProviderMonitor {
        self.state
            .store
            .provider_monitor(self.provider.id)
            .await
            .unwrap()
    }

    async fn check(&self, exempt_codes: &[u16]) -> bool {
        check_provider(
            &self.state,
            self.provider.clone(),
            self.monitor().await,
            1,
            exempt_codes,
        )
        .await
        .unwrap()
    }

    async fn health(&self) -> ProxyHealth {
        self.state
            .store
            .proxy_health(self.pool_id)
            .await
            .unwrap()
            .remove(&self.entry_id)
            .unwrap()
    }
}

#[tokio::test]
async fn connected_proxy_timeout_only_counts_against_provider() {
    use std::sync::atomic::{AtomicBool, Ordering};

    let forwarded = Arc::new(AtomicBool::new(false));
    let observed = forwarded.clone();
    let fixture = MonitorFixture::new(Router::new().fallback(move |uri: axum::http::Uri| {
        observed.store(uri.authority().is_some(), Ordering::SeqCst);
        async { tokio::time::sleep(std::time::Duration::from_secs(5)).await }
    }))
    .await;

    assert!(fixture.check(&[]).await);
    assert!(forwarded.load(Ordering::SeqCst));
    let health = fixture.health().await;
    assert_eq!(health.consecutive_failures, 1);
    assert!(health.cooldown_until.is_none());
    assert_eq!(health.last_error, "previous failure");
    let monitor = fixture.monitor().await;
    assert_eq!(monitor.status, "offline");
    assert_eq!(monitor.consecutive_failures, 1);
}

#[tokio::test]
async fn rejected_proxy_connect_handshake_still_counts_against_proxy() {
    let fixture =
        MonitorFixture::new(Router::new().fallback(|| async { StatusCode::FORBIDDEN })).await;
    let endpoint = fixture.provider.endpoint.replacen("http:", "https:", 1);
    fixture
        .state
        .store
        .sync_provider_endpoints(fixture.provider.id, &[endpoint])
        .await
        .unwrap();

    fixture.check(&[]).await;
    let health = fixture.health().await;
    assert_eq!(health.consecutive_failures, 2);
    assert!(health.cooldown_until.is_some());
}

#[tokio::test]
async fn proxied_407_cools_proxy_and_skips_provider_even_when_exempt() {
    let fixture =
        MonitorFixture::with_responses(&[StatusCode::PROXY_AUTHENTICATION_REQUIRED]).await;

    assert!(!fixture.check(&[407]).await);
    let health = fixture.health().await;
    assert_eq!(health.consecutive_failures, 2);
    assert!(health.cooldown_until.is_some());
    assert!(health.last_error.contains("407"));
    let monitor = fixture.monitor().await;
    assert_eq!(monitor.status, "unknown");
    assert_eq!(monitor.consecutive_failures, 0);
    assert_eq!(monitor.consecutive_successes, 0);
    assert!(monitor.last_checked_at.is_none());
    assert!(
        fixture
            .state
            .store
            .provider_monitor_history(1)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn direct_407_obeys_provider_status_exemptions() {
    let mut fixture =
        MonitorFixture::with_responses(&[StatusCode::PROXY_AUTHENTICATION_REQUIRED]).await;
    fixture.provider.proxy_pool_id = None;

    assert!(fixture.check(&[]).await);
    let monitor = fixture.monitor().await;
    assert_eq!(monitor.status, "offline");
    assert!(monitor.last_error.contains("407"));
    assert!(fixture.check(&[407]).await);
    assert_eq!(fixture.monitor().await.status, "online");
    assert_eq!(fixture.health().await.consecutive_failures, 1);
}

#[tokio::test]
async fn proxied_503_and_200_clear_proxy_failures_and_set_provider_status() {
    for (response, expected) in [
        (StatusCode::SERVICE_UNAVAILABLE, "offline"),
        (StatusCode::OK, "online"),
    ] {
        let fixture = MonitorFixture::with_responses(&[response]).await;

        assert!(fixture.check(&[]).await);
        let health = fixture.health().await;
        assert_eq!(health.consecutive_failures, 0);
        assert!(health.cooldown_until.is_none());
        assert_eq!(fixture.monitor().await.status, expected);
    }
}

#[tokio::test]
async fn proxy_407_continues_to_next_provider_address_after_cooldown() {
    let fixture = MonitorFixture::with_responses(&[
        StatusCode::PROXY_AUTHENTICATION_REQUIRED,
        StatusCode::OK,
    ])
    .await;

    assert!(fixture.check(&[]).await);
    assert!(fixture.health().await.cooldown_until.is_some());
    let monitor = fixture.monitor().await;
    assert_eq!(monitor.status, "online");
    assert_eq!(monitor.consecutive_successes, 1);
}

#[tokio::test]
async fn trailing_proxy_407_preserves_earlier_provider_failure() {
    let fixture = MonitorFixture::with_responses(&[
        StatusCode::SERVICE_UNAVAILABLE,
        StatusCode::PROXY_AUTHENTICATION_REQUIRED,
    ])
    .await;

    assert!(fixture.check(&[]).await);
    let monitor = fixture.monitor().await;
    assert_eq!(monitor.status, "offline");
    assert!(monitor.last_error.contains("503"));
    let health = fixture.health().await;
    assert_eq!(health.consecutive_failures, 1);
    assert!(health.last_error.contains("407"));
}
