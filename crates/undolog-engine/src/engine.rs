//! EffectEngine - the core safety kernel for tool call interception.
//!
//! The engine implements deterministic, crash-safe tool call routing across three tiers:
//! - **Safe**: Read-only or idempotent calls; bypass the effect log entirely.
//! - **Compensable**: Write operations with defined compensation; logged with undo entries.
//! - **Irreversible**: Cannot be undone; require explicit human approval before execution.
//!
//! All operations are:
//! - **Deterministic**: Same inputs always produce the same outcome.
//! - **Idempotent**: Multiple calls with the same signature return `Replay` (no duplicates).
//! - **Crash-safe**: Advisory locks + exactly-once semantics prevent concurrent write races.

use std::{sync::Arc, time::Duration};
use tokio::sync::RwLock;
use tracing::{debug, info, instrument};

#[cfg(all(feature = "sqlite", not(feature = "pg")))]
use undolog_store::sqlite::{ApprovalStore, EffectStore, SessionStore};
#[cfg(feature = "pg")]
use undolog_store::{ApprovalStore, EffectStore, SessionStore};
use undolog_types::{
    approval::{ApprovalAction, ApprovalRequest, ApprovalState},
    effect::{EffectRecord, EffectState, ToolCall, ToolResult},
    errors::UndoLogError,
    ids::{ApprovalRequestId, EffectId, OrgId, SessionId},
    tier::ToolTier,
};

use crate::{SessionCache, TierRegistry};

// ── Configuration ──────────────────────────────────────────────────────────

/// Engine configuration - advisory lock parameters and future extensibility.
#[derive(Debug, Clone)]
pub struct EngineConfig {
    /// Maximum number of times to retry acquiring advisory lock (default: 3).
    pub lock_max_attempts: u32,
    /// Delay in milliseconds between lock acquisition attempts (default: 100).
    pub lock_retry_ms: u64,
    /// Approval timeout in seconds (default: 86400 = 24 hours).
    pub approval_timeout_secs: i64,
    /// Whether to auto-approve approvals that time out (default: false).
    pub auto_approve_on_timeout: bool,
    /// How often to check for timed-out approvals in seconds (default: 60).
    pub timeout_check_interval_secs: u64,
    /// Session cache configuration.
    pub cache_config: undolog_types::config::CacheConfig,
    /// Rate limiting configuration (circuit breaker and concurrency limiter).
    pub rate_limit_config: undolog_types::config::RateLimitConfig,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            lock_max_attempts: 3,
            lock_retry_ms: 100,
            approval_timeout_secs: 86400,
            auto_approve_on_timeout: false,
            timeout_check_interval_secs: 60,
            cache_config: undolog_types::config::CacheConfig::default(),
            rate_limit_config: undolog_types::config::RateLimitConfig::default(),
        }
    }
}

impl EngineConfig {
    /// Build an [`ApprovalTimeoutConfig`] from the engine configuration fields.
    ///
    /// This provides a typed configuration object for the approval timeout
    /// processor, separating timeout concerns from the rest of the engine config.
    pub fn approval_timeout_config(&self) -> undolog_types::config::ApprovalTimeoutConfig {
        undolog_types::config::ApprovalTimeoutConfig::new(
            self.approval_timeout_secs,
            self.auto_approve_on_timeout,
            self.timeout_check_interval_secs,
        )
    }
}

// ── Intercept Outcome ──────────────────────────────────────────────────────

/// What the Effect Engine instructs the Go MCP proxy to do next.
#[derive(Debug, Clone)]
pub enum InterceptOutcome {
    /// New call; safe to execute. Effect logged (or skipped for Safe tier).
    Execute { effect_id: EffectId },
    /// Duplicate detected (same call_signature). Return the cached result.
    Replay { effect_id: EffectId, result: Option<ToolResult> },
    /// Irreversible action; execution suspended pending human approval.
    AwaitingApproval { effect_id: EffectId, approval_request_id: ApprovalRequestId },
}

/// Data returned by approve() for the proxy to execute the tool.
#[derive(Debug, Clone)]
pub struct ApprovalResult {
    /// The approved effect to execute.
    pub effect_id: EffectId,
    /// The session the effect belongs to.
    pub session_id: SessionId,
    /// Name of the tool to execute.
    pub tool_name: String,
    /// Version of the tool from the effect record.
    pub tool_version: String,
    /// Resolved args (approved_args if provided, otherwise proposed_args).
    pub args: serde_json::Value,
}

