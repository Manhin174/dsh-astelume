import { MEDIA_KINDS, PluginError, object, text } from './contract.js';

const recordSchema = { type: 'object', additionalProperties: true };
const input = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const attachmentSchema = input({
  attachmentId: { type: 'string', description: 'Durable DSH image attachment ID. URLs and file paths are refused.' },
  mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
  bytes: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' }, name: { type: 'string' },
}, ['attachmentId', 'mediaType', 'bytes', 'width', 'height']);

export function renderResult(_args, value) {
  const content = [{ type: 'text', text: JSON.stringify(value) }];
  for (const image of value.images ?? []) if (image.attachment) content.push({ type: 'image', attachment: image.attachment });
  for (const file of value.files ?? []) if (file.attachment) content.push({ type: 'file', attachment: file.attachment });
  return content;
}

const actions = {
  read: 'Astelume account and models', refresh: 'Refresh Astelume account', read_usage: 'Astelume usage', read_health: 'Astelume group health',
  save_preferences: 'Save Astelume preferences', propose_routing: 'Review Astelume routing', save_routing: 'Save Astelume routing',
};
const reads = ['read', 'refresh', 'read_usage', 'read_health', 'propose_routing'];
const clean = value => text(value, 255) && !/(?:\bsk-|bearer\s|code_verifier|device_code|idempotency-key|:\/\/)/i.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const labels = { catalog: 'capabilities', get: 'job', attempt: 'attempt' };

function titleFor(name, args) {
  if (name === 'astelume_settings') return typeof args?.action === 'string' && Object.hasOwn(actions, args.action) ? actions[args.action] : 'Astelume settings';
  const [, kind, action] = name.split('_');
  if (action === 'generate') return `Generate Astelume ${kind}`;
  return `Astelume ${kind} ${labels[action]}`;
}

function presentationMeta(_args, value) {
  const meta = {};
  if (Array.isArray(value.catalog)) meta.models = value.catalog.length;
  if (Array.isArray(value.health)) meta.groups = value.health.length;
  if (typeof value.connected === 'boolean') meta.connected = value.connected;
  if (typeof value.available === 'boolean') meta.available = value.available;
  if (typeof value.applied === 'boolean') meta.applied = value.applied;
  if (count(value.version)) meta.version = value.version;
  if (count(value.totals?.requests)) meta.requests = value.totals.requests;
  if (count(value.totals?.quota)) meta.quota = value.totals.quota;
  if (count(value.native_quota)) meta.native_quota = value.native_quota;
  if (positive(value.id)) meta.id = value.id;
  if (positive(value.seconds)) meta.seconds = value.seconds;
  if (count(value.artifact_count)) meta.artifact_count = value.artifact_count;
  if (typeof value.attempt_id === 'string' && /^[a-f0-9]{64}$/.test(value.attempt_id)) meta.attempt_id = value.attempt_id;
  for (const key of ['model', 'group', 'state', 'kind', 'voice', 'format', 'range', 'attachment_error']) {
    if (clean(value[key])) meta[key] = value[key];
  }
  return meta;
}
const output = { schema: recordSchema, render: renderResult, presentationMeta };

