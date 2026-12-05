# Astelume for DSH (`dsh-astelume`)

English | [中文](README.zh.md)

Independent, zero-dependency DSH Host/Client provider integration for [Astelume](https://astelume.cc.cd) with PKCE device authorization, scoped grants, a multi-level model picker, vision input, image generation tools, and versioned routing preferences.

## Features

- **Scoped PKCE Device Authorization**: Uses a dedicated `dsh-astelume` credential record with S256 PKCE, Host-only `device_code` / `code_verifier` / `nonce` / API keys, and explicit scope selection (`inference`, `account:read`, `catalog:read`, `media`, `routing:write`).
- **Multi-Level Composer Model Picker**: Collapses Astelume routes into a clean **Model → Group → Protocol → Reasoning Effort** picker in `conversation.input.model` (`priority: -5`), while preserving full parity for all other DSH providers.
- **Vision & 4-Protocol Streaming**: Supports `openai`, `openai-response`, `anthropic`, and `gemini` streaming with `X-Astelume-Group` narrowing, Gemini JSON Schema sanitization, Anthropic `redacted_thinking` replay, vision image inputs on multimodal models, and canonical DSH error classification (`CONTEXT_WINDOW_EXCEEDED`, `QUOTA`, `EMPTY_RESPONSE`, secret redaction).
- **Short-TTL Admission Cache**: Coalesces concurrent `routeFor` checks and caches admissions for 30s (invalidated immediately on refresh, config/routing writes, `401/403`, or credential changes), while remaining strictly fail-closed on errors.
- **Card-Based Settings UI & `.5`/`.6` Compatibility**: Displays converted account balances alongside native `SITE_QUOTA`, interactive routing group chips, one-click user code copying, model whitelist controls, and seamless degradation on `.5` legacy backends without false-alarm errors.
- **Safe Image Tools & Revocation**: Durable owner-bound reservation before image POSTs (never replaying unknown outcomes), server-first device revocation, and separate acknowledged local-only disconnect recovery.

---

## Requirements

- **DSH**: `>= 0.2.2-rc.1` (`@deepseek-ai/dsh-credentials`, `@deepseek-ai/dsh-llm`)
- **Node.js**: `>= 24.9.0`
- **Astelume Account**: [https://astelume.cc.cd](https://astelume.cc.cd)

---

## Installation

### Option 1: Install via DSH Plugins Page (Recommended)

1. Open DSH Web / Desktop and navigate to **Plugins** in the sidebar.
2. Add an external bundle using the GitHub spec:
   ```text
   github:Manhin174/dsh-astelume
   ```
3. Install and enable `dsh-astelume`. Restart DSH if HMR is disabled.

### Option 2: Pin a Release Tag

```text
github:Manhin174/dsh-astelume#v0.2.0
```

### Option 3: Local Source Link (`link:`)

```bash
git clone https://github.com/Manhin174/dsh-astelume.git
cd dsh-astelume
npm run build
npm run check
npm test
```

Then add `link:<absolute-path-to-dsh-astelume>` to your DSH profile dependencies and restart DSH when HMR is off.

---

## Usage Guide

1. **Authorize Device**: Open **Plugin Settings → Astelume**, choose scopes (`inference`, `account:read`, `catalog:read`, `media`, `routing:write`), click **Connect with device authorization**, copy the `user_code`, and approve it on `https://astelume.cc.cd`.
2. **Account & Usage**: View converted balance (via `quota_per_unit`) with native `SITE_QUOTA`, device usage, granted scopes, and quick links to recharge/invitation pages.
3. **Model Picker & Whitelist**: Use the composer's model selector to drill down **Model → Group → Protocol → Effort**, or configure an explicit model whitelist and default route in Settings.
4. **Vision Input**: Multimodal models (declared by `input_modalities` or mainstream vision families) accept DSH image attachments across all 4 protocols; text-only models fail closed with `INPUT_MODALITY_UNVERIFIED` before transport.
5. **Image Generation**: Requires `media` + `catalog:read` scopes, saved preferences without unsaved drafts, and explicit two-step user confirmation in Settings (`Enable image generation` → `Confirm image capability and spending preference`).
6. **Routing Policy**: On `.6` backends with `routing:write`, load and edit `fixed` / `auto` / `custom` policies within device approval bounds; on `.5` legacy backends, routing stays proposal-only without false error banners.

### Built-in Agent Tools

| Tool | Purpose | Concurrency Safe |
|---|---|---|
| `astelume_settings` | Read/refresh status, save preferences, validate/save scoped routing | `read`, `refresh`, `propose_routing` |
| `astelume_image_catalog` | Inspect authorized image models, sizes, qualities, counts, and limits | Yes |
| `astelume_image_generate` | Submit one user-requested image job with durable idempotency reservation | No |
| `astelume_image_get` | Read-only status lookup and DSH attachment retrieval by job `id` | Yes |
| `astelume_image_attempt` | Read-only reconciliation by SHA-256 `attempt_id` | Yes |

### Troubleshooting

- `VERSION_CONFLICT`: Refresh status and review your draft before saving again.
- `DSH_SCOPE_REQUIRED` / `CATALOG_SCOPE_REQUIRED`: Reauthorize the device with the needed scope.
- `DEVICE_EXPIRED` / `AUTH_REQUIRED`: Try **Revoke this device** first; if server revocation is unreachable or rejected, use **Disconnect locally to rebind…**, acknowledge unknown server revocation, and verify the old device on Astelume.
- `IMAGE_UNKNOWN_ATTEMPT_FROZEN`: Inspect the existing attempt via `astelume_image_attempt` instead of submitting a new generation.

---

## Development & Verification

```bash
npm run build                        # Assemble client.js from src/client/*
npm run check                        # Syntax check 33 JS/MJS files & verify zero bundle drift
npm test                             # Run Node test suite
npm pack --ignore-scripts --dry-run  # Preview tarball contents
```

## Verification Boundaries

This package is not an installation, deployment, production, paid-request, or account-management script. It does not read or modify `dsh-neartoken`. Live DSH Desktop rendering and authenticated end-to-end streaming remain unverified in offline unit runs.
