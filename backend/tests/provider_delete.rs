use reqwest::Client;
use sepia_gateway::{
    KeyStore, NewProvider, ProviderProtocol, Store,
    server::{AppState, app},
};
use serde_json::{Value, json};
use tokio::net::TcpListener;

async fn login(client: &Client, base: &str, username: &str) -> String {
    let response = client
        .post(format!("{base}/api/v1/auth/login"))
        .json(&json!({"username":username,"password":"test-password"}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn permanent_provider_delete_cleans_configuration_and_preserves_history() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("delete.db");
    let store = Store::connect(&path).await.unwrap();
    let state = AppState::for_testing(store.clone()).await;
    let snapshots = state.snapshots.clone();
    let events = state.events.clone();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(
        axum::serve(
            listener,
            app(state.clone()).into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .into_future(),
    );
    let client = Client::new();
    let bootstrap = client
        .post(format!("{base}/api/v1/auth/bootstrap"))
        .json(&json!({"username":"admin","password":"test-password","token":"test"}))
        .send()
        .await
        .unwrap();
    assert_eq!(bootstrap.status(), 200);
    let admin = login(&client, &base, "admin").await;
    for role in ["editor", "viewer"] {
        let created = client
            .post(format!("{base}/api/v1/users"))
            .header("cookie", &admin)
            .json(&json!({"username":role,"password":"test-password","role":role}))
            .send()
            .await
            .unwrap();
        assert_eq!(created.status(), 200);
    }
    let mut ids = Vec::new();
    for name in ["Delete me", "Keep me"] {
        let response = client
            .post(format!("{base}/api/v1/providers"))
            .header("cookie", &admin)
            .json(&json!({"name":name,"protocol":"openai","mode":"unified","endpoint":"http://127.0.0.1:9","secret":"first",
            "models":["m"],"endpoints":[
                {"endpoint":"http://127.0.0.1:9","secrets":["first"]},
                {"endpoint":"http://127.0.0.1:10","secrets":["second"]}
            ]}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        ids.push(
            response.json::<Value>().await.unwrap()["id"]
                .as_i64()
                .unwrap(),
        );
    }
    let (deleted, kept) = (ids[0], ids[1]);
    for (slug, candidates) in [
        ("mixed", json!([[deleted, "m"], [kept, "m"]])),
        ("only-deleted", json!([[deleted, "m"]])),
        ("unrelated", json!([[kept, "m"]])),
    ] {
        let response = client
            .post(format!("{base}/api/v1/routes"))
            .header("cookie", &admin)
            .json(&json!({"slug":slug,"name":slug,"description":"","patterns":[slug],"candidates":candidates}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
    }
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    sqlx::query("INSERT INTO routes (slug, patterns, position) VALUES ('already-empty', '[]', 99)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO requests (id, protocol, model, status, input_tokens, output_tokens, cost_micros, created_at) VALUES ('history', 'openai', 'm', 'success', 12, 7, 123, '2026-12-09T00:00:00+00:00')")
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO attempts (request_id, provider_id, model, status, input_tokens, output_tokens, latency_ms, created_at) VALUES ('history', ?, 'm', 'success', 12, 7, 42, '2026-12-09T00:00:00+00:00')")
        .bind(deleted).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO request_bodies (request_id, request_body, response_body, created_at) VALUES ('history', 'request', 'response', '2026-12-09T00:00:00+00:00')")
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO client_keys (id, token_hash, name, models, token_limit, max_amount_micros, rpm, tpm) VALUES (99, 'task-key-hash', 'task key', '[\"m\"]', 0, 0, 0, 0)")
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO auxiliary_tasks (task_id, client_key_id, provider_id, kind, model, created_at) VALUES ('video-task', 99, ?, 'video', 'm', '2026-12-09T00:00:00+00:00')")
        .bind(deleted).execute(&pool).await.unwrap();
    store
        .set_client_policy(
            99,
            &sepia_gateway::policy::ClientPolicy {
                excluded_providers: vec![deleted, kept],
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let endpoint = format!("{base}/api/v1/providers/{deleted}");
    assert_eq!(client.delete(&endpoint).send().await.unwrap().status(), 401);
    let viewer = login(&client, &base, "viewer").await;
    assert_eq!(
        client
            .delete(&endpoint)
            .header("cookie", &viewer)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert!(store.provider(deleted).await.is_ok());

    // The removal is staged and finished on a background task (issue #23):
    // the channel disappears at once, its history reference is detached in
    // batches and the row goes last. A failure at that last step leaves it
    // staged (hidden, unusable) rather than half-deleted configuration.
    sqlx::query("CREATE TRIGGER reject_provider_delete BEFORE DELETE ON providers BEGIN SELECT RAISE(ABORT, 'blocked'); END")
        .execute(&pool).await.unwrap();
    let staged = client
        .delete(&endpoint)
        .header("cookie", &admin)
        .send()
        .await
        .unwrap();
    assert_eq!(staged.status(), 200);
    assert!(
        store.provider(deleted).await.is_err(),
        "a staged channel is not listed"
    );
    let staged_row: Option<String> =
        sqlx::query_scalar("SELECT deleting_at FROM providers WHERE id = ?")
            .bind(deleted)
            .fetch_optional(&pool)
            .await
            .unwrap();
    assert!(staged_row.is_some_and(|at| !at.is_empty()));
    assert_eq!(
        store.client_policy(99).await.unwrap().excluded_providers,
        [kept]
    );
    // Nothing refers to the channel any more, yet the row survives the
    // refused delete.
    sepia_gateway::deletion::finish(&state, sepia_gateway::store::Deletion::Provider(deleted))
        .await
        .unwrap_err();
    assert_eq!(
        store.attempts("history").await.unwrap()[0].provider_id,
        None
    );
    // A repeated removal of a staged channel answers the same success and
    // publishes the same hint.
    let mut receiver = events.subscribe();
    let editor = login(&client, &base, "editor").await;
    let response = client
        .delete(&endpoint)
        .header("cookie", &editor)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let domains = tokio::time::timeout(std::time::Duration::from_secs(1), receiver.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(domains, ["providers", "routes", "keys"]);
    // Once the cause is gone the background task finishes the removal.
    sqlx::query("DROP TRIGGER reject_provider_delete")
        .execute(&pool)
        .await
        .unwrap();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM providers WHERE id = ?")
            .bind(deleted)
            .fetch_one(&pool)
            .await
            .unwrap();
        if left == 0 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the staged removal did not finish"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(
        store.client_policy(99).await.unwrap().excluded_providers,
        [kept]
    );
    assert!(store.provider(deleted).await.is_err());
    assert!(store.provider(kept).await.is_ok());
    for table in [
        "provider_keys",
        "provider_models",
        "provider_endpoints",
        "route_candidates",
        "auxiliary_tasks",
    ] {
        let count: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM {table} WHERE provider_id = ?"
        ))
        .bind(deleted)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(count, 0, "{table} still refers to the removed provider");
    }
    let routes = store.routes().await.unwrap();
    assert_eq!(routes.len(), 3);
    assert_eq!(
        routes
            .iter()
            .find(|r| r.slug == "mixed")
            .unwrap()
            .candidates,
        [(kept, "m".into())]
    );
    assert!(routes.iter().any(|r| r.slug == "already-empty"));
    assert!(routes.iter().any(|r| r.slug == "unrelated"));
    let snapshot = snapshots.get();
    assert!(!snapshot.providers.iter().any(|p| p.id == deleted));
    assert!(!snapshot.routes.iter().any(|r| r.slug == "only-deleted"));
    assert_eq!(
        snapshot
            .routes
            .iter()
            .find(|r| r.slug == "mixed")
            .unwrap()
            .candidates,
        [(kept, "m".into())]
    );
    let history = store.requests().await.unwrap();
    assert_eq!(
        (
            history[0].input_tokens,
            history[0].output_tokens,
            history[0].cost_micros
        ),
        (12, 7, 123)
    );
    let attempts = store.attempts("history").await.unwrap();
    assert_eq!(attempts.len(), 1);
    assert_eq!(attempts[0].provider_id, None);
    assert_eq!(attempts[0].model, "m");
    // Clearing provider_id moves the history into the NULL "(deleted provider)"
    // group instead of dropping it from the provider dimension.
    let usage = store
        .usage_for("all", "provider", None, None, None)
        .await
        .unwrap();
    let groups = usage["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 1, "{usage}");
    assert!(groups[0]["provider_id"].is_null(), "{usage}");
    assert_eq!(groups[0]["provider"], "(deleted provider)");
    assert_eq!(groups[0]["requests"], 1);
    assert_eq!(groups[0]["input_tokens"], 12);
    assert_eq!(groups[0]["output_tokens"], 7);
    assert_eq!(groups[0]["cost_micros"], 123);
    let series = store
        .usage_series("all", "provider", None, None, None)
        .await
        .unwrap();
    let rows = series["series"].as_array().unwrap();
    assert!(!rows.is_empty(), "{series}");
    assert!(
        rows.iter()
            .all(|row| row["provider_id"].is_null() && row["provider"] == "(deleted provider)"),
        "{series}"
    );
    assert_eq!(
        rows.iter()
            .map(|row| row["requests"].as_i64().unwrap())
            .sum::<i64>(),
        1
    );
    assert_eq!(
        rows.iter()
            .map(|row| row["cost_micros"].as_i64().unwrap())
            .sum::<i64>(),
        123
    );
    let analytics = store.analytics_for("all", None, None, None).await.unwrap();
    let health = analytics["by_provider"].as_array().unwrap();
    assert_eq!(health.len(), 1, "{analytics}");
    assert!(health[0]["provider_id"].is_null(), "{analytics}");
    assert_eq!(health[0]["attempts"], 1);
    assert_eq!(health[0]["successful_attempts"], 1);
    assert_eq!(
        store
            .usage_for("all", "model", None, None, None)
            .await
            .unwrap()["groups"][0]["model"],
        "m"
    );
    assert_eq!(
        store.request_bodies("history").await.unwrap(),
        Some(("request".into(), Some("response".into())))
    );
    assert_eq!(
        client
            .delete(&endpoint)
            .header("cookie", &admin)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let response = client
        .delete(format!("{base}/api/v1/providers/{kept}"))
        .header("cookie", &admin)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert!(store.providers().await.unwrap().is_empty());
    assert_eq!(
        store.routes().await.unwrap().len(),
        1,
        "only the unrelated empty route survives"
    );
    server.abort();
    pool.close().await;
}

#[tokio::test]
async fn provider_delete_preserves_ended_realtime_sessions_and_events() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("realtime.db");
    let store = Store::connect(&path).await.unwrap();
    let pool = sqlx::SqlitePool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    // Realtime requests can have session history without any attempts.
    sqlx::raw_sql(
        "INSERT INTO providers (id, name, protocol, endpoint) VALUES
           (1, 'removed', 'openai', 'http://127.0.0.1:9'),
           (2, 'kept', 'openai', 'http://127.0.0.1:10');
         INSERT INTO requests (id, protocol, model, status, created_at) VALUES
           ('r1', 'openai', 'm', 'success', '2026-12-09T00:00:00Z'),
           ('r2', 'openai', 'm', 'success', '2026-12-09T00:00:00Z');
         INSERT INTO realtime_sessions
           (id, request_id, transport, protocol, model, provider_id, status, started_at, ended_at) VALUES
           ('s1', 'r1', 'websocket', 'generic', 'm', 1, 'success', '2026-12-09T00:00:00Z', '2026-12-09T00:00:01Z'),
           ('s2', 'r2', 'websocket', 'generic', 'm', 2, 'success', '2026-12-09T00:00:00Z', '2026-12-09T00:00:01Z');
         INSERT INTO realtime_events (session_id, sequence, direction, frame_type, event_type, created_at) VALUES
           ('s1', 1, 'client_to_upstream', 'text', 'response.create', '2026-12-09T00:00:00Z'),
           ('s1', 2, 'upstream_to_client', 'text', 'response.done', '2026-12-09T00:00:01Z');",
    )
    .execute(&pool)
    .await
    .unwrap();

    let state = AppState::for_testing(store.clone()).await;
    assert!(store.begin_delete_provider(1).await.unwrap());
    sepia_gateway::deletion::finish(&state, sepia_gateway::store::Deletion::Provider(1))
        .await
        .unwrap();

    assert!(store.pending_deletions().await.unwrap().is_empty());
    let providers: Vec<i64> = sqlx::query_scalar("SELECT id FROM providers")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(providers, [2]);
    let sessions: Vec<(String, Option<i64>)> = sqlx::query_as(
        "SELECT id, provider_id FROM realtime_sessions
         WHERE status = 'success' AND ended_at IS NOT NULL ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(sessions, [("s1".into(), None), ("s2".into(), Some(2))]);
    let events: Vec<(i64, String)> = sqlx::query_as(
        "SELECT sequence, event_type FROM realtime_events WHERE session_id = 's1' ORDER BY sequence",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        events,
        [(1, "response.create".into()), (2, "response.done".into())]
    );
}

/// A staged removal frees the channel's name and its channel group at once:
/// the staged row is hidden from every list, so nothing the operator can see
/// still holds them.
#[tokio::test]
async fn a_staged_removal_frees_the_channel_name_and_its_group_at_once() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&directory.path().join("staged.db"))
        .await
        .unwrap();
    let keys = KeyStore::testing();
    let channel = |name: &str| NewProvider {
        name: name.into(),
        protocol: ProviderProtocol::OpenAI,
        endpoint: "http://127.0.0.1:9/v1".into(),
        models: vec!["m".into()],
        plugin_id: None,
        mode: "single".into(),
        rewrite: Default::default(),
    };
    let removed = store
        .create_provider(channel("Reuse me"), "secret", &[], &keys)
        .await
        .unwrap();
    store
        .set_group("contractors", "Contractors", "")
        .await
        .unwrap();
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect(&format!(
            "sqlite://{}",
            directory.path().join("staged.db").display()
        ))
        .await
        .unwrap();
    sqlx::query("UPDATE providers SET group_id = 'contractors' WHERE id = ?")
        .bind(removed.id)
        .execute(&pool)
        .await
        .unwrap();

    assert!(store.begin_delete_provider(removed.id).await.unwrap());
    assert!(store.providers().await.unwrap().is_empty());
    // Staged, the row no longer holds the name or the group.
    let recreated = store
        .create_provider(channel("Reuse me"), "secret-2", &[], &keys)
        .await
        .unwrap();
    assert_ne!(recreated.id, removed.id);
    store.delete_channel_group("contractors").await.unwrap();

    // The staged removal still finishes, and only it.
    store.detach_provider(removed.id).await.unwrap();
    assert!(store.finish_delete_provider(removed.id).await.unwrap());
    let left = store.providers().await.unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].id, recreated.id);
    pool.close().await;
}
