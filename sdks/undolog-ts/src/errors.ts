/** Typed error hierarchy for the UndoLog SDK.
 *
 * Every error carries a machine-readable `code` for programmatic handling
 * and a human-readable `message`. Use `instanceof` checks to distinguish
 * error types in catch blocks.
 *
 * @module
 */

/** Base URL of the TypeScript SDK's troubleshooting runbooks. */
export const ERROR_DOCS_BASE_URL = "https://undolog.undobase.com/docs/troubleshooting/error-codes";

/**
 * Constructs the canonical troubleshooting runbook URL for an error code.
 *
 * The anchor matches the heading id the docs site and GitHub generate:
 * "AUTHENTICATION_FAILED" becomes "#authentication_failed".
 *
 * @param code - Machine-readable error code (e.g. "AUTHENTICATION_FAILED").
 * @returns Formatted URL linking to the error's section anchor.
 */
export function formatErrorDocsUrl(code: string): string {
  if (!code) {
    return ERROR_DOCS_BASE_URL;
  }
  const slug = code
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "");
  return slug ? `${ERROR_DOCS_BASE_URL}#${slug}` : ERROR_DOCS_BASE_URL;
}

/**
 * Base class for all UndoLog SDK errors.
 *
 * @remarks
 * Every error in the SDK extends this class. Catch `UndoLogError` when you
 * want to handle all SDK-originated errors uniformly.
 */
export class UndoLogError extends Error {
  /** Machine-readable error code for programmatic routing. */
  readonly code: string;
  /** Timestamp (epoch ms) when the error was constructed. */
  readonly timestamp: number;
  /** Direct link to troubleshooting documentation for this error. */
  readonly docsUrl: string;

  constructor(code: string, message: string, docsUrl?: string) {
    super(message);
    this.name = "UndoLogError";
    this.code = code;
    this.timestamp = Date.now();
    this.docsUrl = docsUrl ?? formatErrorDocsUrl(code);
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /**
   * Serializes error to a JSON-compatible object preserving code,
   * message, docsUrl, timestamp, name, and any custom properties.
   */
  toJSON(): Record<string, unknown> {
    const serialized: Record<string, unknown> = {
      name: this.name,
      code: this.code,
      message: this.message,
      docsUrl: this.docsUrl,
      timestamp: this.timestamp,
    };
    for (const [key, value] of Object.entries(this)) {
      if (!(key in serialized)) {
        serialized[key] = value;
      }
    }
    return serialized;
  }
}

/** Error codes shared across the hierarchy. */
export const ErrorCodes = {
  AUTHENTICATION_FAILED: "AUTHENTICATION_FAILED",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  COMPENSATION_FAILED: "COMPENSATION_FAILED",
  CONFIGURATION_INVALID: "CONFIGURATION_INVALID",
  EFFECT_LOG_CONCURRENCY: "EFFECT_LOG_CONCURRENCY",
  EFFECT_LOG_FAILED: "EFFECT_LOG_FAILED",
  MISSING_SESSION: "MISSING_SESSION",
  NOT_FOUND: "NOT_FOUND",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  RATE_LIMITED: "RATE_LIMITED",
  SERIALIZATION_FAILED: "SERIALIZATION_FAILED",
  SERVER_ERROR: "SERVER_ERROR",
  TIMEOUT: "TIMEOUT",
  TOOL_NOT_REGISTERED: "TOOL_NOT_REGISTERED",
  TOOL_REGISTRATION_FAILED: "TOOL_REGISTRATION_FAILED",
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  APPROVAL_NOT_FOUND: "APPROVAL_NOT_FOUND",
  VALIDATION_FAILED: "VALIDATION_FAILED",
} as const;

/** Union of all recognized UndoLog error codes. */
export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

/**
 * Authentication or authorization failed.
 *
 * @remarks
 * Thrown when the API key or auth token is missing, invalid, or expired.
 */
export class AuthenticationError extends UndoLogError {
  /** The reason category: "missing", "invalid", "expired". */
  readonly reason: string;

