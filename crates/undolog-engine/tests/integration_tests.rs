//! Integration tests for undolog-engine.
//!
//! These tests require `TEST_DATABASE_URL` environment variable to be set.
//! They test the full tier routing logic with a real PostgreSQL database.

#![cfg(all(test, feature = "pg"))]

mod common;

use serde_json::json;
use sqlx::PgPool;
use undolog_engine::{EffectEngine, EngineConfig, InterceptOutcome};
use undolog_types::{
    effect::{ToolCall, ToolResult},
    ids::{EffectId, OrgId, SessionId, ToolId},
    tier::{CompensationDescriptor, ToolTier},
};

// ── Test helpers ───────────────────────────────────────────────────────────

/// One organization, one session, and an engine with a tool in every tier.
struct Fixture {
    pool: PgPool,
    engine: EffectEngine,
    org_id: OrgId,
    session_id: SessionId,
}

async fn setup() -> Fixture {
    let pool = common::pool().await;
    let org_id = common::create_org(&pool).await;
    let session_id = common::create_session(&pool, &org_id).await;
    let compensation = CompensationDescriptor::new("cancel_payment", json!({"amount": 100}));
    let tools = [
        ("read_web", ToolTier::Safe),
        ("charge_card", ToolTier::Compensable { compensation }),
        (
            "delete_database",
            ToolTier::Irreversible { reason: "Permanently deletes all data".to_string() },
        ),
    ];
    let engine = common::engine_with_tools(&pool, &org_id, &tools, EngineConfig::default()).await;
    Fixture { pool, engine, org_id, session_id }
}

impl Fixture {
    fn call(&self, tool_name: &str) -> ToolCall {
        ToolCall {
            org_id: self.org_id,
            session_id: self.session_id,
            tool_id: Some(ToolId::new()),
            tool_name: tool_name.to_string(),
            tool_version: "1.0.0".to_string(),
            tier: ToolTier::Safe,
            step_index: 1,
            args: json!({"key": "value"}),
            intercepted_at: chrono::Utc::now(),
        }
    }

    async fn execute(&self, tool_name: &str) -> EffectId {
        match self.engine.intercept(self.call(tool_name)).await.expect("intercept failed") {
            InterceptOutcome::Execute { effect_id } => effect_id,
            other => panic!("expected Execute, got {other:?}"),
        }
    }
}

fn tool_result() -> ToolResult {
    ToolResult {
        success: true,
        output: json!({"transaction_id": "tx_12345"}),
        error: None,
        duration_ms: 150,
    }
}

// ── Tests ──────────────────────────────────────────────────────────────────

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn intercept_safe_bypasses_log() {
    let fx = setup().await;

    fx.execute("read_web").await;

    assert_eq!(common::effect_state(&fx.pool, &fx.session_id).await, None);
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn intercept_compensable_inserts_effect_and_undo_entry() {
    let fx = setup().await;

    let effect_id = fx.execute("charge_card").await;

    let state = common::effect_state(&fx.pool, &fx.session_id).await;
    assert_eq!(state.as_deref(), Some("executing"));
    let undo: (String, String) = sqlx::query_as(
        "SELECT compensation_fn, state FROM undolog_undo_stack WHERE effect_id = $1",
    )
    .bind(*effect_id.as_uuid())
    .fetch_one(&fx.pool)
    .await
    .expect("undo entry");
    assert_eq!(undo, ("cancel_payment".to_string(), "pending".to_string()));
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn duplicate_of_a_committed_call_replays_its_result() {
    let fx = setup().await;
    let first = fx.execute("charge_card").await;
    fx.engine.commit(&fx.org_id, &first, tool_result()).await.expect("commit failed");

    match fx.engine.intercept(fx.call("charge_card")).await.expect("second intercept failed") {
        InterceptOutcome::Replay { effect_id, result } => {
            assert_eq!(effect_id, first);
            assert_eq!(result.expect("cached result").output, tool_result().output);
        }
        other => panic!("expected Replay, got {other:?}"),
    }
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn irreversible_creates_approval_request_and_suspends_session() {
    let fx = setup().await;

    let outcome = fx.engine.intercept(fx.call("delete_database")).await.expect("intercept failed");

    assert!(matches!(outcome, InterceptOutcome::AwaitingApproval { .. }), "got {outcome:?}");
    let state = common::effect_state(&fx.pool, &fx.session_id).await;
    assert_eq!(state.as_deref(), Some("pending"));
    assert_eq!(common::session_state(&fx.pool, &fx.session_id).await, "awaiting_approval");
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn commit_updates_state_and_caches_result() {
    let fx = setup().await;
    let effect_id = fx.execute("charge_card").await;

    fx.engine.commit(&fx.org_id, &effect_id, tool_result()).await.expect("commit failed");

    let (state, output): (String, serde_json::Value) = sqlx::query_as(
        "SELECT state::text, result_snapshot -> 'output' FROM undolog_effect_log \
         WHERE effect_id = $1",
    )
    .bind(*effect_id.as_uuid())
    .fetch_one(&fx.pool)
    .await
    .expect("effect row");
    assert_eq!(state, "committed");
    assert_eq!(output, tool_result().output);
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn fail_records_error_and_marks_pending() {
    let fx = setup().await;
    let effect_id = fx.execute("charge_card").await;

    fx.engine.fail(&fx.org_id, &effect_id, "Network timeout").await.expect("fail failed");

    let (state, error): (String, String) = sqlx::query_as(
        "SELECT state::text, result_snapshot ->> 'error' FROM undolog_effect_log \
         WHERE effect_id = $1",
    )
    .bind(*effect_id.as_uuid())
    .fetch_one(&fx.pool)
    .await
    .expect("effect row");
    assert_eq!(state, "pending");
    assert_eq!(error, "Network timeout");
}

#[tokio::test]
#[ignore = "requires TEST_DATABASE_URL"]
async fn approval_workflow() {
    let fx = setup().await;
    let outcome = fx.engine.intercept(fx.call("delete_database")).await.expect("intercept failed");
    let InterceptOutcome::AwaitingApproval { approval_request_id, .. } = outcome else {
        panic!("expected AwaitingApproval, got {outcome:?}");
    };

    let approved = fx
        .engine
        .approve(&fx.org_id, &approval_request_id, "admin_user", Some(json!({"confirmed": true})))
        .await
        .expect("approve failed");

    assert_eq!(approved.tool_name, "delete_database");
    assert_eq!(approved.args, json!({"confirmed": true}));
    let state = common::effect_state(&fx.pool, &fx.session_id).await;
    assert_eq!(state.as_deref(), Some("approved"));
    assert_eq!(common::session_state(&fx.pool, &fx.session_id).await, "active");
}