function summary(name, info) {
  if (name === 'astelume_settings') {
    const details = [
      info.connected === true ? 'Connected' : info.connected === false ? 'Disconnected' : null,
      count(info.models) && `${info.models} routes`, count(info.groups) && `${info.groups} measured groups`,
      count(info.version) && `Version ${info.version}`, clean(info.range) && info.range,
      count(info.requests) && `${info.requests} requests`, count(info.quota) && `${info.quota} native quota`,
      info.available === false && 'Unavailable', info.applied === false && 'Proposal only',
    ];
    return details.filter(Boolean).join(' · ') || 'Astelume settings';
  }
  if (name.endsWith('_catalog')) return count(info.models) ? `${info.models} authorized capabilities` : 'Media catalog';
  const details = [
    clean(info.kind) && info.kind, clean(info.model) && info.model, clean(info.group) && info.group,
    positive(info.seconds) && `${info.seconds}s`, clean(info.voice) && info.voice, clean(info.format) && info.format,
    positive(info.id) && `Job #${info.id}`, clean(info.state) && info.state,
    count(info.artifact_count) && `${info.artifact_count} artifacts`,
    count(info.native_quota) ? `${info.native_quota} native quota` : 'Settlement unknown',
  ];
  const lines = [details.filter(Boolean).join(' · ')];
  if (typeof info.attempt_id === 'string' && /^[a-f0-9]{64}$/.test(info.attempt_id)) lines.push(`Attempt ${info.attempt_id}`);
  if (info.attachment_error === 'ATTACHMENT_FILES_UNSUPPORTED' && positive(info.id)) {
    lines.push(`This host cannot save files. Authenticated read-only GET /api/astelume/dsh/media/download/${info.id}?index=0`);
  } else if (info.attachment_error) lines.push('Use astelume_media_get to retry the download. Do not submit again.');
  else if (['SUBMITTED', 'RUNNING', 'DISPATCHING'].includes(info.state)) lines.push('Use astelume_media_get to check progress.');
  else if (info.state === 'UNKNOWN') lines.push('Use astelume_media_attempt. Do not submit again.');
  return lines.join('\n');
}

// The execution pipeline persists successful JSON and failure messages. Be
// conservative with unexpected storage/transport failures and private fields
// echoed by an upstream, even when no custom presenter is active.
function protectResult(value) {
  if (typeof value === 'string' && /(?:\bsk-|bearer\s+\S|code_verifier|device_code|idempotency-key)/i.test(value)) {
    throw new PluginError('PRIVATE_TOOL_RESULT', 502);
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (/^(?:api_key|code_verifier|device_code|idempotency-key|confirmation|request_hash|intent_hash)$/i.test(key)) {
      throw new PluginError('PRIVATE_TOOL_RESULT', 502);
    }
    protectResult(entry);
  }
}

// These hooks operate only on durable ToolResult data. Do not consult the
// current account or output raw prompts, errors, grants or approval details.
function presented(definition) {
  const { name } = definition;
  return { ...definition, host: 'independent', output,
    async execute(args, exec) {
      try {
        const value = await definition.execute(args, exec);
        protectResult(value);
        return value;
      } catch (error) {
        if (error instanceof PluginError && /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code)) throw error;
        throw new PluginError(exec?.signal?.aborted ? 'CANCELLED' : 'TOOL_OPERATION_FAILED', 503);
      }
    },
    presentCall(args) {
      const kind = name === 'astelume_settings' ? reads.includes(args?.action) ? 'read' : 'other' :
        name.endsWith('_generate') ? 'other' : 'fetch';
      return { card: 'generic', title: titleFor(name, args), kind };
    },
    presentResult(args, result) {
      const title = titleFor(name, args);
      if (result?.isError) return { card: 'generic', title, content: [{ type: 'text', text: 'Astelume operation failed.' }] };
      const blocks = Array.isArray(result?.content) ? result.content : [];
      let info = result?.meta;
      if (!object(info)) {
        try { info = presentationMeta(args, JSON.parse(blocks.find(block => block?.type === 'text')?.text)); }
        catch { info = {}; }
      }
      const content = [{ type: 'text', text: summary(name, info) }];
      for (const block of blocks) {
        if ((block?.type === 'image' || block?.type === 'file') && object(block.attachment)) {
          try { protectResult(block.attachment); }
          catch { continue; }
          content.push({ type: block.type, attachment: block.attachment });
        }
      }
      return { card: 'generic', title, content };
    },
  };
}

function toolStatus(status) {
  // UI-only consent tokens, pending device prompts and connection handles
  // have no role in an agent's view of account/config data.
  const result = {};
  for (const key of ['connected', 'auth_mode', 'backend_mode', 'account', 'catalog', 'config', 'routing', 'routing_write',
    'scope_status', 'offered_routes', 'compact_catalog', 'media_catalog', 'image_catalog', 'image_models', 'video_models', 'audio_models',
    'media_attempts', 'image_attempts', 'errors', 'updated_at']) {
    if (status[key] !== undefined) result[key] = status[key];
  }
  if (status.preferences_write) {
    result.preferences_write = { available: status.preferences_write.available === true, reason: status.preferences_write.reason ?? null };
  }
  for (const kind of MEDIA_KINDS) {
    const tool = status[`${kind}_tool`];
    if (tool) result[`${kind}_tool`] = { authorized: tool.authorized === true, available: tool.available === true, reason: tool.reason ?? null };
  }
  return result;
}