  constructor(reason: string, message?: string, docsUrl?: string) {
    const msg = message ?? `Authentication failed: ${reason}`;
    super(ErrorCodes.AUTHENTICATION_FAILED, msg, docsUrl);
    this.name = "AuthenticationError";
    this.reason = reason;
  }
}

/**
 * An irreversible tool call requires human approval and is waiting.
 *
 * @remarks
 * Thrown when the effect engine intercepts an Irreversible-tier call and
 * human approval has not yet been granted.
 */
export class AwaitingApprovalError extends UndoLogError {
  /** The tool name that requires approval. */
  readonly toolName: string;
  /** Serialised arguments passed to the tool. */
  readonly args: Record<string, unknown>;
  /** Unique approval request identifier. */
  readonly approvalId: string;

  constructor(
    toolName: string,
    args: Record<string, unknown>,
    approvalId: string,
    message?: string,
    docsUrl?: string
  ) {
    const msg = message ?? `Tool "${toolName}" requires human approval (id: ${approvalId})`;
    super(ErrorCodes.AWAITING_APPROVAL, msg, docsUrl);
    this.name = "AwaitingApprovalError";
    this.toolName = toolName;
    this.args = args;
    this.approvalId = approvalId;
  }
}

/**
 * Compensation (undo) function failed after exhausting retries.
 *
 * @remarks
 * Thrown when a compensation function has been retried `maxRetries` times
 * without success and escalation is required.
 */
export class CompensationError extends UndoLogError {
  /** Name of the compensation function that failed. */
  readonly fnName: string;
  /** The underlying error that caused the failure, if available. */
  readonly cause?: Error;

  constructor(fnName: string, message?: string, cause?: Error, docsUrl?: string) {
    const msg = message ?? `Compensation "${fnName}" failed after retries`;
    super(ErrorCodes.COMPENSATION_FAILED, msg, docsUrl);
    this.name = "CompensationError";
    this.fnName = fnName;
    this.cause = cause;
  }
}

/**
 * SDK configuration is invalid or incomplete.
 *
 * @remarks
 * Thrown at initialisation when required options are missing or contradict.
 */
export class ConfigurationError extends UndoLogError {
  /** The configuration key that triggered the error. */
  readonly key?: string;

  constructor(message: string, key?: string, docsUrl?: string) {
    super(ErrorCodes.CONFIGURATION_INVALID, message, docsUrl);
    this.name = "ConfigurationError";
    this.key = key;
  }
}

/**
 * Effect log persistence operation failed.
 *
 * @remarks
 * Thrown when the effect log cannot be written, read, or flushed.
 */
export class EffectLogError extends UndoLogError {
  /** The storage backend operation that failed. */
  readonly operation: string;

  /**
   * @param operation - The storage backend operation that failed.
   * @param message - Human-readable error message.
   * @param code - Override the error code (used by subclasses).
   * @param docsUrl - Optional troubleshooting runbook URL override.
   */
  constructor(operation: string, message?: string, code?: string, docsUrl?: string) {
    super(
      code ?? ErrorCodes.EFFECT_LOG_FAILED,
      message ?? `Effect log ${operation} failed`,
      docsUrl
    );
    this.name = "EffectLogError";
    this.operation = operation;
  }
}

/**
 * Concurrent modification detected on the effect log.
 *
 * @remarks
 * Thrown when an optimistic concurrency check fails (e.g. expected
 * version does not match the stored version).
 */
export class EffectLogConcurrencyError extends EffectLogError {
  /** The expected version that did not match. */
  readonly expectedVersion: number;
  /** The actual version found in storage. */
  readonly actualVersion: number;

