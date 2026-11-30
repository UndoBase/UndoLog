---
title: "Runbooks"
description: "Operational procedures for running the UndoLog engine and proxy."
section: "runbooks"
---
# Runbooks

Operational procedures for running the UndoLog engine and proxy: how to
detect a failure, recover from it, and prevent it from happening again.

| Document | What it covers |
|---|---|
| [Failure modes](failure-modes.md) | Tool, admission, compensation, and infrastructure failures, each with its cause, detection, recovery, and prevention |
| [Engine and saga operations](engine-saga.md) | Effect TTL, the dead-letter queue, the session cache, rate limiting, approval timeouts, and registry age |

For errors raised by the SDKs, see [Troubleshooting](../troubleshooting/README.md).