function settings(operations) {
  return {
    name: 'astelume_settings',
    description: 'Read Astelume account, usage, measured group health, authorized models and preferences. Manage routing and preferences with version checks. Only the human in Settings can enable paid media.',
    parameters: input({
      action: { type: 'string', enum: Object.keys(actions) },
      range: { type: 'string', enum: ['day', 'week', 'month'], description: 'Window for read_usage. Defaults to day.' },
      version: { type: 'integer', description: 'Current document version for save_preferences.' },
      config: { ...recordSchema, description: 'Complete preferences from read. No paid generation switch can be turned on.' },
      policy: { ...recordSchema, description: 'Complete routing policy including version. Server enforces authorized models, groups and price limits.' },
    }, ['action']),
    isConcurrencySafe: args => reads.includes(args?.action),
    async execute(args, exec) {
      if (!object(args)) throw new PluginError('INVALID_TOOL_ARGUMENTS');
      if (args.action === 'read') return toolStatus(await operations.status());
      if (args.action === 'refresh') return toolStatus(await operations.refresh({}, exec.signal));
      if (args.action === 'read_health') return { health: (await operations.status()).health ?? [] };
      if (args.action === 'read_usage') return operations.usage({ range: args.range ?? 'day' }, exec.signal);
      if (args.action === 'propose_routing') return operations.routingProposal(args.policy);
      if (args.action === 'save_routing') return operations.routing(args.policy, exec.signal);
      if (args.action !== 'save_preferences' || !object(args.config)) throw new PluginError('INVALID_TOOL_ARGUMENTS');
      return operations.toolConfig({ version: args.version, config: args.config }, exec.signal);
    },
  };
}

function recovery(operations, kind) {
  return [
    {
      name: `astelume_${kind}_catalog`,
      description: `Read current device-authorized ${kind} models, exact groups, modes, native pricing evidence and parameter choices without submitting a job.`,
      parameters: input(kind === 'media' ? { kind: { type: 'string', enum: [...MEDIA_KINDS] } } : {}),
      execute: (args, exec) => operations[`${kind}Catalog`](args, exec.signal),
    },
    {
      name: `astelume_${kind}_get`,
      description: `Read a ${kind} job by ID and save available artifacts into DSH attachments. GET only, never repeats paid submission.`,
      parameters: input({ id: { type: 'integer', description: 'Positive job ID from submit or attempt lookup.' } }, ['id']),
      timeoutMs: 300000, execute: (args, exec) => operations[`${kind}Get`](args, exec.signal),
    },
    {
      name: `astelume_${kind}_attempt`,
      description: `Look up a ${kind} attempt by SHA-256, including hidden or expired jobs. A missing job does not prove non-submission. GET only.`,
      parameters: input({ attempt_id: { type: 'string', description: '64 lowercase hex characters from submit, including a network-unknown submission.' } }, ['attempt_id']),
      timeoutMs: 300000, execute: (args, exec) => operations[`${kind}Attempt`](args, exec.signal),
    },
  ].map(definition => ({ ...definition, isConcurrencySafe: () => true }));
}

