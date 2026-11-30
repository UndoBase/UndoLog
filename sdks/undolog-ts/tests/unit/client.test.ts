import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { UndoLogClient } from "../../src/client.js";
import { ToolTier } from "../../src/tier.js";
import {
  AuthenticationError,
  AwaitingApprovalError,
  MissingSessionError,
  NotFoundError,
  TimeoutError,
  UndoLogError,
  ValidationError,
} from "../../src/errors.js";
import { UndoLogSession, runWithSession } from "../../src/session.js";

function proxyInterceptResponse(
  overrides?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    status: "executed",
    effect_id: "eff_001",
    result: { ok: true },
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let client: UndoLogClient;

beforeEach(() => {
  vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function buildDefaultParams(overrides?: Record<string, unknown>) {
  return {
    toolName: "send_email",
    args: { to: "user@example.com", subject: "Hello" },
    tier: ToolTier.Safe,
    sessionId: "00000000-0000-0000-0000-000000000000",
    stepIndex: 0,
    ...overrides,
  };
}

function parseRequestBody(): Record<string, unknown> {
  const callBody = (vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).body;
  return JSON.parse(callBody as string) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Constructor
// ---------------------------------------------------------------------------

describe("constructor", () => {
  it("creates a client with the default HTTP client when none is provided", () => {
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });
    expect(client).toBeInstanceOf(UndoLogClient);
  });

  it("uses a pre-configured HTTP client when httpClient is provided", () => {
    const mockHttpClient = { request: vi.fn() };
    client = new UndoLogClient({ baseUrl: "http://localhost:8080", httpClient: mockHttpClient });
    expect(client).toBeInstanceOf(UndoLogClient);
  });
});

// ---------------------------------------------------------------------------
// intercept() - normal paths
// ---------------------------------------------------------------------------

describe("intercept()", () => {
  it("sends POST /mcp/tool_call and returns an effect record for executed status", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.intercept(buildDefaultParams());

    expect(result.effectId).toBe("eff_001");
    expect(result.status).toBe("pending");
    expect(result.sessionId).toBe("00000000-0000-0000-0000-000000000000");
    expect(result.toolName).toBe("send_email");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/mcp/tool_call",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("sends session_id, tool_name, step_index, and args in the body", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.intercept(buildDefaultParams());

    const body = parseRequestBody();
    expect(body.session_id).toBe("00000000-0000-0000-0000-000000000000");
    expect(body.step_index).toBe(0);
    expect(body.tool_name).toBe("send_email");
    expect(body.args).toEqual({ to: "user@example.com", subject: "Hello" });
    expect(body.tool_version).toBe("1.0.0");
  });

  it("does not send tier, signature, or compensation to the proxy", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.intercept(buildDefaultParams());

    const body = parseRequestBody();
    expect(body).not.toHaveProperty("tier");
    expect(body).not.toHaveProperty("signature");
    expect(body).not.toHaveProperty("compensation");
  });

  it("uses explicit sessionId and stepIndex when provided", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.intercept({
      toolName: "test",
      args: {},
      tier: ToolTier.Safe,
      sessionId: "00000000-0000-4000-a000-000000000001",
      stepIndex: 42,
    });

    const body = parseRequestBody();
    expect(body.session_id).toBe("00000000-0000-4000-a000-000000000001");
    expect(body.step_index).toBe(42);
  });

  it("uses active session context when no explicit sessionId or stepIndex", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const session = new UndoLogSession({ sessionId: "00000000-0000-4000-a000-000000000002" });

    await runWithSession(session, () =>
      client.intercept({
        toolName: "test",
        args: {},
        tier: ToolTier.Safe,
      }),
    );

    const body = parseRequestBody();
    expect(body.session_id).toBe("00000000-0000-4000-a000-000000000002");
    expect(body.step_index).toBe(0);
    expect(session.stepIndex).toBe(1);
  });

  it("auto-increments the session step index across multiple intercepts", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(jsonResponse(proxyInterceptResponse())),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const session = new UndoLogSession({ sessionId: "00000000-0000-4000-a000-000000000003" });

    await runWithSession(session, async () => {
      await client.intercept({ toolName: "a", args: {}, tier: ToolTier.Safe });
      await client.intercept({ toolName: "b", args: {}, tier: ToolTier.Safe });
    });

    const firstBody = JSON.parse(
      (vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    const secondBody = JSON.parse(
      (vi.mocked(fetch).mock.calls[1]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;

    expect(firstBody.step_index).toBe(0);
    expect(firstBody.tool_name).toBe("a");
    expect(secondBody.step_index).toBe(1);
    expect(secondBody.tool_name).toBe("b");
    expect(session.stepIndex).toBe(2);
  });

  it("does not auto-increment when explicit stepIndex is provided", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const session = new UndoLogSession({ sessionId: "00000000-0000-4000-a000-000000000004" });

    await runWithSession(session, () =>
      client.intercept({
        toolName: "a",
        args: {},
        tier: ToolTier.Safe,
        stepIndex: 5,
      }),
    );

    expect(session.stepIndex).toBe(0);
    const body = parseRequestBody();
    expect(body.step_index).toBe(5);
  });

  it("throws MissingSessionError when no session context and no explicit sessionId", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await expect(
      client.intercept({
        toolName: "test",
        args: {},
        tier: ToolTier.Safe,
      }),
    ).rejects.toThrow(MissingSessionError);
  });

  it("allocates monotonic stepIndex when explicit sessionId is used without session", async () => {
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(jsonResponse(proxyInterceptResponse())),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });
    const explicitId = "550e8400-e29b-41d4-a716-446655440099";

    const r1 = await client.intercept({
      toolName: "step_a",
      args: {},
      tier: ToolTier.Safe,
      sessionId: explicitId,
    });
    const r2 = await client.intercept({
      toolName: "step_b",
      args: {},
      tier: ToolTier.Safe,
      sessionId: explicitId,
    });

    expect(r1.stepIndex).toBe(0);
    expect(r2.stepIndex).toBe(1);
  });

  it("returns committed status for replayed proxy response", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(proxyInterceptResponse({ status: "replayed" })),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.intercept(buildDefaultParams());

    expect(result.status).toBe("committed");
  });

  it("keeps the proxy's cached `result` on a replay", async () => {
    const cached = { success: true, output: { ticketId: "tkt_1" }, duration_ms: 4 };
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(proxyInterceptResponse({ status: "replayed", result: cached })),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.intercept(buildDefaultParams());

    expect(result.cachedResult).toEqual(cached);
  });

  it("prefers `cached_result` over `result` on a replay, as the Python client does", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(
        proxyInterceptResponse({
          status: "replayed",
          cached_result: { success: true, output: "engine" },
          result: { success: true, output: "proxy" },
        }),
      ),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.intercept(buildDefaultParams());

    expect(result.cachedResult).toEqual({ success: true, output: "engine" });
  });

  it("does not set cachedResult when the call executes", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.intercept(buildDefaultParams());

    expect(result.status).toBe("pending");
    expect("cachedResult" in result).toBe(false);
  });

  it("throws AwaitingApprovalError for pending_approval proxy response", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ status: "pending_approval", approval_id: "aprv_001" }),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client
      .intercept(buildDefaultParams({ tier: ToolTier.Irreversible }))
      .catch((e) => e);

    expect(err).toBeInstanceOf(AwaitingApprovalError);
    expect((err as AwaitingApprovalError).toolName).toBe("send_email");
    expect((err as AwaitingApprovalError).approvalId).toBe("aprv_001");
    expect((err as AwaitingApprovalError).args).toEqual({
      to: "user@example.com",
      subject: "Hello",
    });
  });
});

