import { createHash } from 'node:crypto';
import { PluginError, ensure, object } from './contract.js';
import { imageText } from './request-images.js';

export function wireCallId(id) {
  ensure(typeof id === 'string' && id.length > 0, 'INVALID_TOOL_CALL');
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : 'ast_' + createHash('sha256').update(id).digest('base64url');
}

const GEMINI_STRIP_KEYS = new Set(['$schema', 'additionalProperties', '$defs', 'definitions', '$id', 'default', 'examples', 'title']);

export function sanitizeGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  if (!object(schema)) return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (GEMINI_STRIP_KEYS.has(k)) continue;
    if (k === 'const') { out.enum = [v]; continue; }
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.filter(t => t !== 'null');
      if (nonNull.length === 1) { out.type = nonNull[0]; if (v.includes('null')) out.nullable = true; }
      else if (nonNull.length > 1) out.type = nonNull[0];
      continue;
    }
    if ((k === 'anyOf' || k === 'oneOf') && Array.isArray(v)) {
      const nonNull = v.filter(item => !(object(item) && item.type === 'null'));
      const hasNull = nonNull.length < v.length;
      if (nonNull.length === 1 && object(nonNull[0])) {
        Object.assign(out, sanitizeGeminiSchema(nonNull[0]));
        if (hasNull) out.nullable = true;
        continue;
      }
      out[k] = nonNull.map(sanitizeGeminiSchema);
      if (hasNull) out.nullable = true;
      continue;
    }
    if (k === 'properties' && object(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) props[pk] = sanitizeGeminiSchema(pv);
      out.properties = props;
      continue;
    }
    out[k] = sanitizeGeminiSchema(v);
  }
  return out;
}

// Matches DSH fileHandleText for hosts without projectFilesToText. Paths
// always come from the execution-world resolver, never from request blocks.
export function fileHandleText(ref, readonlyPath) {
  const digest = String(ref.attachmentId).slice('sha256:'.length, 'sha256:'.length + 8);
  const identity = `File ${JSON.stringify(ref.name)} (${ref.bytes} bytes, sha256:${digest})`;
  if (readonlyPath === undefined) {
    return `[${identity} was uploaded, but the current execution environment cannot access a readable path. Report that limitation if its contents are needed; do not claim to have read it.]`;
  }
  return `[${identity}: verbatim read-only copy saved at ${JSON.stringify(readonlyPath)}. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it.]`;
}

export function projectFilesToText(messages, resolvePath = () => undefined) {
  if (!messages.some(m => m.content?.some(b => b.type === 'file'))) return messages;
  return messages.map(message => {
    if (!message.content?.some(b => b.type === 'file')) return message;
    return { ...message, content: message.content.map(block => block.type === 'file'
      ? { type: 'text', text: fileHandleText(block.attachment, resolvePath(block.attachment)) } : block) };
  });
}

function resolveInlineImage(block, images) {
  if (images) return images.get(block.attachment?.attachmentId ?? block);
  if (typeof block.data === 'string' && block.data.length > 0) {
    return { base64: block.data, mediaType: block.mediaType || 'image/png' };
  }
  if (block.data instanceof Uint8Array && block.data.byteLength > 0) {
    return { base64: Buffer.from(block.data).toString('base64'), mediaType: block.mediaType || 'image/png' };
  }
  return null;
}

function extractParts(message, allowImage, images, helpers) {
  const parts = [];
  for (const block of message.content ?? []) {
    if (block.type === 'text') {
      if (block.text) parts.push({ type: 'text', text: block.text });
    } else if (block.type === 'image' && block.offloaded) {
      parts.push({ type: 'text', text: imageText(block, undefined, helpers) });
    } else if (block.type === 'image') {
      ensure(allowImage, 'INPUT_MODALITY_UNVERIFIED');
      const resolved = resolveInlineImage(block, images);
      ensure(resolved, 'INPUT_MODALITY_UNVERIFIED');
      parts.push({ type: 'image', base64: resolved.base64, mediaType: resolved.mediaType });
      const handle = imageText(block, resolved, helpers);
      if (handle) parts.push({ type: 'text', text: handle });
    }
  }
  const text = parts.filter(p => p.type === 'text').map(p => p.text).join('\n');
  const hasImages = parts.some(p => p.type === 'image');
  return { parts, text, hasImages };
}