function generation(operations, kind) {
  const required = ['intent_id', 'capability_id', 'prompt'];
  const properties = {
    intent_id: { type: 'string', description: 'Stable 16–128 character identifier using letters, digits, _ and -. Never change intent to retry an unknown outcome.' },
    capability_id: { type: 'string', description: `Exact current ${kind} capability ID from astelume_media_catalog. Binds model, group, mode and pricing.` },
    prompt: { type: 'string', description: 'User-requested prompt or speech input. Maximum 4,000 code points and 8,000 UTF-8 bytes.' },
  };
  if (kind !== 'audio') {
    required.push('size');
    properties.size = { type: 'string', description: 'One size listed by this capability.' };
    properties.image = { ...attachmentSchema, description: 'One durable PNG or JPEG for edit, reference or image_to_video only. WebP requires an explicit reference_formats offer.' };
    properties.images = { type: 'array', items: attachmentSchema, description: 'References up to max_reference_images. Omit image when supplying images.' };
  }
  if (kind === 'image') {
    properties.quality = { type: 'string', description: 'One explicitly declared quality.' };
    properties.n = { type: 'integer', description: 'A listed count up to max_count. Omit to use the native default.' };
    properties.mask = { ...attachmentSchema, description: 'Durable DSH mask only for an edit that supports masks.' };
  } else if (kind === 'video') {
    required.push('seconds');
    properties.seconds = { type: 'integer', description: 'Exact duration in seconds from durations.' };
    properties.aspect_ratio = { type: 'string', description: 'Optional declared ratio matching the chosen size.' };
  } else {
    properties.voice = { type: 'string', description: 'Required listed voice for tts. Omit for music.' };
    properties.format = { type: 'string', description: 'Optional tts format from formats.' };
    properties.speed = { type: 'number', description: 'Optional tts rate from speeds.' };
  }
  return {
    name: `astelume_${kind}_generate`,
    description: `Submit one user-requested paid ${kind} job. Read astelume_media_catalog first. Poll astelume_media_get with the job ID or astelume_media_attempt for an unknown outcome. Never resubmit an unknown request.`,
    parameters: input(properties, required), timeoutMs: kind === 'image' ? 180000 : 420000,
    isConcurrencySafe: () => false,
    execute: (args, exec) => operations[`${kind}Submit`](args, exec.signal),
  };
}

export function toolDefinitions(operations) {
  return [settings(operations), ...recovery(operations, 'media'), ...recovery(operations, 'image'),
    ...MEDIA_KINDS.map(kind => generation(operations, kind))].map(presented);
}

function availableUntil(view, kind) {
  // 0.3 callers only ever supplied the image switch's availability boolean.
  if (view === true && kind === 'image') return Infinity;
  if (!view?.[`${kind}_tool`]?.available || view.config?.config?.[`${kind}_generation`] !== true) return 0;
  const enabled = view.config.config.enabled_models;
  const ids = view[`${kind}_models`];
  const rows = (view.media_catalog ?? []).filter(row => row.kind === kind &&
    (enabled === null || enabled?.includes(row.model)) && (ids == null || ids.includes(row.id)));
  return Math.min((view.grant?.expires_at ?? 0) * 1000, Math.max(0, ...rows.map(row => row.valid_until * 1000)));
}

export function registerTools(ctx, operations) {
  const paid = new Map(); const releases = new Map();
  for (const definition of toolDefinitions(operations)) {
    if (definition.name.endsWith('_generate')) paid.set(definition.name.split('_')[1], definition);
    else ctx.effect(() => ctx.tools.register(definition), `dsh-astelume tool ${definition.name}`);
  }
  let timer; let disposed = false;
  ctx.effect(() => () => {
    disposed = true; clearTimeout(timer);
    for (const release of releases.values()) release();
    releases.clear();
  }, 'dsh-astelume media lifecycle');
  // A stale catalog must also lose its paid tools if a scheduled refresh
  // stalls. Read-only recovery definitions outlive every opt-in and expiry.
  function update(view) {
    if (disposed) return;
    clearTimeout(timer);
    let next = Infinity; const now = Date.now();
    for (const [kind, definition] of paid) {
      const expiry = availableUntil(view, kind);
      if (expiry > now) {
        if (!releases.has(kind)) releases.set(kind, ctx.tools.register(definition));
        next = Math.min(next, expiry);
      } else {
        releases.get(kind)?.(); releases.delete(kind);
      }
    }
    if (Number.isFinite(next)) {
      timer = setTimeout(() => update(view), Math.min(next - now, 2147483647));
      timer.unref?.();
    }
  }
  return update;
}