// ---------------------------------------------------------------------------
// intercept() - error mapping
// ---------------------------------------------------------------------------

describe("intercept() error mapping", () => {
  it("maps HTTP 401 to AuthenticationError with reason invalid", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "bad key" }, 401));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).reason).toBe("invalid");
  });

  it("maps HTTP 401 to AuthenticationError with reason expired when body indicates token expiry", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ message: "token expired" }, 401),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).reason).toBe("expired");
  });

  it("maps HTTP 401 to reason invalid when body has no expiry keywords", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ message: "unauthorized access" }, 401),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).reason).toBe("invalid");
  });

  it("maps HTTP 401 to reason invalid when body is empty", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({}, 401));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).reason).toBe("invalid");
  });

  it("maps HTTP 403 to AuthenticationError with reason forbidden", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ error: "token expired" }, 403));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).reason).toBe("forbidden");
  });

  it("maps HTTP 404 to NotFoundError", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "not found" }, 404));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as NotFoundError).resourceType).toBe("endpoint");
    expect((err as NotFoundError).resourceId).toContain("/mcp/tool_call");
  });

  it("maps HTTP 409 to UndoLogError with code CONFLICT", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "conflict" }, 409));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("CONFLICT");
  });

  it("maps HTTP 400 to UndoLogError with code CLIENT_ERROR", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "bad request" }, 400));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("CLIENT_ERROR");
  });

  it("maps HTTP 500 to UndoLogError with code SERVER_ERROR", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "internal error" }, 500));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 0 });

    const err = await client.intercept(buildDefaultParams()).catch((e) => e);
    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("SERVER_ERROR");
  });
});

// ---------------------------------------------------------------------------
// getEffect / getSession query methods
// ---------------------------------------------------------------------------