// ── EffectEngine ───────────────────────────────────────────────────────────

/// The core UndoLog Effect Engine - safety kernel for deterministic tool execution.
///
/// Handles tool call interception, logging, state transitions, and approval workflow.
#[derive(Clone)]
pub struct EffectEngine {
    effect_store: EffectStore,
    session_store: SessionStore,
    approval_store: ApprovalStore,
    registry: Arc<RwLock<TierRegistry>>,
    config: EngineConfig,
    cache: SessionCache,
    circuit_breaker: Arc<crate::CircuitBreaker>,
    concurrency_limiter: Arc<crate::ConcurrencyLimiter>,
}

impl EffectEngine {
    /// Create a new `EffectEngine` with the given stores and config.
    pub fn new(
        effect_store: EffectStore,
        session_store: SessionStore,
        approval_store: ApprovalStore,
        registry: Arc<RwLock<TierRegistry>>,
        config: EngineConfig,
    ) -> Self {
        let cache = SessionCache::new(config.cache_config.clone());
        let circuit_breaker = Arc::new(crate::CircuitBreaker::new(
            config.rate_limit_config.error_threshold,
            config.rate_limit_config.cooldown_duration(),
        ));
        let concurrency_limiter =
            Arc::new(crate::ConcurrencyLimiter::new(config.rate_limit_config.max_concurrency));
        Self {
            effect_store,
            session_store,
            approval_store,
            registry,
            config,
            cache,
            circuit_breaker,
            concurrency_limiter,
        }
    }

