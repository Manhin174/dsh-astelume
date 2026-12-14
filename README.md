# Astelume for DSH (`dsh-astelume`)

English | [中文](README.zh.md)

Independent, zero-dependency DeepSeek Harness (DSH) Host/Client provider plugin for [Astelume](https://astelume.cc.cd), supporting **DSH `0.3.x` and `0.2.x`**, one-click PKCE device authorization (plus optional API Key / `ASTELUME_API_KEY` fallback), non-intrusive DSH 0.3 model-menu group/protocol selection, optional `dsh-unified-model` integration, DSH Go native panels, day/week/month usage overview, vision input, and image tools.

## Key Features

- **One-Click Device Authorization & API Key Fallback**: Click **Connect Astelume** in **Settings → Astelume** (DSH 0.3) or Plugin Settings (DSH 0.2) to request standard scopes and launch your system browser directly to the prefilled authorization page (`verification_uri_complete`), with copyable link & code fallback for headless/remote environments. Power users can alternatively paste an ordinary API Key or set `ASTELUME_API_KEY` (default official endpoint only).
- **DSH 0.3 & 0.2 Dual Compatibility**:
  - **Host WebServer**: Automatically uses DSH 0.3 native `auth: 'required'` (`server.authorize`/`authPolicy`) and falls back to DSH 0.2 `connection.requestRejection` + Origin checks, strictly failing closed (`503 HOST_AUTH_UNAVAILABLE`) if neither is present.
  - **Settings & Model Picker**: Registers top-level `settings.section` (`Astelume`) on DSH 0.3 alongside `plugins.bundle.config` on DSH 0.2. In the composer, seamlessly integrates with optional `dsh-unified-model`, falls back to DSH 0.3 native `conversation.input.model.options` / `.pane` group & protocol menus without hijacking other plugins, and preserves the standalone multi-level picker on DSH 0.2.
- **3-Card Minimal Settings + Usage Overview**:
  1. **Account & Connection**: Balance (`quota_per_unit` + native `SITE_QUOTA`), recharge/invitation shortcuts, safe disconnect, and **Day / Week / Month** spending, token, request, and per-model share overview.
  2. **Model Visibility**: Search + instant-save whitelist (`replace()` updates DSH immediately).
  3. **Image Generation**: Single trusted switch + authorized image model/group checkboxes (agent tools can never turn paid image spending on).
  4. **Advanced (Collapsed)**: Custom HTTPS/loopback service URL (locked while connected so credentials never cross origins), scoped routing policy editor, diagnostics, and local-only recovery.
- **4-Protocol Streaming, Vision & Session Affinity**: Supports `openai`, `openai-response`, `anthropic`, and `gemini` with `X-Astelume-Group` narrowing, per-session channel affinity (`sessionId` → `prompt_cache_key` / `metadata.user_id` / `X-Session-Id`), deterministic 64-char `wireCallId` normalization, Gemini JSON Schema sanitization, Anthropic `redacted_thinking` replay, and multimodal vision input.
- **DSH Go Native Panels**: Automatically registers `account` (connect/code/balance/usage/disconnect) and `models` (per-session model/group/protocol switching) sheets when running on a DSH Go host.

---

## Requirements

- **DSH**: `>= 0.2.2-rc.1` (recommended `0.3.0-rc` or newer)
- **Node.js**: `>= 24.9.0`
- **Astelume Account**: [https://astelume.cc.cd](https://astelume.cc.cd)

---

## Installation

### Option 1: GitHub (recommended)

In DSH **Plugins**, enter `github:Manhin174/dsh-astelume#v0.3.0`. This version is not published to the npm registry.

Or run the command for your DSH version:

```bash
# DSH 0.3
dsh plugin add github:Manhin174/dsh-astelume#v0.3.0
# DSH 0.2 (web profile)
dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.3.0
```

### Option 2: Local TGZ

Download [dsh-astelume-0.3.0.tgz](https://astelume.cc.cd/astelume/dsh-astelume-0.3.0.tgz) from Astelume or [GitHub Releases](https://github.com/Manhin174/dsh-astelume/releases/tag/v0.3.0). Verify the SHA-256 against the release checksums, then run from the download directory:

```bash
dsh plugin --profile web add ./dsh-astelume-0.3.0.tgz
```

---

## 3-Step Quickstart

1. Install `dsh-astelume` and restart DSH (if HMR is off).
2. Open **Settings → Astelume** (DSH 0.3) or **Plugins → Astelume** (DSH 0.2) and click **Connect Astelume**.
3. Confirm the matching code in the opened browser tab and approve — DSH connects automatically with all your usable groups ready to pick in the model menu.

> **Using an Ordinary API Key / `ASTELUME_API_KEY`**: Expand **Use an API key instead** (or export `ASTELUME_API_KEY` on the Host for `https://astelume.cc.cd`). Ordinary keys support chat, vision, and local model whitelists; device-only features (balance, day/week/month usage, image tools, and device routing) stay isolated to PKCE device grants.

---

## Development & Verification

```bash
npm run build                        # Assemble client.js from src/client/*
npm run check                        # Syntax check all JS/MJS files & verify zero bundle drift
npm test                             # Run Node built-in test suite
npm pack --ignore-scripts --dry-run  # Preview npm tarball file list
```

### Verification Boundaries

This package contains no auto-deployment or paid-request test scripts and never reads or modifies `dsh-neartoken`. Offline unit tests verify Host, Client, DSH 0.2/0.3 mocks, and DSH Go view-v2 projections; live DSH Desktop / DSH Go rendering requires running inside the actual host app.
