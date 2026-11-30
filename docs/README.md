---
title: "UndoLog documentation"
description: "This directory follows the [Diátaxis framework](https://diataxis.fr/) with four documentation layers, tutorials, how-to guides, reference, and explanation, plus architecture decision records and contributing guides."
section: "README.md"
---
# UndoLog documentation

This directory follows the [Diátaxis framework](https://diataxis.fr/) with four documentation layers, tutorials, how-to guides, reference, and explanation, plus architecture decision records and contributing guides.

| Section | Layer | Entrypoint |
|---|---|---|
| [Getting Started](getting-started/quickstart.md) | Tutorials | Start here to run UndoLog locally in under 10 minutes |
| [Guides](guides/annotating-tools.md) | How-to guides | Practical steps for specific tasks |
| [Troubleshooting](troubleshooting/README.md) | How-to guides | What each SDK error means and how to resolve it |
| [Runbooks](runbooks/README.md) | How-to guides | Recovering from engine and proxy failures |
| [Reference](reference/api/python-sdk.md) | Reference | Technical API and configuration details |
| [Explanation](explanation/safety-model.md) | Explanation | Design rationale and background |
| [Design](design/README.md) | Explanation | Design studies behind the architecture decisions |
| [Architecture Decisions](adr/0001-rust-for-effect-engine.md) | Decisions | Record of architectural choices |
| [Contributing](contributing/CONTRIBUTING.md) | Project guides | How to contribute to UndoLog |

The dashboard application in `apps/dashboard` is experimental and not yet part of the documented surface.