    /// Intercept a tool call before execution.
    ///
    /// This is the hot path - called for every tool invocation. It must be:
    /// - **Fast**: O(1) tier lookup via `TierRegistry`.
    /// - **Deterministic**: Same inputs always produce the same outcome.
    /// - **Idempotent**: A duplicate signature never creates a second effect.
    /// - **Crash-safe**: Advisory lock + exactly-once DB semantics prevent races.
    #[instrument(skip(self, call), fields(
        org_id = %call.org_id,
        session_id = %call.session_id,
        tool = %call.tool_name,
        step = call.step_index,
    ))]
    pub async fn intercept(&self, call: ToolCall) -> Result<InterceptOutcome, UndoLogError> {
        // Rate limiting: check circuit breaker and concurrency before proceeding.
        self.circuit_breaker.check().await?;
        // Permit is held until the end of this scope, releasing the slot on drop.
        let _permit = self.concurrency_limiter.try_acquire()?;

        let result = self.intercept_inner(call).await;

        // Record outcome for circuit breaker tracking.
        match &result {
            Ok(_) => self.circuit_breaker.record_success().await,
            // Answering a duplicate proves the engine works. Counting it as a
            // failure would let one client's retries block every organization.
            Err(e) if e.is_duplicate_call() => self.circuit_breaker.record_success().await,
            Err(_) => self.circuit_breaker.record_failure().await,
        }

        result
    }

    /// Inner intercept logic, separated for circuit breaker success/failure tracking.
    async fn intercept_inner(&self, call: ToolCall) -> Result<InterceptOutcome, UndoLogError> {
        // Check session cache before hitting the database.
        let existing = self.cache.get(&call.org_id, &call.session_id).await;
        if existing.is_none() {
            // Cache miss: query Postgres.
            let db_session = self.session_store.get_session(&call.org_id, &call.session_id).await?;
            if let Some(record) = &db_session {
                self.cache.insert(record.clone()).await;
            }
            if db_session.is_none() {
                self.session_store.create_session(&call.org_id, &call.session_id).await?;
                // Cache the newly created session.
                let record = self.session_store.get_session(&call.org_id, &call.session_id).await?;
                if let Some(r) = record {
                    self.cache.insert(r).await;
                }
                info!(
                    org_id = %call.org_id,
                    session_id = %call.session_id,
                    "Auto-created session on first intercept"
                );
            }
        }

        let signature = call.signature();

        // Resolve the tool's tier from registry.
        let tier = self.resolve_tier(&call.org_id, &call.tool_name, &call.tool_version).await;

        // The lock, the lookup and every write below share one transaction, so
        // concurrent duplicates see either nothing or the complete effect.
        let mut attempt = 0;
        let mut tx = loop {
            if attempt == self.config.lock_max_attempts {
                return Err(UndoLogError::AdvisoryLockTimeout {
                    signature: signature.to_string(),
                    attempts: attempt,
                });
            }
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(self.config.lock_retry_ms)).await;
            }
            attempt += 1;

            let mut tx = self.approval_store.begin().await?;
            // Safe calls record nothing, so they have nothing to lock.
            let may_proceed = matches!(tier, ToolTier::Safe)
                || self.effect_store.try_advisory_lock(&mut tx, &signature).await?;

            // Check for replay even without the lock: its holder may have
            // committed in the meantime.
            let found =
                self.effect_store.find_by_signature(&mut tx, &call.org_id, &signature).await?;
            if let Some(existing) = found {
                // Return the connection first: answering may need one.
                tx.rollback().await?;
                return self.answer_duplicate(&call, existing).await;
            }
            if may_proceed {
                break tx;
            }
            // Wait without holding a connection that the lock holder may need.
            tx.rollback().await?;
        };

        // Generate a unique effect ID for this tool call.
        let effect_id = EffectId::new();

        debug!(
            effect_id = %effect_id,
            tier = %tier.label(),
            "Routing tool call to tier handler"
        );

        // Match on tier and execute tier-specific logic.
        match &tier {
            ToolTier::Safe => {
                // Safe tools bypass the effect log entirely - no entry created.
                debug!("Safe tier: bypassing effect log");
                Ok(InterceptOutcome::Execute { effect_id })
            }

            ToolTier::Compensable { compensation } => {
                // Insert into effect log with state = Pending.
                self.effect_store
                    .insert_compensable(&mut tx, &call, &signature, &effect_id, compensation)
                    .await?;

                // Push undo entry onto the stack (critical: must complete before execution).
                self.effect_store.push_undo_entry(&mut tx, &call, &effect_id, compensation).await?;

                // Transition from pending → executing so the proxy can commit.
                self.effect_store.set_executing(&mut tx, &call.org_id, &effect_id).await?;
                tx.commit().await?;

                info!(
                    effect_id = %effect_id,
                    fn_name = %compensation.fn_name,
                    "Compensable effect registered with undo entry"
                );

                Ok(InterceptOutcome::Execute { effect_id })
            }

            ToolTier::Irreversible { reason } => {
                // Insert into effect log with state = Pending.
                self.effect_store
                    .insert_irreversible(&mut tx, &call, &signature, &effect_id)
                    .await?;

                let approval_req = self.new_approval_request(&call, effect_id, reason);
                let approval_request_id = approval_req.approval_request_id;

                // Persist approval request.
                self.approval_store.create_with_conn(&mut tx, &approval_req).await?;

                // Link approval to effect.
                self.effect_store
                    .set_approval_request_id(
                        &mut tx,
                        &call.org_id,
                        &effect_id,
                        &approval_request_id,
                    )
                    .await?;

                // Suspend the session.
                self.session_store
                    .set_awaiting_approval(&mut tx, &call.org_id, &call.session_id)
                    .await?;
                tx.commit().await?;
                // Invalidate cache: session state changed to awaiting_approval.
                self.cache.invalidate(&call.org_id, &call.session_id).await;

                info!(
                    effect_id = %effect_id,
                    approval_request_id = %approval_request_id,
                    reason = %reason,
                    "Irreversible effect created; session awaiting approval"
                );

                Ok(InterceptOutcome::AwaitingApproval { effect_id, approval_request_id })
            }
        }
    }

    /// Answer a call whose signature is already in the effect log.
    ///
    /// Only a committed effect has a result to replay. Every other state needs
    /// its own answer: reporting success for a call that is still waiting,
    /// running, or failed would tell the agent that work happened when it did not.
    async fn answer_duplicate(
        &self,
        call: &ToolCall,
        existing: EffectRecord,
    ) -> Result<InterceptOutcome, UndoLogError> {
        let effect_id = existing.effect_id;
        match existing.state {
            // Earlier versions marked replayed effects as `Replayed`.
            EffectState::Committed | EffectState::Replayed
                if existing.result_snapshot.is_some() =>
            {
                self.effect_store.mark_replayed(&call.org_id, &effect_id).await?;
                debug!(
                    effect_id = %effect_id,
                    replay_count = existing.replay_count + 1,
                    "Replay detected - returning cached result"
                );
                Ok(InterceptOutcome::Replay { effect_id, result: existing.result_snapshot })
            }

            EffectState::Pending if matches!(existing.tier, ToolTier::Irreversible { .. }) => {
                self.resume_approval(call, &existing).await
            }

            // The undo entry from the first attempt is still registered, so a
            // failed call can run again under the same effect.
            EffectState::Pending
                if self.effect_store.restart_failed(&call.org_id, &effect_id).await? =>
            {
                info!(effect_id = %effect_id, "Retrying a failed effect");
                Ok(InterceptOutcome::Execute { effect_id })
            }

            EffectState::Pending | EffectState::Executing | EffectState::Approved => {
                Err(UndoLogError::EffectInProgress { effect_id: effect_id.to_string() })
            }

            state => Err(UndoLogError::EffectNotReplayable {
                effect_id: effect_id.to_string(),
                state: state.to_string(),
            }),
        }
    }

    /// Answer a duplicate of an irreversible call that has not run yet.
    ///
    /// Returns the open approval request while there is one. A resolved request
    /// on a pending effect means it timed out or its approved execution failed.
    /// Neither allows another execution, so the retry asks a person again.
    async fn resume_approval(
        &self,
        call: &ToolCall,
        existing: &EffectRecord,
    ) -> Result<InterceptOutcome, UndoLogError> {
        let effect_id = existing.effect_id;
        let in_progress = || UndoLogError::EffectInProgress { effect_id: effect_id.to_string() };

        // Earlier versions could record an effect before linking its request.
        let current_id = existing.approval_request_id.ok_or_else(in_progress)?;
        let current =
            self.approval_store.get(&call.org_id, &current_id).await?.ok_or_else(|| {
                UndoLogError::ApprovalNotFound { approval_id: current_id.to_string() }
            })?;

        if current.state == ApprovalState::Pending {
            return Ok(InterceptOutcome::AwaitingApproval {
                effect_id,
                approval_request_id: current_id,
            });
        }

        let request = self.new_approval_request(call, effect_id, &current.irreversibility_reason);
        let approval_request_id = request.approval_request_id;

        let mut tx = self.approval_store.begin().await?;
        let replaced = self
            .effect_store
            .replace_approval_request_id(
                &mut tx,
                &call.org_id,
                &effect_id,
                &current_id,
                &approval_request_id,
            )
            .await?;
        if !replaced {
            return Err(in_progress());
        }
        self.approval_store.create_with_conn(&mut tx, &request).await?;
        self.session_store.set_awaiting_approval(&mut tx, &call.org_id, &call.session_id).await?;
        tx.commit().await?;
        self.cache.invalidate(&call.org_id, &call.session_id).await;

        info!(
            effect_id = %effect_id,
            approval_request_id = %approval_request_id,
            "Irreversible effect retried; requesting a new approval"
        );
        Ok(InterceptOutcome::AwaitingApproval { effect_id, approval_request_id })
    }

    /// Mark an effect as executing (called just before invoking the tool).
    #[instrument(skip(self), fields(org_id = %org_id, effect_id = %effect_id))]
    pub async fn set_executing(
        &self,
        org_id: &OrgId,
        effect_id: &EffectId,
    ) -> Result<(), UndoLogError> {
        let mut tx = self.approval_store.begin().await?;
        self.effect_store.set_executing(&mut tx, org_id, effect_id).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Commit an effect (tool executed successfully; cache result).
    #[instrument(skip(self, result), fields(org_id = %org_id, effect_id = %effect_id))]
    pub async fn commit(
        &self,
        org_id: &OrgId,
        effect_id: &EffectId,
        result: ToolResult,
    ) -> Result<(), UndoLogError> {
        self.effect_store.commit_effect(org_id, effect_id, result).await
    }

    /// Fail an effect (tool execution failed; record error and revert to Pending).
    #[instrument(skip(self), fields(org_id = %org_id, effect_id = %effect_id))]
    pub async fn fail(
        &self,
        org_id: &OrgId,
        effect_id: &EffectId,
        reason: &str,
    ) -> Result<(), UndoLogError> {
        self.effect_store.fail_effect(org_id, effect_id, reason).await
    }

    /// Approve an Irreversible action (human has granted permission).
    ///
    /// Transitions the effect from `pending` to `approved`, resumes the
    /// session, and returns the execution data the proxy needs to run the
    /// tool. When `approved_args` differs from the original `proposed_args`,
    /// the effect's `args_snapshot` is updated to keep the audit trail accurate.
    #[instrument(skip(self), fields(org_id = %org_id, approval_request_id = %approval_request_id, actor = %actor))]
    pub async fn approve(
        &self,
        org_id: &OrgId,
        approval_request_id: &ApprovalRequestId,
        actor: &str,
        approved_args: Option<serde_json::Value>,
    ) -> Result<ApprovalResult, UndoLogError> {
        // Load the approval request to resolve args and get execution data.
        let approval =
            self.approval_store.get(org_id, approval_request_id).await?.ok_or_else(|| {
                UndoLogError::ApprovalNotFound { approval_id: approval_request_id.to_string() }
            })?;

        // Resolve args: approved_args (from the approver) override proposed_args.
        let resolved_args = approved_args.clone().unwrap_or(approval.proposed_args.clone());

        // All state mutations run in a single DB transaction for atomicity.
        let mut tx = self.approval_store.begin().await?;

        // Resolve the approval request.
        self.approval_store
            .resolve(
                &mut tx,
                org_id,
                approval_request_id,
                &ApprovalAction::Approve,
                actor,
                approved_args,
                None,
            )
            .await?;

        // Transition effect: pending -> approved.
        self.effect_store.approve_effect(&mut tx, org_id, &approval.effect_id).await?;

        // Load effect record to get tool_version for the response.
        let tool_version = self
            .effect_store
            .find_by_effect_id(&mut tx, org_id, &approval.effect_id)
            .await?
            .map(|e| e.tool_version)
            .unwrap_or_default();

        // If the approver modified the args, update args_snapshot for audit.
        if resolved_args != approval.proposed_args {
            self.effect_store
                .update_args_snapshot(&mut tx, org_id, &approval.effect_id, &resolved_args)
                .await?;
        }

        // Resume the session: awaiting_approval -> active.
        self.session_store.set_active(&mut tx, org_id, &approval.session_id).await?;

        tx.commit().await?;

        // Invalidate cache after successful state transition.
        self.cache.invalidate(org_id, &approval.session_id).await;

        info!(
            approval_request_id = %approval_request_id,
            effect_id = %approval.effect_id,
            "Approval granted; effect transitioning to approved"
        );

        Ok(ApprovalResult {
            effect_id: approval.effect_id,
            session_id: approval.session_id,
            tool_name: approval.tool_name,
            tool_version,
            args: resolved_args,
        })
    }

    /// Reject an Irreversible action (human has denied permission).
    ///
    /// Transitions the effect from `pending` to `rejected` so the effect
    /// log accurately reflects the outcome.
    #[instrument(skip(self), fields(org_id = %org_id, approval_request_id = %approval_request_id, actor = %actor))]
    pub async fn reject(
        &self,
        org_id: &OrgId,
        approval_request_id: &ApprovalRequestId,
        actor: &str,
    ) -> Result<(), UndoLogError> {
        // Load approval first to get effect_id and session_id before mutating state.
        let approval =
            self.approval_store.get(org_id, approval_request_id).await?.ok_or_else(|| {
                UndoLogError::ApprovalNotFound { approval_id: approval_request_id.to_string() }
            })?;

        // All state mutations run in a single DB transaction for atomicity.
        let mut tx = self.approval_store.begin().await?;

        // Resolve the approval request with Reject action.
        self.approval_store
            .resolve(
                &mut tx,
                org_id,
                approval_request_id,
                &ApprovalAction::Reject,
                actor,
                None,
                None,
            )
            .await?;

        // Transition effect: pending -> rejected.
        self.effect_store.reject_effect(&mut tx, org_id, &approval.effect_id).await?;

        // Halt the session: a rejected action makes the trajectory untrustworthy.
        self.session_store
            .set_halted_with_conn(&mut tx, org_id, &approval.session_id, "approval rejected")
            .await?;

        tx.commit().await?;

        // Invalidate cache after state transition.
        self.cache.invalidate(org_id, &approval.session_id).await;

        info!(approval_request_id = %approval_request_id, "Approval rejected");

        Ok(())
    }

    /// List the unresolved approval requests for an organization.
    ///
    /// The proxy calls this on startup and periodically to reconcile its
    /// in-memory approval view, so a proxy restart does not orphan approvals.
    #[instrument(skip(self), fields(org_id = %org_id))]
    pub async fn list_pending_approvals(
        &self,
        org_id: &OrgId,
    ) -> Result<Vec<ApprovalRequest>, UndoLogError> {
        self.approval_store.list_pending(org_id).await
    }

    /// Retrieve a single approval request by ID within an organization.
    #[instrument(skip(self), fields(org_id = %org_id, approval_request_id = %approval_request_id))]
    pub async fn get_approval(
        &self,
        org_id: &OrgId,
        approval_request_id: &ApprovalRequestId,
    ) -> Result<Option<ApprovalRequest>, UndoLogError> {
        self.approval_store.get(org_id, approval_request_id).await
    }

    // ── Private helpers ────────────────────────────────────────────────────

    /// Build a pending approval request for an irreversible call.
    fn new_approval_request(
        &self,
        call: &ToolCall,
        effect_id: EffectId,
        reason: &str,
    ) -> ApprovalRequest {
        let now = chrono::Utc::now();
        ApprovalRequest {
            approval_request_id: ApprovalRequestId::new(),
            org_id: call.org_id,
            session_id: call.session_id,
            effect_id,
            tool_name: call.tool_name.clone(),
            irreversibility_reason: reason.to_string(),
            risk_tags: vec![],
            estimated_impact: None,
            proposed_args: call.args.clone(),
            agent_context: serde_json::json!({}),
            state: ApprovalState::Pending,
            created_at: now,
            timeout_at: now + chrono::Duration::seconds(self.config.approval_timeout_secs),
            auto_approve_on_timeout: self.config.auto_approve_on_timeout,
            resolved_at: None,
            resolved_by: None,
            approved_args: None,
        }
    }

    /// Resolve the tool's tier from the registry.
    ///
    /// Falls back to `Safe` if the tool is not registered. When no version
    /// is specified and the exact match fails, falls back to a version-less
    /// lookup so that callers using the raw API without a tool_version still
    /// find the registered tool.
    async fn resolve_tier(&self, org_id: &OrgId, tool_name: &str, tool_version: &str) -> ToolTier {
        let registry = self.registry.read().await;
        if let Some(registration) = registry.get(org_id, tool_name, tool_version).await {
            return registration.tier;
        }
        if tool_version.is_empty() {
            if let Some(registration) = registry.find_by_name(org_id, tool_name).await {
                return registration.tier;
            }
        }
        debug!(
            tool = %tool_name,
            version = %tool_version,
            "Tool not registered; defaulting to Safe tier"
        );
        ToolTier::Safe
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_config_defaults() {
        let config = EngineConfig::default();
        assert_eq!(config.lock_max_attempts, 3);
        assert_eq!(config.lock_retry_ms, 100);
        assert_eq!(config.approval_timeout_secs, 86400);
        assert!(!config.auto_approve_on_timeout);
        assert_eq!(config.timeout_check_interval_secs, 60);
        assert_eq!(config.cache_config.ttl_secs, 300);
        assert_eq!(config.cache_config.max_entries, 10000);
    }

    #[test]
    fn engine_config_custom_values() {
        let config = EngineConfig {
            lock_max_attempts: 5,
            lock_retry_ms: 200,
            approval_timeout_secs: 3600,
            auto_approve_on_timeout: true,
            timeout_check_interval_secs: 30,
            cache_config: undolog_types::config::CacheConfig::new(60, 500),
            rate_limit_config: undolog_types::config::RateLimitConfig::new(10, 60, 50),
        };
        assert_eq!(config.lock_max_attempts, 5);
        assert_eq!(config.lock_retry_ms, 200);
        assert_eq!(config.approval_timeout_secs, 3600);
        assert!(config.auto_approve_on_timeout);
        assert_eq!(config.timeout_check_interval_secs, 30);
        assert_eq!(config.cache_config.ttl_secs, 60);
        assert_eq!(config.cache_config.max_entries, 500);
        assert_eq!(config.rate_limit_config.error_threshold, 10);
        assert_eq!(config.rate_limit_config.cooldown_secs, 60);
        assert_eq!(config.rate_limit_config.max_concurrency, 50);
    }
}
