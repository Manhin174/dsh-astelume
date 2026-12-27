# Astelume for DSH · v0.4.0

[简体中文](README.zh.md) · [Astelume](https://astelume.cc.cd) · [Web Workbench](https://astelume.cc.cd/client/) · [Client downloads](https://astelume.cc.cd/downloads/client/)

Connect a DSH session to Astelume, choose a model and billing group, and review costs before turning on paid media tools. The plugin targets **DSH 0.4.x** and Node.js **24.9.0+**. It also supports DSH 0.3.x, DSH Go panels and a basic 0.2.x fallback starting at 0.2.2-rc.1. The optional `dsh-unified-model` picker supports 0.7.x and 0.9.x. DSH supplies the runtime peers. The plugin has no third-party runtime dependencies.

## Install or upgrade

Use **GitHub** or the **official Astelume TGZ**. There is no public npm release. The examples target the `web` profile. In the DSH CLI, put `--profile` before `add` and change `web` to the profile you use. DSH Desktop manages its own profile through the application.

### GitHub tag

```sh
dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.4.0
```

### Official archive

```sh
dsh plugin --profile web add https://astelume.cc.cd/astelume/dsh-astelume-0.4.0.tgz
```

To verify before installing, download the [v0.4.0 archive](https://astelume.cc.cd/astelume/dsh-astelume-0.4.0.tgz). Compare its SHA-256 with the matching [GitHub release](https://github.com/Manhin174/dsh-astelume/releases/tag/v0.4.0) or the [official manifest](https://astelume.cc.cd/astelume/dsh-release.json) when its `version` is `0.4.0`. In PowerShell, use `Get-FileHash -Algorithm SHA256 .\dsh-astelume-0.4.0.tgz`. Install the verified file with `dsh plugin --profile web add (Resolve-Path -LiteralPath .\dsh-astelume-0.4.0.tgz).Path`.

**Advanced settings → Check for updates** reads the official manifest only when requested. It displays the version, SHA-256 and copyable upgrade commands. It sends no account credentials and never installs an update. Restart DSH if hot reload is disabled.

## Connect and choose a route

1. Open **Settings → Astelume**. On older hosts, open the Astelume plugin settings. Select **Connect Astelume** and compare the displayed code with the browser approval page. A link and user code are available for remote hosts.
2. Review the requested permissions. Device authorization uses PKCE and a dedicated credential. Access depends on granted scopes, token limits, approved groups and the current server policy. Account, catalog, media and routing permissions are independent.
3. Filter the model list by vendor, name or capability. **Show all** includes future models. Selecting the current catalog creates a fixed list. Choose a model, group, protocol and supported reasoning level in the composer. A session choice stays local to that session.
4. Review the multiplier and observed health. In **Advanced settings**, order groups, adjust per-model rules, ratio and request limits, or inspect the JSON proposal. Saving a routing policy needs `routing:write` and a matching server version. Refresh a stale proposal before saving again.

An ordinary API key supports chat, available vision models and a local model list. You can paste one in settings or set `ASTELUME_API_KEY` on the host for the official endpoint only. Account usage, device routing and media tools require a suitable device grant. Keep credentials out of prompts. Disconnect normally to revoke a device. If you disconnect locally after a failed revocation, check and revoke the old device on the website.

## Costs and streaming

- The account card shows native usage for 24 hours, 7 days or 30 days. Hover a chart bar for its period, amount, tokens and requests. The low-balance reminder defaults to USD 1. Set it to 0 to disable it. Invitation credit is subject to the site's eligibility rules.
- The adapter streams OpenAI Chat, OpenAI Responses, Anthropic and Gemini. DSH 0.4 binds each call to its credential and route snapshot. The host can fit the output cap and offload older images to meet request budgets. Files become deterministic read-only handles containing name, byte count and path. The plugin does not open those paths.
- Anthropic caching defaults on. At most four ephemeral breakpoints cover a long system prompt, the last tool definition and up to two stable history blocks. Disable it in Advanced settings if a channel rejects cache controls. Cache hits and savings depend on the supplier.
- Background requests marked with `purpose` bypass conversation reasoning defaults. The optional economy setting prefers a healthy lower-ratio route within the approved policy. These calls leave session choices unchanged.
- Each model and group keeps up to 20 recent observations in memory, across at most 256 pairs. Dots summarize success and first-token latency. A 429 or server error may suggest a healthy alternative. The adapter makes **zero automatic paid retries**.
- Native DSH controls keep the team icon and support continuable subagents. With `dsh-unified-model@0.9.2` the composer forwards the host's Agent Teams control, reasoning slider and structured billing group. DSH Go exposes usage and manual update checks in **Account**, and routing, health and the auxiliary economy setting in **Models**.

## Paid media and recovery

Image, video and audio start **off**. Each requires its own user confirmation in Settings, bound to the connection, config version and capability snapshot. Enabling images leaves video and audio unchanged. A paid tool appears only while its switch is on and the selected capabilities are authorized and current. An agent cannot enable a paid switch. A previous 0.3 configuration keeps its image preference.

| Tools | Purpose |
| --- | --- |
| `astelume_settings` | Read settings, `read_usage` with `day`, `week` or `month`, `read_health`, refresh, save preferences, propose or save authorized routing |
| `astelume_media_catalog` | Inspect current offers, optionally by `image`, `video` or `audio` |
| `astelume_media_get`, `astelume_media_attempt` | Read an existing job by numeric `id` or check a SHA-256 `attempt_id` |
| `astelume_image_catalog`, `astelume_image_get`, `astelume_image_attempt` | Image-only compatibility tools |
| `astelume_image_generate`, `astelume_video_generate`, `astelume_audio_generate` | Submit a single explicitly requested job for the enabled kind |

Read the catalog before submitting. Use an exact `capability_id`, a stable `intent_id` and only listed parameters. Video duration, reference images, speech voices, output formats and speeds depend on the offer. A bounded `max_quota` is a ceiling in native units. A `native_usage` offer has no independent total bound. Missing settlement data means unknown. Catalog availability does not prove supplier success.

A submission reserves its attempt before transport. Keep the returned `attempt_id` and job ID. For an asynchronous job, poll `astelume_media_get`. After a timeout or unknown outcome, use `astelume_media_attempt` and **never submit again or create a replacement intent**. An absent job does not prove that no charge occurred. Recovery remains available after switching off generation, subject to the original device authorization.

Images use `saveImages`. Video and audio use the host's `saveFiles` or the RC's `saveFile`. If storage is unavailable, the result gives a read-only retrieval hint. Downloads use approved MIME types and a 32 MiB limit per artifact. All tools are independent of the shell execution host.

## Verify the GitHub source checkout

```sh
npm run build
npm run check
npm test
npm pack --ignore-scripts --dry-run
```

The build assembles `client.js` from `src/client/`. Checks detect bundle drift and syntax errors. Tests use local fixtures and require no gateway account. Desktop and mobile rendering, live deployment and paid supplier behavior require separate acceptance.
