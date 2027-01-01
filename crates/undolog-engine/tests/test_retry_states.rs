//! Tests for how the engine answers a call it has already recorded.
//!
//! A duplicate must never report success for work that did not happen, and
//! must never change the state of the effect it matches. The same scenarios run
//! on both storage backends: SQLite needs no setup, PostgreSQL needs
//! `TEST_DATABASE_URL`.
//!
//! Run on SQLite: `cargo test -p undolog-engine --no-default-features
//! --features sqlite --test test_retry_states`

#![cfg(all(test, any(feature = "pg", feature = "sqlite")))]

use std::sync::Arc;

use serde_json::json;
use tokio::sync::RwLock;
use undolog_engine::{
    EffectEngine, EngineConfig, InterceptOutcome, TierRegistry, ToolRegistration,
};
#[cfg(all(feature = "sqlite", not(feature = "pg")))]
use undolog_store::sqlite::{ApprovalStore, EffectStore, SessionStore};
#[cfg(feature = "pg")]
use undolog_store::{ApprovalStore, EffectStore, SessionStore};
use undolog_types::{
    config::RateLimitConfig,
    effect::{EffectRecord, EffectState, ToolCall, ToolResult},
    errors::UndoLogError,
    ids::{ApprovalRequestId, EffectId, OrgId, SessionId, ToolId},
    tier::{CompensationDescriptor, ToolTier},
};

// ── Test helpers ───────────────────────────────────────────────────────────

const COMPENSABLE: &str = "send_email";
const IRREVERSIBLE: &str = "send_payout";

struct Fixture {
    engine: EffectEngine,
    effects: EffectStore,
    approvals: ApprovalStore,
    org_id: OrgId,
    session_id: SessionId,
}

#[cfg(feature = "pg")]
async fn stores(org_id: &OrgId) -> (EffectStore, SessionStore, ApprovalStore) {
    let url = std::env::var("TEST_DATABASE_URL")
        .expect("TEST_DATABASE_URL must point at a migrated PostgreSQL database");
    let pool = sqlx::PgPool::connect(&url).await.expect("connect to the test database");
    sqlx::query("INSERT INTO undolog_orgs (org_id, slug, name) VALUES ($1, $2, 'Test org')")
        .bind(*org_id.as_uuid())
        .bind(format!("retry-{org_id}"))
        .execute(&pool)
        .await
        .expect("insert org");
    (EffectStore::new(pool.clone()), SessionStore::new(pool.clone()), ApprovalStore::new(pool))
}

#[cfg(all(feature = "sqlite", not(feature = "pg")))]
async fn stores(_org_id: &OrgId) -> (EffectStore, SessionStore, ApprovalStore) {
    undolog_store::sqlite::build_stores(":memory:").await.expect("open SQLite")
}

async fn setup() -> Fixture {
    setup_with(EngineConfig::default()).await
}

async fn setup_with(config: EngineConfig) -> Fixture {
    let org_id = OrgId::new();
    let (effects, sessions, approvals) = stores(&org_id).await;

    let registry = TierRegistry::new();
    let compensation = CompensationDescriptor::new("unsend_email", json!({}));
    for (tool_name, tier) in [
        (COMPENSABLE, ToolTier::Compensable { compensation }),
        (IRREVERSIBLE, ToolTier::Irreversible { reason: "Moves money".to_string() }),
    ] {
        let registration = ToolRegistration {
            tool_id: ToolId::new(),
            tool_name: tool_name.to_string(),
            tool_version: "1.0.0".to_string(),
            tier,
            risk_tags: vec![],
            estimated_impact: None,
        };
        registry.upsert(&org_id, registration).await;
    }

    let engine = EffectEngine::new(
        effects.clone(),
        sessions,
        approvals.clone(),
        Arc::new(RwLock::new(registry)),
        config,
    );
    Fixture { engine, effects, approvals, org_id, session_id: SessionId::new() }
}

impl Fixture {
    fn call(&self, tool_name: &str) -> ToolCall {
        ToolCall {
            org_id: self.org_id,
            session_id: self.session_id,
            tool_id: None,
            tool_name: tool_name.to_string(),
            tool_version: "1.0.0".to_string(),
            tier: ToolTier::Safe,
            step_index: 0,
            args: json!({"to": "alice"}),
            intercepted_at: chrono::Utc::now(),
        }
    }

    async fn intercept(&self, tool_name: &str) -> Result<InterceptOutcome, UndoLogError> {
        self.engine.intercept(self.call(tool_name)).await
    }

    async fn execute(&self, tool_name: &str) -> EffectId {
        match self.intercept(tool_name).await.expect("intercept") {
            InterceptOutcome::Execute { effect_id } => effect_id,
            other => panic!("expected Execute, got {other:?}"),
        }
    }

    async fn await_approval(&self) -> (EffectId, ApprovalRequestId) {
        match self.intercept(IRREVERSIBLE).await.expect("intercept") {
            InterceptOutcome::AwaitingApproval { effect_id, approval_request_id } => {
                (effect_id, approval_request_id)
            }
            other => panic!("expected AwaitingApproval, got {other:?}"),
        }
    }

