---
title: "Design"
description: "Design studies behind UndoLog's architecture decisions."
section: "design"
---
# Design

Design studies behind UndoLog's architecture decisions. The
[architecture decision records](../adr/README.md) record what was decided;
these documents hold the analysis.

| Document | What it covers |
|---|---|
| [Multi-region strategy](multi-region-strategy.md) | A Kafka write-ahead log, conflict resolution, and a cost estimate for multi-region active-active |
| [State machine verification](state-machine-verification.md) | TLA+ model check results for the effect and session state machines |