describe("getEffect", () => {
  it("sends GET and returns typed EffectRecord", async () => {
    const effectData = {
      effectId: "eff_123",
      status: "committed",
      toolName: "send_email",
      tier: "compensable",
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      stepIndex: 0,
      args: { to: "alice@example.com" },
      createdAt: "2026-01-01T00:00:00Z",
    };
    vi.mocked(fetch).mockResolvedValue(jsonResponse(effectData));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.getEffect("eff_123");

    expect(result.effectId).toBe("eff_123");
    expect(result.status).toBe("committed");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/v1/effects/eff_123",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("maps 404 to NotFoundError", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "not found" }, 404));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.getEffect("eff_unknown").catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundError);
  });
});

describe("getSession", () => {
  it("sends GET and returns typed SessionRecord", async () => {
    const sessionData = {
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      stepCount: 5,
      createdAt: "2026-01-01T00:00:00Z",
      metadata: {},
    };
    vi.mocked(fetch).mockResolvedValue(jsonResponse(sessionData));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.getSession("550e8400-e29b-41d4-a716-446655440000");

    expect(result.sessionId).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(result.stepCount).toBe(5);
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/v1/sessions/550e8400-e29b-41d4-a716-446655440000",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("maps 404 to NotFoundError", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "not found" }, 404));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.getSession("00000000-0000-0000-0000-000000000000").catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundError);
  });
});

// ---------------------------------------------------------------------------
// intercept() - retry behavior
// ---------------------------------------------------------------------------

describe("intercept() retry behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries on 429 and succeeds on second attempt", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ error: "rate limited" }, 429))
      .mockResolvedValueOnce(jsonResponse(proxyInterceptResponse()));

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 1 });

    const promise = client.intercept(buildDefaultParams());
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    expect(result.effectId).toBe("eff_001");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("retries on 503 and succeeds on second attempt", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503))
      .mockResolvedValueOnce(jsonResponse(proxyInterceptResponse()));

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 1 });

    const promise = client.intercept(buildDefaultParams());
    await vi.advanceTimersByTimeAsync(3000);
    const result = await promise;

    expect(result.effectId).toBe("eff_001");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("does not retry on network error for mutating requests", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockRejectedValue(new TypeError("fetch failed"));

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 2 });

    const promise = client.intercept(buildDefaultParams()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(15000);
    const err = await promise;

    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("NETWORK_ERROR");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry PUT on network error", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockRejectedValue(new TypeError("fetch failed"));

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 2 });

    const promise = client.fail("eff_001", "error").catch((e) => e);
    await vi.advanceTimersByTimeAsync(15000);
    const err = await promise;

    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("NETWORK_ERROR");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("retries GET on network error up to maxRetries", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockRejectedValue(new TypeError("fetch failed"));

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 2 });

    const promise = client.getEffect("eff_001").catch((e) => e);
    await vi.advanceTimersByTimeAsync(15000);
    const err = await promise;

    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("NETWORK_ERROR");
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("exhausts retries on persistent 429 and throws last error", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockImplementation(() =>
      Promise.resolve(jsonResponse({ error: "rate limited" }, 429)),
    );

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 2 });

    const promise = client.intercept(buildDefaultParams()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(15000);
    const err = await promise;

    expect(err).toBeInstanceOf(UndoLogError);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("does not retry on non-retryable 4xx", async () => {
    const mockFetch = vi.mocked(fetch);
    mockFetch.mockResolvedValue(jsonResponse({ message: "bad request" }, 400));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080", maxRetries: 3 });

    await expect(client.intercept(buildDefaultParams())).rejects.toThrow(UndoLogError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("throws TimeoutError when the request exceeds the deadline", async () => {
    vi.mocked(fetch).mockImplementation(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal as AbortSignal | undefined;
          signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted", "AbortError"));
          });
        }),
    );

    client = new UndoLogClient({ baseUrl: "http://localhost:8080", timeout: 50 });

    const promise = client.intercept(buildDefaultParams()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(100);
    const err = await promise;

    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).timeoutMs).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// intercept() - concurrent stepIndex allocation
// ---------------------------------------------------------------------------

describe("intercept() concurrent stepIndex allocation", () => {
  it("produces distinct step indices for concurrent calls with same session", async () => {
    const session = new UndoLogSession({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
    });
    let callCount = 0;
    vi.mocked(fetch).mockImplementation(() => {
      callCount++;
      return Promise.resolve(
        jsonResponse({ ...proxyInterceptResponse(), effect_id: `eff_${callCount}` }),
      );
    });
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const params = {
      toolName: "send_email",
      args: { to: "user@example.com", subject: "Hello" },
      tier: ToolTier.Safe,
    };
    const [result1, result2] = await runWithSession(session, () =>
      Promise.all([
        client.intercept(params),
        client.intercept(params),
      ]),
    );

    expect(result1.stepIndex).not.toBe(result2.stepIndex);
    expect(result1.sessionId).toBe(session.sessionId);
    expect(result2.sessionId).toBe(session.sessionId);
  });
});

// ---------------------------------------------------------------------------
// commit()
// ---------------------------------------------------------------------------

describe("commit()", () => {
  it("PUTs to /effects/{effectId}/commit and returns the updated record", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ effectId: "eff_001", status: "committed" }),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.commit("eff_001");

    expect(result.status).toBe("committed");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/effects/eff_001/commit",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("sends an empty body when called without options", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ effectId: "eff_001", status: "committed" }));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.commit("eff_001");

    expect(parseRequestBody()).toEqual({});
  });

  it("sends the result in the Python SDK's ToolResult envelope with the session ID", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ effectId: "eff_001", status: "committed" }));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.commit("eff_001", { result: { ticketId: "tkt_1" }, sessionId: "sess_1" });

    expect(parseRequestBody()).toEqual({
      session_id: "sess_1",
      result: { success: true, output: { ticketId: "tkt_1" } },
    });
  });

  it("sends an undefined result as null output so it survives JSON", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ effectId: "eff_001", status: "committed" }));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.commit("eff_001", { result: undefined });

    expect(parseRequestBody()).toEqual({ result: { success: true, output: null } });
  });

  it("gracefully handles 404 (proxy already committed inline)", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "not found" }, 404));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.commit("eff_001");

    expect(result.status).toBe("committed");
    expect(result.effectId).toBe("eff_001");
  });

  it("propagates non-404 HTTP errors from the server", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "unauthorized" }, 401));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.commit("eff_001").catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
  });
});