function argsOf(value) {
  try { const v = JSON.parse(value); ensure(object(v), 'INVALID_TOOL_ARGUMENTS'); return v; }
  catch { throw new PluginError('INVALID_TOOL_ARGUMENTS'); }
}

function transcript(options, allowImage, images, helpers) {
  const system = options.system ? [options.system] : [];
  const turns = []; const calls = new Map(); const answered = new Set();
  for (const m of options.messages) {
    const { parts, text, hasImages } = extractParts(m, allowImage, images, helpers);
    if (m.role === 'system') {
      ensure(!hasImages, 'INPUT_MODALITY_UNVERIFIED');
      if (text) system.push(text);
      continue;
    }
    if (m.role === 'developer' && !text && !hasImages) continue;
    if (m.role === 'tool') {
      const id = m.toolCallId ?? m.source?.callId;
      ensure(calls.has(id) && !answered.has(id), 'UNPAIRED_TOOL_RESULT'); answered.add(id);
      turns.push({ role: 'tool', parts, text, hasImages, id: wireCallId(id), name: calls.get(id), error: m.isError === true });
      continue;
    }
    const toolCalls = (m.content ?? []).filter(b => b.type === 'tool-call').map(b => {
      ensure(m.role === 'assistant' && !calls.has(b.id), 'INVALID_TOOL_CALL');
      calls.set(b.id, b.name); return { id: wireCallId(b.id), originalId: b.id, name: b.name, arguments: b.arguments };
    });
    const replay = m.source?.provider === 'astelume' && m.source?.model === options.model ? m.source.replayState?.response : null;
    turns.push({ role: m.role, parts, text, hasImages, calls: toolCalls, replay });
  }
  ensure([...calls.keys()].every(id => answered.has(id)), 'MISSING_TOOL_RESULT');
  return { system: system.join('\n\n'), turns };
}

function mergeTurn(turns, role, parts, key = 'content') {
  if (!parts.length) return;
  const last = turns.at(-1);
  if (last?.role === role) last[key].push(...parts); else turns.push({ role, [key]: parts });
}

function anthropicCache(body) {
  const cache = { type: 'ephemeral' };
  if (body.system?.length >= 1024) body.system = [{ type: 'text', text: body.system, cache_control: cache }];
  if (body.tools?.length) body.tools.at(-1).cache_control = cache;
  // Only mark stable user or result boundaries. Never mutate signed thinking
  // or tool-call blocks. At most two history markers + system + tool schema.
  let remaining = 2;
  for (let i = body.messages.length - 1; i >= 0 && remaining; --i) {
    const message = body.messages[i];
    if (message.role !== 'user') continue;
    const last = message.content.at(-1);
    if (last?.type !== 'text' && last?.type !== 'tool_result') continue;
    last.cache_control = cache;
    --remaining;
  }
  return body;
}