    async fn approve(&self, approval_id: &ApprovalRequestId) {
        self.engine.approve(&self.org_id, approval_id, "reviewer", None).await.expect("approve");
    }

    async fn commit(&self, effect_id: &EffectId) {
        self.engine.commit(&self.org_id, effect_id, sent()).await.expect("commit");
    }

    async fn fail(&self, effect_id: &EffectId) {
        self.engine.fail(&self.org_id, effect_id, "upstream exploded").await.expect("fail");
    }

    async fn find(&self, call: &ToolCall) -> Option<EffectRecord> {
        let mut tx = self.approvals.begin().await.expect("begin");
        self.effects
            .find_by_signature(&mut tx, &self.org_id, &call.signature())
            .await
            .expect("query effect")
    }

    async fn record(&self, tool_name: &str) -> EffectRecord {
        self.find(&self.call(tool_name)).await.expect("effect exists")
    }

    /// Send the same call from several tasks at once and collect the answers.
    async fn intercept_concurrently(
        &self,
        tool_name: &str,
    ) -> Vec<Result<InterceptOutcome, UndoLogError>> {
        let tasks: Vec<_> = (0..8)
            .map(|_| {
                let (engine, call) = (self.engine.clone(), self.call(tool_name));
                tokio::spawn(async move { engine.intercept(call).await })
            })
            .collect();
        let mut answers = Vec::new();
        for task in tasks {
            answers.push(task.await.expect("task panicked"));
        }
        answers
    }

    /// Check that one of the concurrent answers runs the call and every other
    /// one tells its caller to wait.
    fn assert_runs_once(answers: &[Result<InterceptOutcome, UndoLogError>]) {
        let executed =
            answers.iter().filter(|a| matches!(a, Ok(InterceptOutcome::Execute { .. }))).count();
        let waiting = answers
            .iter()
            .filter(|a| matches!(a, Err(UndoLogError::EffectInProgress { .. })))
            .count();
        assert_eq!((executed, waiting), (1, answers.len() - 1), "got {answers:?}");
    }
}

fn sent() -> ToolResult {
    ToolResult { success: true, output: json!({"sent": true}), error: None, duration_ms: 5 }
}

// ── Committed effects ──────────────────────────────────────────────────────

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_committed_effect_replays_and_stays_committed() {
    let fx = setup().await;
    let first = fx.execute(COMPENSABLE).await;
    fx.commit(&first).await;

    for _ in 0..2 {
        match fx.intercept(COMPENSABLE).await.expect("intercept") {
            InterceptOutcome::Replay { effect_id, result } => {
                assert_eq!(effect_id, first);
                assert_eq!(result.expect("cached result").output, sent().output);
            }
            other => panic!("expected Replay, got {other:?}"),
        }
    }

    let record = fx.record(COMPENSABLE).await;
    assert_eq!(record.state, EffectState::Committed);
    assert_eq!(record.replay_count, 2);
}