  constructor(
    operation: string,
    expectedVersion: number,
    actualVersion: number,
    message?: string,
    docsUrl?: string
  ) {
    const msg =
      message ?? `Effect log ${operation} version mismatch: expected ${expectedVersion}, got ${actualVersion}`;
    super(operation, msg, ErrorCodes.EFFECT_LOG_CONCURRENCY, docsUrl);
    this.name = "EffectLogConcurrencyError";
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

/**
 * No active session context available.
 *
 * @remarks
 * Thrown when a tool, client interception, or operation requiring an active
 * session executes outside of a ``runWithSession()`` context without an
 * explicit ``sessionId``.
 */
export class MissingSessionError extends UndoLogError {
  /** Name of the tool whose execution failed due to missing session context, if known. */
  readonly toolName?: string;

  /**
   * @param messageOrToolName - Optional error message or tool name.
   * @param toolName - Optional tool name when message is provided as first argument.
   * @param docsUrl - Optional troubleshooting runbook URL override.
   */
  constructor(messageOrToolName?: string, toolName?: string, docsUrl?: string) {
    let resolvedMessage: string;
    let resolvedToolName: string | undefined;

    if (toolName !== undefined) {
      resolvedToolName = toolName;
      resolvedMessage =
        messageOrToolName ??
        `Tool "${toolName}" executed without an active session context: wrap your call in runWithSession() or provide an explicit sessionId.`;
    } else if (
      messageOrToolName !== undefined &&
      !messageOrToolName.includes(" ")
    ) {
      resolvedToolName = messageOrToolName;
      resolvedMessage = `Tool "${messageOrToolName}" executed without an active session context: wrap your call in runWithSession() or provide an explicit sessionId.`;
    } else {
      resolvedMessage =
        messageOrToolName ??
        "No active session context: wrap your execution in runWithSession() or provide an explicit sessionId.";
      resolvedToolName = undefined;
    }

    super(ErrorCodes.MISSING_SESSION, resolvedMessage, docsUrl);
    this.name = "MissingSessionError";
    this.toolName = resolvedToolName;
  }
}

/** Alias for MissingSessionError. */
export const MissingSessionContextError = MissingSessionError;
export type MissingSessionContextError = MissingSessionError;

/**
 * The requested resource was not found.
 *
 * @remarks
 * Thrown when a tool, effect entry, or compensation function is not
 * registered or does not exist.
 */
export class NotFoundError extends UndoLogError {
  /** The type of resource that was not found. */
  readonly resourceType: string;
  /** The identifier of the resource that was not found. */
  readonly resourceId: string;

  constructor(resourceType: string, resourceId: string, message?: string, docsUrl?: string) {
    const msg = message ?? `${resourceType} "${resourceId}" not found`;
    super(ErrorCodes.NOT_FOUND, msg, docsUrl);
    this.name = "NotFoundError";
    this.resourceType = resourceType;
    this.resourceId = resourceId;
  }
}

/**
 * Serialisation or deserialisation of an effect log entry failed.
 *
 * @remarks
 * Thrown when an entry cannot be encoded for storage or decoded from
 * storage.
 */
export class SerializationError extends UndoLogError {
  /** The format that failed (e.g. "json", "msgpack"). */
  readonly format: string;
  /** The underlying error, if available. */
  readonly cause?: Error;

  constructor(format: string, message?: string, cause?: Error, docsUrl?: string) {
    const msg = message ?? `Serialization failed for format "${format}"`;
    super(ErrorCodes.SERIALIZATION_FAILED, msg, docsUrl);
    this.name = "SerializationError";
    this.format = format;
    this.cause = cause;
  }
}

/**
 * An operation exceeded its configured deadline.
 *
 * @remarks
 * Thrown when a timeout fires before the operation completes.
 */
export class TimeoutError extends UndoLogError {
  /** The operation that timed out. */
  readonly operation: string;
  /** The timeout duration in milliseconds. */
  readonly timeoutMs: number;

  constructor(operation: string, timeoutMs: number, message?: string, docsUrl?: string) {
    const msg = message ?? `Operation "${operation}" timed out after ${timeoutMs}ms`;
    super(ErrorCodes.TIMEOUT, msg, docsUrl);
    this.name = "TimeoutError";
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Tool registration failed.
 *
 * @remarks
 * Thrown when a tool cannot be registered because its name conflicts with
 * an existing tool, its tier is invalid, or its schema is malformed.
 */
export class ToolRegistrationError extends UndoLogError {
  /** The tool name that failed registration. */
  readonly toolName: string;
  /** The specific reason for the failure. */
  readonly reason: string;

  constructor(toolName: string, reason: string, message?: string, docsUrl?: string) {
    const msg = message ?? `Cannot register tool "${toolName}": ${reason}`;
    super(ErrorCodes.TOOL_REGISTRATION_FAILED, msg, docsUrl);
    this.name = "ToolRegistrationError";
    this.toolName = toolName;
    this.reason = reason;
  }
}

/**
 * Input validation failed.
 *
 * @remarks
 * Thrown when user-supplied arguments do not match the expected schema
 * or constraints.
 */
export class ValidationError extends UndoLogError {
  /** The field or parameter that failed validation. */
  readonly field?: string;
  /** Human-readable constraint description. */
  readonly constraint?: string;

  constructor(message: string, field?: string, constraint?: string, docsUrl?: string) {
    super(ErrorCodes.VALIDATION_FAILED, message, docsUrl);
    this.name = "ValidationError";
    this.field = field;
    this.constraint = constraint;
  }
}

/**
 * Insufficient permissions for the requested operation.
 *
 * @remarks
 * Thrown when the authenticated principal lacks the required permission
 * to perform the operation.
 */
export class PermissionError extends UndoLogError {
  /** The permission that was required. */
  readonly permission: string;

  constructor(permission: string, message?: string, docsUrl?: string) {
    const msg = message ?? `Permission denied: ${permission}`;
    super(ErrorCodes.PERMISSION_DENIED, msg, docsUrl);
    this.name = "PermissionError";
    this.permission = permission;
  }
}

/**
 * The requested tool is not registered.
 *
 * @remarks
 * Thrown when attempting to intercept or execute a tool that has not
 * been registered with the effect engine.
 */
export class ToolNotRegisteredError extends UndoLogError {
  /** The tool name that was not found. */
  readonly toolName: string;

  constructor(toolName: string, message?: string, docsUrl?: string) {
    const msg = message ?? `Tool "${toolName}" is not registered`;
    super(ErrorCodes.TOOL_NOT_REGISTERED, msg, docsUrl);
    this.name = "ToolNotRegisteredError";
    this.toolName = toolName;
  }
}

/**
 * Invalid state transition attempted.
 *
 * @remarks
 * Thrown when an effect is in a state that does not allow the requested
 * transition (e.g. committing an already committed effect).
 */
export class InvalidStateTransitionError extends UndoLogError {
  /** The current state of the effect. */
  readonly currentState: string;
  /** The attempted target state. */
  readonly targetState: string;

  constructor(
    currentState: string,
    targetState: string,
    message?: string,
    docsUrl?: string
  ) {
    const msg = message ?? `Cannot transition from "${currentState}" to "${targetState}"`;
    super(ErrorCodes.INVALID_STATE_TRANSITION, msg, docsUrl);
    this.name = "InvalidStateTransitionError";
    this.currentState = currentState;
    this.targetState = targetState;
  }
}

/**
 * The requested approval was not found.
 *
 * @remarks
 * Thrown when attempting to approve or reject an approval ID that does
 * not exist or has already been processed.
 */
export class ApprovalNotFoundError extends UndoLogError {
  /** The approval ID that was not found. */
  readonly approvalId: string;

  constructor(approvalId: string, message?: string, docsUrl?: string) {
    const msg = message ?? `Approval "${approvalId}" not found`;
    super(ErrorCodes.APPROVAL_NOT_FOUND, msg, docsUrl);
    this.name = "ApprovalNotFoundError";
    this.approvalId = approvalId;
  }
}

/**
 * Rate limit exceeded.
 *
 * @remarks
 * Thrown when the server responds with 429 Too Many Requests and retry
 * has been exhausted or is not enabled.
 */
export class RateLimitError extends UndoLogError {
  /** The number of seconds to wait before retrying. */
  readonly retryAfterSeconds?: number;

  constructor(message?: string, retryAfterSeconds?: number, docsUrl?: string) {
    const msg = message ?? "Rate limit exceeded";
    super(ErrorCodes.RATE_LIMITED, msg, docsUrl);
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * The server returned an unexpected error.
 *
 * @remarks
 * Thrown when the server responds with a 5xx status code.
 */
export class ServerError extends UndoLogError {
  /** The HTTP status code from the server. */
  readonly statusCode: number;

  constructor(statusCode: number, message?: string, docsUrl?: string) {
    const msg = message ?? `Server error (${statusCode})`;
    super(ErrorCodes.SERVER_ERROR, msg, docsUrl);
    this.name = "ServerError";
    this.statusCode = statusCode;
  }
}