// ---------------------------------------------------------------------------
// fail()
// ---------------------------------------------------------------------------

describe("fail()", () => {
  it("PUTs to /effects/{effectId}/fail with error message", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ effectId: "eff_001", status: "failed" }),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.fail("eff_001", "Something went wrong");

    expect(result.status).toBe("failed");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/effects/eff_001/fail",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ error: "Something went wrong" }),
      }),
    );
  });

  it("gracefully handles 404 (proxy already failed inline)", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "not found" }, 404));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.fail("eff_001", "error");

    expect(result.status).toBe("failed");
    expect(result.effectId).toBe("eff_001");
  });

  it("propagates non-404 HTTP errors from the server", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "unauthorized" }, 401));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.fail("eff_001", "error").catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
  });
});

// ---------------------------------------------------------------------------
// approve()
// ---------------------------------------------------------------------------

describe("approve()", () => {
  it("POSTs to /approvals/{id}/approve", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ effectId: "eff_001", status: "approved" }),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.approve("eff_001");

    expect(result.status).toBe("approved");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/approvals/eff_001/approve",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("propagates HTTP errors from the server", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "conflict" }, 409));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.approve("eff_001").catch((e) => e);
    expect(err).toBeInstanceOf(UndoLogError);
    expect((err as UndoLogError).code).toBe("CONFLICT");
  });
});

// ---------------------------------------------------------------------------
// reject()
// ---------------------------------------------------------------------------

describe("reject()", () => {
  it("POSTs to /approvals/{id}/reject", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ effectId: "eff_001", status: "rejected" }),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const result = await client.reject("eff_001");

    expect(result.status).toBe("rejected");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:8080/approvals/eff_001/reject",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("includes reason in the body when provided", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ effectId: "eff_001", status: "rejected" }),
    );
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    await client.reject("eff_001", "User declined");

    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ reason: "User declined" }),
      }),
    );
  });

  it("propagates HTTP errors from the server", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "forbidden" }, 403));
    client = new UndoLogClient({ baseUrl: "http://localhost:8080" });

    const err = await client.reject("eff_001").catch((e) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).reason).toBe("forbidden");
  });

  it("throws ValidationError for an invalid sessionId", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    const invalidIds = ["not-a-uuid", "", "123", "550e8400-e29b-41d4-a716-44665544000g"];

    for (const id of invalidIds) {
      const err = await client.intercept({
        ...buildDefaultParams(),
        sessionId: id,
      }).catch((e) => e);
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).field).toBe("sessionId");
    }
  });

  it("accepts valid UUID sessionId", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(proxyInterceptResponse()));
    const validId = "550e8400-e29b-41d4-a716-446655440000";

    const result = await client.intercept({
      ...buildDefaultParams(),
      sessionId: validId,
    });
    expect(result.sessionId).toBe(validId);
  });
});