// ── Concurrent first calls ─────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn concurrent_first_calls_run_once() {
    let fx = setup().await;

    Fixture::assert_runs_once(&fx.intercept_concurrently(COMPENSABLE).await);

    let undo = fx.effects.load_undo_stack(&fx.org_id, &fx.session_id).await.expect("undo stack");
    assert_eq!(undo.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn concurrent_irreversible_calls_share_one_approval() {
    let fx = setup().await;

    let answers = fx.intercept_concurrently(IRREVERSIBLE).await;

    let pending = fx.approvals.list_pending(&fx.org_id).await.expect("list approvals");
    assert_eq!(pending.len(), 1);
    for answer in answers {
        match answer.expect("intercept") {
            InterceptOutcome::AwaitingApproval { approval_request_id, .. } => {
                assert_eq!(approval_request_id, pending[0].approval_request_id);
            }
            other => panic!("expected AwaitingApproval, got {other:?}"),
        }
    }
}

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_call_whose_compensation_cannot_be_registered_leaves_no_effect() {
    let fx = setup().await;
    fx.execute(COMPENSABLE).await;

    // The undo stack holds one entry per step, so a different call that reuses
    // the step fails after its effect was inserted.
    let conflicting = ToolCall { args: json!({"to": "bob"}), ..fx.call(COMPENSABLE) };
    let result = fx.engine.intercept(conflicting.clone()).await;

    assert!(matches!(result, Err(UndoLogError::Database(_))), "got {result:?}");
    assert!(fx.find(&conflicting).await.is_none(), "the effect must roll back with its undo entry");
}

// ── Effects still running ──────────────────────────────────────────────────

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_duplicate_of_a_running_call_waits_and_the_original_commits() {
    let fx = setup().await;
    let effect_id = fx.execute(COMPENSABLE).await;

    let duplicate = fx.intercept(COMPENSABLE).await;
    assert!(matches!(duplicate, Err(UndoLogError::EffectInProgress { .. })), "got {duplicate:?}");

    fx.commit(&effect_id).await;
    let retry = fx.intercept(COMPENSABLE).await.expect("intercept");
    assert!(matches!(retry, InterceptOutcome::Replay { .. }), "got {retry:?}");
}

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn polling_duplicates_do_not_open_the_circuit_breaker() {
    let rate_limit_config = RateLimitConfig::new(3, 60, 100);
    let fx = setup_with(EngineConfig { rate_limit_config, ..EngineConfig::default() }).await;
    let effect_id = fx.execute(COMPENSABLE).await;

    for _ in 0..10 {
        let duplicate = fx.intercept(COMPENSABLE).await;
        assert!(
            matches!(duplicate, Err(UndoLogError::EffectInProgress { .. })),
            "got {duplicate:?}"
        );
    }

    fx.commit(&effect_id).await;
}

// ── Failed effects ─────────────────────────────────────────────────────────

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_failed_compensable_call_runs_again_under_the_same_effect() {
    let fx = setup().await;
    let first = fx.execute(COMPENSABLE).await;
    fx.fail(&first).await;
    let error = fx.record(COMPENSABLE).await.result_snapshot.and_then(|r| r.error);
    assert_eq!(error.as_deref(), Some("upstream exploded"));

    let second = fx.execute(COMPENSABLE).await;
    assert_eq!(second, first);
    let undo = fx.effects.load_undo_stack(&fx.org_id, &fx.session_id).await.expect("undo stack");
    assert_eq!(undo.len(), 1, "a retry must not register the compensation twice");

    fx.commit(&second).await;
    assert_eq!(fx.record(COMPENSABLE).await.state, EffectState::Committed);
}

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn concurrent_retries_of_a_failed_call_run_it_once() {
    let fx = setup().await;
    let first = fx.execute(COMPENSABLE).await;
    fx.fail(&first).await;

    Fixture::assert_runs_once(&fx.intercept_concurrently(COMPENSABLE).await);
}

// ── Irreversible effects ───────────────────────────────────────────────────

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_retry_while_awaiting_approval_keeps_the_approval_usable() {
    let fx = setup().await;
    let first = fx.await_approval().await;

    assert_eq!(fx.await_approval().await, first);

    let (effect_id, approval_id) = first;
    fx.approve(&approval_id).await;
    let running = fx.intercept(IRREVERSIBLE).await;
    assert!(matches!(running, Err(UndoLogError::EffectInProgress { .. })), "got {running:?}");

    fx.commit(&effect_id).await;
    let done = fx.intercept(IRREVERSIBLE).await.expect("intercept");
    assert!(matches!(done, InterceptOutcome::Replay { .. }), "got {done:?}");
}

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_retry_after_a_failed_approved_execution_asks_again() {
    let fx = setup().await;
    let (effect_id, first_approval) = fx.await_approval().await;
    fx.approve(&first_approval).await;
    fx.fail(&effect_id).await;

    let (same_effect, second_approval) = fx.await_approval().await;
    assert_eq!(same_effect, effect_id);
    assert_ne!(second_approval, first_approval);
    let reused = fx.engine.approve(&fx.org_id, &first_approval, "reviewer", None).await;
    assert!(
        matches!(reused, Err(UndoLogError::ApprovalAlreadyResolved { .. })),
        "an approval covers one execution, got {reused:?}"
    );

    fx.approve(&second_approval).await;
    fx.commit(&effect_id).await;
    assert_eq!(fx.record(IRREVERSIBLE).await.state, EffectState::Committed);
}

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_retry_after_the_approval_timed_out_asks_again() {
    // Two days back, because SQLite compares the stored timestamps as text and
    // only sees an approval as expired once its date has passed.
    let approval_timeout_secs = -2 * 24 * 60 * 60;
    let fx = setup_with(EngineConfig { approval_timeout_secs, ..EngineConfig::default() }).await;
    let (effect_id, expired) = fx.await_approval().await;
    assert_eq!(fx.approvals.process_timeouts(&fx.org_id).await.expect("process timeouts"), 1);

    let (same_effect, renewed) = fx.await_approval().await;
    assert_eq!(same_effect, effect_id);
    assert_ne!(renewed, expired);
    fx.approve(&renewed).await;
}

#[tokio::test]
#[cfg_attr(feature = "pg", ignore = "requires TEST_DATABASE_URL")]
async fn a_rejected_call_cannot_run_again() {
    let fx = setup().await;
    let (_, approval_id) = fx.await_approval().await;
    fx.engine.reject(&fx.org_id, &approval_id, "reviewer").await.expect("reject");

    let retry = fx.intercept(IRREVERSIBLE).await;

    assert!(matches!(retry, Err(UndoLogError::EffectNotReplayable { .. })), "got {retry:?}");
    assert_eq!(fx.record(IRREVERSIBLE).await.state, EffectState::Rejected);
}