export function serialize(protocol, options, model, {
  allowImage = false, images = null, helpers = {}, resolveFilePath = () => undefined, anthropicCacheEnabled = true,
} = {}) {
  const project = helpers.projectFilesToText ?? projectFilesToText;
  const messagesWithFiles = project(options.messages, resolveFilePath);
  const { system, turns } = transcript({ ...options, messages: messagesWithFiles }, allowImage, images, helpers);
  const effort = options.reasoningEffort;
  const off = effort === 'off';
  const tools = options.tools ?? [];
  const common = { ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.stop?.length ? { stop: options.stop } : {}) };

  if (protocol === 'openai') {
    const messages = system ? [{ role: 'system', content: system }] : [];
    const toolImages = [];
    for (const [index, t] of turns.entries()) {
      if (t.role === 'tool') {
        messages.push({ role: 'tool', tool_call_id: t.id, content: t.text });
        // Chat tool messages only take text. Place images after the complete
        // batch so they never split a call from its outstanding results.
        for (const p of t.parts) if (p.type === 'image') {
          toolImages.push({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.base64}` } });
        }
        if (toolImages.length && turns[index + 1]?.role !== 'tool') {
          messages.push({ role: 'user', content: toolImages.splice(0) });
        }
        continue;
      }
      const role = t.role === 'developer' ? 'system' : t.role;
      let content = t.text || null;
      if (t.hasImages) {
        content = t.parts.map(p => p.type === 'image'
          ? { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.base64}` } }
          : { type: 'text', text: p.text });
      }
      messages.push({ role, content,
        ...(t.calls.length ? { tool_calls: t.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) } : {}) });
    }
    return { model, stream: true, stream_options: { include_usage: true }, messages, ...common,
      ...(tools.length ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      ...(off && /^(?:deepseek\/)?deepseek-/i.test(model) ? { thinking: { type: 'disabled' } }
        : off && /^(?:qwen\/)?qwen/i.test(model) ? { enable_thinking: false }
        : effort ? { reasoning_effort: off ? 'none' : effort } : {}),
      ...(options.maxTokens ? { max_completion_tokens: options.maxTokens } : {}),
      ...(options.sessionId ? { prompt_cache_key: String(options.sessionId) } : {}) };
  }

  if (protocol === 'openai-response') {
    const input = [];
    for (const t of turns) {
      if (t.role === 'tool') {
        const output = t.hasImages ? t.parts.map(p => p.type === 'image'
          ? { type: 'input_image', image_url: `data:${p.mediaType};base64,${p.base64}` }
          : { type: 'input_text', text: p.text }) : t.text;
        input.push({ type: 'function_call_output', call_id: t.id, output });
        continue;
      }
      if (t.replay?.protocol === protocol && Array.isArray(t.replay.reasoning)) input.push(...t.replay.reasoning);
      if (t.parts.length) {
        const textType = t.role === 'assistant' ? 'output_text' : 'input_text';
        input.push({ role: t.role, content: t.parts.map(p => p.type === 'image'
          ? { type: 'input_image', image_url: `data:${p.mediaType};base64,${p.base64}` }
          : { type: textType, text: p.text }) });
      }
      input.push(...t.calls.map(c => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.arguments })));
    }
    return { model, stream: true, store: false, input, ...(system ? { instructions: system } : {}),
      ...(tools.length ? { tools: tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })) } : {}),
      ...(off ? { reasoning: { effort: 'none' } } : effort ? { reasoning: { effort }, include: ['reasoning.encrypted_content'] } : {}),
      ...(options.maxTokens ? { max_output_tokens: options.maxTokens } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.sessionId ? { prompt_cache_key: String(options.sessionId) } : {}) };
  }

  if (protocol === 'anthropic') {
    ensure(Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0, 'MAX_TOKENS_REQUIRED');
    const messages = [];
    for (const t of turns) {
      if (t.role === 'tool') {
        const toolContent = t.hasImages
          ? t.parts.map(p => p.type === 'image'
            ? { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.base64 } }
            : { type: 'text', text: p.text })
          : t.text;
        mergeTurn(messages, 'user', [{ type: 'tool_result', tool_use_id: t.id, content: toolContent, is_error: t.error }]);
        continue;
      }
      const content = [];
      if (t.role === 'assistant' && t.replay?.protocol === protocol && Array.isArray(t.replay.thinking)) {
        for (const block of t.replay.thinking) {
          if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
            const { cache_control: _untrusted, ...signed } = block;
            content.push(signed);
          }
        }
      }
      for (const p of t.parts) {
        if (p.type === 'image') content.push({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.base64 } });
        else content.push({ type: 'text', text: p.text });
      }
      content.push(...t.calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: argsOf(c.arguments) })));
      mergeTurn(messages, t.role === 'assistant' ? 'assistant' : 'user', content);
    }
    const body = { model, stream: true, max_tokens: options.maxTokens, messages, ...(system ? { system } : {}),
      ...(tools.length ? { tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
      ...(off ? { thinking: { type: 'disabled' } } : effort ? { thinking: { type: 'adaptive' }, output_config: { effort } } : {}),
      ...(options.stop?.length ? { stop_sequences: options.stop } : {}),
      ...(options.temperature !== undefined && (!effort || off) ? { temperature: options.temperature } : {}),
      ...(options.sessionId ? { metadata: { user_id: String(options.sessionId) } } : {}) };
    return anthropicCacheEnabled ? anthropicCache(body) : body;
  }

  if (protocol === 'gemini') {
    const contents = [];
    for (const t of turns) {
      if (t.role === 'tool') {
        const response = { id: t.id, name: t.name, response: { [t.error ? 'error' : 'result']: t.text } };
        if (t.hasImages) response.parts = t.parts.filter(p => p.type === 'image').map(p => ({
          inlineData: { mimeType: p.mediaType, data: p.base64 },
        }));
        mergeTurn(contents, 'user', [{ functionResponse: response }], 'parts');
        continue;
      }
      const parts = [];
      for (const p of t.parts) {
        if (p.type === 'image') parts.push({ inlineData: { mimeType: p.mediaType, data: p.base64 } });
        else parts.push({ text: p.text });
      }
      for (const c of t.calls) {
        const signature = t.replay?.protocol === protocol ? t.replay.signatures?.[c.originalId] : null;
        parts.push({ functionCall: { id: c.id, name: c.name, args: argsOf(c.arguments) }, ...(signature ? { thoughtSignature: signature } : {}) });
      }
      mergeTurn(contents, t.role === 'assistant' ? 'model' : 'user', parts, 'parts');
    }
    return { contents, ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(tools.length ? { tools: [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: sanitizeGeminiSchema(t.parameters) })) }] } : {}),
      generationConfig: { ...(options.maxTokens ? { maxOutputTokens: options.maxTokens } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.stop?.length ? { stopSequences: options.stop } : {}),
        ...(off ? { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } }
          : effort ? { thinkingConfig: { thinkingLevel: effort, includeThoughts: true } } : {}) } };
  }
  throw new PluginError('UNSUPPORTED_PROTOCOL');
}

