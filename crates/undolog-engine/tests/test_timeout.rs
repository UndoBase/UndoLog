//! Integration tests for the approval timeout processor.
//!
//! These tests require `TEST_DATABASE_URL` environment variable to be set.
//! They test the full timeout processing logic with a real PostgreSQL database.

#![cfg(all(test, feature = "pg"))]

mod common;

use undolog_engine::EngineConfig;
use undolog_store::ApprovalStore;
use undolog_types::{
    approval::{ApprovalRequest, ApprovalState},
    ids::{EffectId, OrgId, SessionId},
};

// ── Test helpers ───────────────────────────────────────────────────────────

/// Helper: create a pending approval request that has already timed out.
async fn create_timed_out_approval(
    store: &ApprovalStore,
    org_id: &OrgId,
    session_id: &SessionId,
    auto_approve: bool,
) -> undolog_types::ids::ApprovalRequestId {
    let req = ApprovalRequest {
        approval_request_id: undolog_types::ids::ApprovalRequestId::from(uuid::Uuid::new_v4()),
        org_id: *org_id,
        session_id: *session_id,
        effect_id: EffectId::from(uuid::Uuid::new_v4()),
        tool_name: "test_tool".to_string(),
        irreversibility_reason: "Test irreversibility".to_string(),
        risk_tags: vec!["test".to_string()],
        estimated_impact: Some("Test impact".to_string()),
        proposed_args: serde_json::json!({"key": "value"}),
        agent_context: serde_json::json!({}),
        state: ApprovalState::Pending,
        timeout_at: chrono::Utc::now() - chrono::Duration::seconds(3600),
        auto_approve_on_timeout: auto_approve,
        resolved_at: None,
        resolved_by: None,
        approved_args: None,
        created_at: chrono::Utc::now(),
    };
    store.create(&req).await.expect("Failed to create approval request");
    req.approval_request_id
}

/// Helper: create a pending approval request that has NOT timed out yet.
async fn create_pending_approval(
    store: &ApprovalStore,
    org_id: &OrgId,
    session_id: &SessionId,
) -> undolog_types::ids::ApprovalRequestId {
    let req = ApprovalRequest {
        approval_request_id: undolog_types::ids::ApprovalRequestId::from(uuid::Uuid::new_v4()),
        org_id: *org_id,
        session_id: *session_id,
        effect_id: EffectId::from(uuid::Uuid::new_v4()),
        tool_name: "test_tool".to_string(),
        irreversibility_reason: "Test irreversibility".to_string(),
        risk_tags: vec!["test".to_string()],
        estimated_impact: Some("Test impact".to_string()),
        proposed_args: serde_json::json!({"key": "value"}),
        agent_context: serde_json::json!({}),
        state: ApprovalState::Pending,
        timeout_at: chrono::Utc::now() + chrono::Duration::hours(24),
        auto_approve_on_timeout: false,
        resolved_at: None,
        resolved_by: None,
        approved_args: None,
        created_at: chrono::Utc::now(),
    };
    store.create(&req).await.expect("Failed to create approval request");
    req.approval_request_id
}

// ── EngineConfig bridge test ───────────────────────────────────────────────

#[test]
fn test_engine_config_approval_timeout_config() {
    let config = EngineConfig {
        lock_max_attempts: 3,
        lock_retry_ms: 100,
        approval_timeout_secs: 7200,
        auto_approve_on_timeout: true,
        timeout_check_interval_secs: 30,
        cache_config: undolog_types::config::CacheConfig::default(),
        rate_limit_config: undolog_types::config::RateLimitConfig::default(),
    };

    let timeout_config = config.approval_timeout_config();
    assert_eq!(timeout_config.timeout_secs, 7200);
    assert!(timeout_config.auto_approve);
    assert_eq!(timeout_config.check_interval_secs, 30);
}

