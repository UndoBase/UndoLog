//! Shared fixtures for the tests that run against PostgreSQL.
//!
//! Every helper creates its own organization and session, so tests can run
//! in parallel against one migrated database.

// Each test binary compiles this module separately and uses a subset of it.
#![allow(dead_code)]

use std::sync::Arc;

use sqlx::PgPool;
use tokio::sync::RwLock;
use undolog_engine::{EffectEngine, EngineConfig, TierRegistry, ToolRegistration};
use undolog_store::{ApprovalStore, EffectStore, SessionStore};
use undolog_types::{
    ids::{OrgId, SessionId, ToolId},
    tier::ToolTier,
};

/// Connect to the migrated database named by `TEST_DATABASE_URL`.
///
/// The pool is created per test because its connections belong to the tokio
/// runtime of the test that opened them.
pub async fn pool() -> PgPool {
    let url = std::env::var("TEST_DATABASE_URL")
        .expect("TEST_DATABASE_URL must point at a migrated PostgreSQL database");
    PgPool::connect(&url).await.expect("connect to the test database")
}

/// Insert an organization with a unique slug.
pub async fn create_org(pool: &PgPool) -> OrgId {
    let org_id = OrgId::new();
    sqlx::query("INSERT INTO undolog_orgs (org_id, slug, name) VALUES ($1, $2, 'Test org')")
        .bind(*org_id.as_uuid())
        .bind(format!("test-{org_id}"))
        .execute(pool)
        .await
        .expect("insert org");
    org_id
}

/// Insert an active session for an existing organization.
pub async fn create_session(pool: &PgPool, org_id: &OrgId) -> SessionId {
    let session_id = SessionId::new();
    SessionStore::new(pool.clone())
        .create_session(org_id, &session_id)
        .await
        .expect("insert session");
    session_id
}

/// Build an engine whose registry knows the given tools for one organization.
///
/// The engine resolves tiers from its registry and ignores the tier on the
/// incoming call, so an unregistered tool would silently run as `Safe`.
pub async fn engine_with_tools(
    pool: &PgPool,
    org_id: &OrgId,
    tools: &[(&str, ToolTier)],
    config: EngineConfig,
) -> EffectEngine {
    let registry = TierRegistry::new();
    for (tool_name, tier) in tools {
        let registration = ToolRegistration {
            tool_id: ToolId::new(),
            tool_name: (*tool_name).to_string(),
            tool_version: "1.0.0".to_string(),
            tier: tier.clone(),
            risk_tags: vec![],
            estimated_impact: None,
        };
        registry.upsert(org_id, registration).await;
    }

    EffectEngine::new(
        EffectStore::new(pool.clone()),
        SessionStore::new(pool.clone()),
        ApprovalStore::new(pool.clone()),
        Arc::new(RwLock::new(registry)),
        config,
    )
}

/// Read the state of the only effect a session recorded, if any.
pub async fn effect_state(pool: &PgPool, session_id: &SessionId) -> Option<String> {
    sqlx::query_scalar("SELECT state::text FROM undolog_effect_log WHERE session_id = $1")
        .bind(*session_id.as_uuid())
        .fetch_optional(pool)
        .await
        .expect("query effect state")
}

/// Read the state of a session.
pub async fn session_state(pool: &PgPool, session_id: &SessionId) -> String {
    sqlx::query_scalar("SELECT state::text FROM undolog_sessions WHERE session_id = $1")
        .bind(*session_id.as_uuid())
        .fetch_one(pool)
        .await
        .expect("query session state")
}