export async function* readSse(body, signal) {
  ensure(body, 'EMPTY_STREAM'); const reader = body.getReader(); const decoder = new TextDecoder(); let buffer = '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done });
      if (buffer.length > 2 * 1024 * 1024) throw new PluginError('SSE_FRAME_TOO_LARGE', 502);
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter(l => !l.startsWith(':') && l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        if (data === '[DONE]') { yield { done: true }; continue; }
        try { yield JSON.parse(data); } catch (error) { if (error instanceof SyntaxError) throw new PluginError('INVALID_SSE_JSON', 502); throw error; }
      }
      if (chunk.done) {
        const rem = buffer.trim();
        if (rem && rem !== 'data: [DONE]' && !rem.split(/\r?\n/).every(l => l.startsWith(':'))) {
          throw new PluginError('TRUNCATED_SSE_FRAME', 502);
        }
        if (rem === 'data: [DONE]') yield { done: true };
        break;
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {}); reader.releaseLock();
  }
}

function usage(protocol, u) {
  if (!object(u)) return null;
  let input, output, read = 0, write = 0;
  if (protocol === 'anthropic') { input = u.input_tokens; output = u.output_tokens; read = u.cache_read_input_tokens ?? 0; write = u.cache_creation_input_tokens ?? 0; }
  else if (protocol === 'gemini') { read = u.cachedContentTokenCount ?? 0; input = Math.max(0, (u.promptTokenCount ?? 0) - read); output = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0); }
  else { read = u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? 0;
    input = Math.max(0, (u.prompt_tokens ?? u.input_tokens ?? 0) - read); output = u.completion_tokens ?? u.output_tokens; }
  if (![input, output, read, write].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const reasoning = protocol === 'gemini' ? u.thoughtsTokenCount
    : u.completion_tokens_details?.reasoning_tokens ?? u.output_tokens_details?.reasoning_tokens;
  const total = input + output + read + write;
  const reported = u.total_tokens ?? u.totalTokenCount;
  return { inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write,
    ...(Number.isSafeInteger(total) && (reported === undefined || reported === total) ? { totalTokens: total } : {}),
    ...(Number.isSafeInteger(reasoning) && reasoning >= 0 ? { reasoningTokens: reasoning } : {}) };
}