// ── Integration tests: timeout processing ──────────────────────────────────

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_approval_expires_after_configurable_duration() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let approval_id = create_timed_out_approval(&store, &org_id, &session_id, false).await;

    let count = store.process_timeouts(&org_id).await.expect("Failed to process timeouts");
    assert_eq!(count, 1);

    let req = store.get(&org_id, &approval_id).await.expect("Failed to get approval").unwrap();
    assert_eq!(req.state, ApprovalState::TimedOut);
    assert!(req.resolved_at.is_some());
    assert_eq!(req.resolved_by.as_deref(), Some("system:timeout"));
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_auto_approve_policy_transitions_to_auto_approved() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let approval_id = create_timed_out_approval(&store, &org_id, &session_id, true).await;

    let count = store.process_timeouts(&org_id).await.expect("Failed to process timeouts");
    assert_eq!(count, 1);

    let req = store.get(&org_id, &approval_id).await.expect("Failed to get approval").unwrap();
    assert_eq!(req.state, ApprovalState::AutoApproved);
    assert!(req.resolved_at.is_some());
    assert_eq!(req.resolved_by.as_deref(), Some("system:timeout"));
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_no_auto_approve_transitions_to_timed_out() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let approval_id = create_timed_out_approval(&store, &org_id, &session_id, false).await;

    let count = store.process_timeouts(&org_id).await.expect("Failed to process timeouts");
    assert_eq!(count, 1);

    let req = store.get(&org_id, &approval_id).await.expect("Failed to get approval").unwrap();
    assert_eq!(req.state, ApprovalState::TimedOut);
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_approval_events_recorded() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let approval_id1 = create_timed_out_approval(&store, &org_id, &session_id, false).await;
    let approval_id2 = create_timed_out_approval(&store, &org_id, &session_id, true).await;

    let count = store.process_timeouts(&org_id).await.expect("Failed to process timeouts");
    assert_eq!(count, 2);

    let events1: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT action::text, actor
        FROM undolog_approval_events
        WHERE approval_request_id = $1
        ORDER BY occurred_at ASC
        "#,
    )
    .bind(*approval_id1.as_uuid())
    .fetch_all(&pool)
    .await
    .expect("Failed to fetch events");
    assert_eq!(events1.len(), 1);
    assert_eq!(events1[0].0, "timeout");
    assert_eq!(events1[0].1, "system:timeout");

    let events2: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT action::text, actor
        FROM undolog_approval_events
        WHERE approval_request_id = $1
        ORDER BY occurred_at ASC
        "#,
    )
    .bind(*approval_id2.as_uuid())
    .fetch_all(&pool)
    .await
    .expect("Failed to fetch events");
    assert_eq!(events2.len(), 1);
    assert_eq!(events2[0].0, "timeout");
    assert_eq!(events2[0].1, "system:timeout");
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_pending_approvals_not_affected() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let timed_out_id = create_timed_out_approval(&store, &org_id, &session_id, false).await;
    let pending_id = create_pending_approval(&store, &org_id, &session_id).await;

    let count = store.process_timeouts(&org_id).await.expect("Failed to process timeouts");
    assert_eq!(count, 1);

    let timed_out_req = store.get(&org_id, &timed_out_id).await.unwrap().unwrap();
    assert_eq!(timed_out_req.state, ApprovalState::TimedOut);

    let pending_req = store.get(&org_id, &pending_id).await.unwrap().unwrap();
    assert_eq!(pending_req.state, ApprovalState::Pending);
    assert!(pending_req.resolved_at.is_none());
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_list_orgs_with_pending_approvals() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id1 = common::create_org(&pool).await;
    let org_id2 = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id1).await;

    create_pending_approval(&store, &org_id1, &session_id).await;

    let orgs = store.list_orgs_with_pending_approvals().await.unwrap();
    assert!(orgs.contains(&org_id1));
    assert!(!orgs.contains(&org_id2));
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_mixed_auto_approve_settings() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let id_auto = create_timed_out_approval(&store, &org_id, &session_id, true).await;
    let id_no_auto = create_timed_out_approval(&store, &org_id, &session_id, false).await;

    let count = store.process_timeouts(&org_id).await.expect("Failed to process timeouts");
    assert_eq!(count, 2);

    let req_auto = store.get(&org_id, &id_auto).await.unwrap().unwrap();
    assert_eq!(req_auto.state, ApprovalState::AutoApproved);

    let req_no_auto = store.get(&org_id, &id_no_auto).await.unwrap().unwrap();
    assert_eq!(req_no_auto.state, ApprovalState::TimedOut);
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn test_process_timeouts_idempotent() {
    let pool = common::pool().await;
    let store = ApprovalStore::new(pool.clone());
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;

    let approval_id = create_timed_out_approval(&store, &org_id, &session_id, false).await;

    let count1 = store.process_timeouts(&org_id).await.unwrap();
    assert_eq!(count1, 1);

    let count2 = store.process_timeouts(&org_id).await.unwrap();
    assert_eq!(count2, 0);

    let event_count: (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint
        FROM undolog_approval_events
        WHERE approval_request_id = $1
        "#,
    )
    .bind(*approval_id.as_uuid())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(event_count.0, 1);
}
