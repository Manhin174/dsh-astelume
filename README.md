# Astelume for DSH (`dsh-astelume`)

Independent, zero-dependency DSH Host/Client provider integration for [Astelume](https://astelume.cc.cd) with PKCE device authorization, scoped grants, multi-level model selection, vision input, image generation tools, and versioned routing preferences.

## Features

- **Scoped PKCE Device Authorization**: Uses a dedicated `dsh-astelume` credential record with S256 PKCE, Host-only nonce/device codes, and explicit scope selection (`inference`, `account:read`, `catalog:read`, `media`, `routing:write`).
- **Multi-Level Composer Model Picker**: Collapses Astelume routes into a clean **Model → Group → Protocol → Reasoning Effort** picker in `conversation.input.model`, while preserving full parity for all other DSH providers.
- **Vision & 4-Protocol Streaming**: Supports `openai`, `openai-response`, `anthropic`, and `gemini` streaming with `X-Astelume-Group` narrowing, Gemini JSON Schema sanitization, Anthropic `redacted_thinking` replay, vision image inputs on multimodal models, and canonical DSH error classification (`CONTEXT_WINDOW_EXCEEDED`, `QUOTA`, `EMPTY_RESPONSE`, secret redaction).
- **Short-TTL Admission Cache**: Coalesces concurrent `routeFor` checks and caches admissions for 30s (invalidated immediately on refresh, config/routing writes, auth errors, or credential changes), while remaining strictly fail-closed on errors.
- **Card-Based Settings UI & `.5`/`.6` Compatibility**: Displays converted account balances alongside native `SITE_QUOTA`, interactive routing group chips, one-click user code copying, and seamless degradation on `.5` legacy backends without false-alarm errors.
- **Safe Image Tools & Revocation**: Durable owner-bound reservation before image POSTs (never replaying unknown outcomes), server-first device revocation, and separate acknowledged local-only disconnect recovery.

## Development & Verification

```bash
npm run build   # Assemble client.js from src/client/*
npm run check   # Syntax check all JS/MJS files and verify zero bundle drift
npm test        # Run Node test suite
npm pack --ignore-scripts --dry-run
```

## Verification Boundaries

This package is not an installation, deployment, production, paid-request, or account-management script. It does not read or modify `dsh-neartoken`. Live DSH Desktop rendering and authenticated end-to-end streaming remain unverified in offline unit runs.