function finishKind(reason, hasTools) {
  if (['length', 'max_tokens', 'MAX_TOKENS', 'max_output_tokens'].includes(reason)) return 'max-tokens';
  if (['tool_calls', 'tool_use'].includes(reason) || hasTools) return 'tool-calls';
  return 'stop';
}

export async function* parseStream(protocol, body, signal, { requestId, traceId, loweredMaxTokens } = {}) {
  const blocks = new Map(); const tools = new Map(); let next = 0; let terminal = false; let reason = 'stop'; let tokenUsage = null;
  let anthropicUsage = {}; const reasoning = []; const thinking = new Map(); const signatures = Object.create(null);
  const open = (key, type, fields = {}) => {
    let b = blocks.get(key); const fresh = !b;
    if (!b) { b = { index: next++, block: { type, ...fields } }; blocks.set(key, b); }
    return { b, fresh };
  };
  function* delta(key, type, value) {
    if (typeof value !== 'string' || !value) return;
    const { b, fresh } = open(key, type, { text: '' });
    if (fresh) yield { type: 'block-start', index: b.index, blockType: type };
    b.block.text += value; yield { type: type === 'text' ? 'text-delta' : 'reasoning-delta', index: b.index, text: value };
  }
  function* tool(key, id, name, fragment = '') {
    const { b, fresh } = open(key, 'tool-call', { id, name: name ?? '', arguments: '' });
    if (fresh) yield { type: 'block-start', index: b.index, blockType: 'tool-call' };
    if (id) b.block.id = id; if (name) b.block.name = name;
    b.block.arguments += fragment;
    yield { type: 'tool-call-delta', index: b.index, id: b.block.id, ...(name ? { name } : {}), argumentsDelta: fragment };
  }
  for await (const f of readSse(body, signal)) {
    if (f.error || f.type === 'error' || f.type === 'response.failed') throw new PluginError('UPSTREAM_STREAM_ERROR', 502);
    if (protocol === 'openai') {
      if (f.done) continue;
      if (f.usage) tokenUsage = usage(protocol, f.usage);
      const c = f.choices?.[0]; if (!c) continue;
      const d = c.delta ?? {};
      yield* delta('text', 'text', d.content); yield* delta('reasoning', 'reasoning', d.reasoning_content);
      for (const t of d.tool_calls ?? []) {
        const key = `tool:${t.index}`;
        if (t.id) tools.set(key, t.id);
        ensure(tools.has(key), 'MISSING_TOOL_CALL_ID');
        yield* tool(key, tools.get(key), t.function?.name, t.function?.arguments ?? '');
      }
      if (c.finish_reason) { terminal = true; reason = c.finish_reason; }
    } else if (protocol === 'anthropic') {
      if (f.type === 'message_start') anthropicUsage = { ...f.message?.usage };
      if (f.type === 'content_block_start') {
        const c = f.content_block; const key = `a:${f.index}`;
        if (c?.type === 'tool_use') { tools.set(key, c.id); yield* tool(key, c.id, c.name, c.input && Object.keys(c.input).length ? JSON.stringify(c.input) : ''); }
        if (c?.type === 'text') yield* delta(key, 'text', c.text);
        if (c?.type === 'thinking') { thinking.set(key, { type: 'thinking', thinking: c.thinking ?? '', signature: c.signature ?? '' }); yield* delta(key, 'reasoning', c.thinking); }
        if (c?.type === 'redacted_thinking' && typeof c.data === 'string') { thinking.set(key, { type: 'redacted_thinking', data: c.data }); }
      }
      if (f.type === 'content_block_delta') {
        const d = f.delta ?? {}; const key = `a:${f.index}`;
        if (d.type === 'text_delta') yield* delta(key, 'text', d.text);
        if (d.type === 'thinking_delta') { const t = thinking.get(key); if (t) t.thinking += d.thinking; yield* delta(key, 'reasoning', d.thinking); }
        if (d.type === 'signature_delta' && thinking.has(key)) thinking.get(key).signature += d.signature;
        if (d.type === 'input_json_delta') { ensure(tools.has(key), 'MISSING_TOOL_CALL_ID'); yield* tool(key, tools.get(key), undefined, d.partial_json); }
      }
      if (f.type === 'message_delta') { reason = f.delta?.stop_reason ?? reason; anthropicUsage = { ...anthropicUsage, ...f.usage }; }
      if (f.type === 'message_stop') { terminal = true; tokenUsage = usage(protocol, anthropicUsage); }
    } else if (protocol === 'openai-response') {
      const key = `r:${f.item_id ?? f.output_index}`;
      if (f.type === 'response.output_text.delta') yield* delta(key, 'text', f.delta);
      if (f.type === 'response.reasoning_summary_text.delta') yield* delta(`thought:${f.output_index}`, 'reasoning', f.delta);
      if (f.type === 'response.output_item.added' && f.item?.type === 'function_call') {
        tools.set(f.item.id, f.item.call_id); yield* tool(`r:${f.item.id}`, f.item.call_id, f.item.name, f.item.arguments ?? '');
      }
      if (f.type === 'response.function_call_arguments.delta') {
        ensure(tools.has(f.item_id), 'MISSING_TOOL_CALL_ID'); yield* tool(key, tools.get(f.item_id), undefined, f.delta);
      }
      if (f.type === 'response.output_item.done' && f.item?.type === 'reasoning' && f.item.encrypted_content) reasoning.push(f.item);
      if (f.type === 'response.completed' || f.type === 'response.incomplete') {
        terminal = true; reason = f.response?.incomplete_details?.reason ?? 'stop'; tokenUsage = usage(protocol, f.response?.usage);
        for (const item of f.response?.output ?? []) if (item.type === 'reasoning' && item.encrypted_content && !reasoning.some(r => r.id === item.id)) reasoning.push(item);
      }
    } else if (protocol === 'gemini') {
      if (f.usageMetadata) tokenUsage = usage(protocol, f.usageMetadata);
      if (f.promptFeedback?.blockReason) throw new PluginError('CONTENT_BLOCKED', 400);
      const c = f.candidates?.[0]; if (!c) continue;
      for (const part of c.content?.parts ?? []) {
        if (part.text) yield* delta(part.thought ? 'reasoning' : 'text', part.thought ? 'reasoning' : 'text', part.text);
        if (part.functionCall) {
          const call = part.functionCall; const id = call.id ?? `astelume-call-${next}`;
          ensure(!tools.has(id), 'DUPLICATE_TOOL_CALL'); tools.set(id, id);
          yield* tool(`g:${id}`, id, call.name, JSON.stringify(call.args ?? {}));
          if (part.thoughtSignature) signatures[id] = part.thoughtSignature;
        }
        if (part.inlineData || part.fileData) throw new PluginError('OUTPUT_MODALITY_UNVERIFIED');
      }
      if (c.finishReason) {
        if (!['STOP', 'MAX_TOKENS'].includes(c.finishReason)) throw new PluginError('CONTENT_BLOCKED', 400);
        terminal = true; reason = c.finishReason;
      }
    }
  }
  if (!terminal) throw new PluginError('TRUNCATED_STREAM', 502);
  if (blocks.size === 0) throw new PluginError('EMPTY_RESPONSE', 502);
  for (const { index, block } of blocks.values()) {
    if (block.type === 'tool-call') { ensure(block.id && block.name, 'INCOMPLETE_TOOL_CALL'); if (!block.arguments) block.arguments = '{}'; argsOf(block.arguments); }
    yield { type: 'block-end', index, block };
  }
  if (tokenUsage) yield { type: 'usage', usage: tokenUsage };
  const keptThinking = [...thinking.values()].filter(t => (t.type === 'thinking' && t.thinking && t.signature) || (t.type === 'redacted_thinking' && t.data));
  const kind = finishKind(reason, tools.size > 0);
  yield { type: 'finish', reason: { kind, ...(kind === 'max-tokens' && loweredMaxTokens ? { maxTokens: loweredMaxTokens } : {}) },
    ...(requestId ? { requestId } : {}), ...(traceId ? { traceId } : {}), replayState: { response: {
    protocol, ...(reasoning.length ? { reasoning } : {}),
    ...(keptThinking.length ? { thinking: keptThinking } : {}),
    ...(Object.keys(signatures).length ? { signatures } : {}),
  } } };
}
