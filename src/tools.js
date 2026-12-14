import { PluginError, object } from './contract.js';

const recordSchema = { type: 'object', additionalProperties: true };
const attachmentSchema = { type: 'object', properties: {
  attachmentId: { type: 'string', description: 'Durable DSH image attachment ID, not a URL or file path.' },
  mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
  bytes: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' }, name: { type: 'string' },
}, required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'], additionalProperties: false };

export function renderResult(_args, value) {
  const content = [{ type: 'text', text: JSON.stringify(value) }];
  for (const image of value.images ?? []) if (image.attachment) content.push({ type: 'image', attachment: image.attachment });
  return content;
}
const output = { schema: recordSchema, render: renderResult };
const input = properties => ({ type: 'object', properties, additionalProperties: false });

// This exact module is used by apply() and the fixture tests. Only application
// operations are shared with the UI; no tool can approve a grant or a reset.
export function toolDefinitions(operations) {
  return [
    {
      name: 'astelume_settings',
      description: 'Read Astelume account, native balance/usage, authorized models and settings; refresh, save preferences, or manage the dedicated key’s scoped routing with CAS. Does not approve authorization or enable image spending.',
      parameters: { ...input({
        action: { type: 'string', enum: ['read', 'refresh', 'save_preferences', 'propose_routing', 'save_routing'] },
        version: { type: 'integer', description: 'Current document version, required for save_preferences.' },
        config: { ...recordSchema, description: 'Complete preferences from read; required for save_preferences. Cannot turn image_generation on.' },
        policy: { ...recordSchema, description: 'Complete routing policy including current version; required for routing actions. Server enforces approved model/group/price bounds.' },
      }), required: ['action'] },
      output, isConcurrencySafe: args => ['read', 'refresh', 'propose_routing'].includes(args?.action),
      async execute(args, exec) {
        if (!object(args)) throw new PluginError('INVALID_TOOL_ARGUMENTS');
        if (args.action === 'read') return operations.status();
        if (args.action === 'refresh') return operations.refresh({}, exec.signal);
        if (args.action === 'propose_routing') return operations.routingProposal(args.policy);
        if (args.action === 'save_routing') return operations.routing(args.policy, exec.signal);
        if (args.action !== 'save_preferences' || !object(args.config)) throw new PluginError('INVALID_TOOL_ARGUMENTS');
        return operations.toolConfig({ version: args.version, config: args.config }, exec.signal);
      },
    },
    {
      name: 'astelume_image_catalog',
      description: 'Read current device-authorized image models, exact groups and generate/edit/reference capabilities, supported sizes/quality/count, and native pricing evidence. No paid request.',
      parameters: input({}), output, isConcurrencySafe: () => true,
      execute: (_args, exec) => operations.imageCatalog({}, exec.signal),
    },
    {
      name: 'astelume_image_generate',
      description: 'Submit one user-requested paid image generation or edit through an authorized capability, returning its attempt/job and DSH image attachments when complete. Read the image catalog first. An unknown outcome stays frozen; use image_attempt or image_get, never replay POST or change intent to retry it.',
      parameters: { ...input({
        intent_id: { type: 'string', description: 'Stable identifier (16–128 URL-safe letters/digits/_/-) for this user-requested operation. Reuse for checking the same operation; never generate a new identifier to retry an unknown outcome.' },
        capability_id: { type: 'string', description: 'Exact current image capability ID returned by astelume_image_catalog; binds model/group/mode/pricing.' },
        prompt: { type: 'string', description: 'Requested image or edit, at most 8000 UTF-8 bytes.' },
        size: { type: 'string', description: 'One size explicitly listed by this capability.' },
        quality: { type: 'string', description: 'Set only when this capability explicitly lists it.' },
        n: { type: 'integer', description: 'Set only to a count explicitly supported by this capability; omitted uses its native default.' },
        image: { ...attachmentSchema, description: 'Durable DSH image reference for an explicitly supported edit/reference capability. No URLs, base64, or arbitrary local reads.' },
        images: { type: 'array', items: attachmentSchema, description: 'Multiple DSH image references up to the current max_reference_images; mutually exclusive with image.' },
        mask: { ...attachmentSchema, description: 'Optional durable DSH mask reference only when this edit capability explicitly supports masks.' },
      }), required: ['intent_id', 'capability_id', 'prompt', 'size'] },
      output, timeoutMs: 180000, isConcurrencySafe: () => false,
      execute: (args, exec) => operations.imageSubmit(args, exec.signal),
    },
    {
      name: 'astelume_image_get',
      description: 'Read one authorized image job and fetch its available images into DSH attachments. Uses GET only, observes native usage without inventing charges, and cannot resubmit or unlock a paid attempt.',
      parameters: { ...input({ id: { type: 'integer', description: 'Positive job ID returned by submit or attempt lookup.' } }), required: ['id'] },
      output, isConcurrencySafe: () => true,
      execute: (args, exec) => operations.imageGet(args, exec.signal),
    },
    {
      name: 'astelume_image_attempt',
      description: 'Read server evidence for one image attempt by its safe SHA-256 attempt ID, including hidden/expired jobs. A missing gallery row is not evidence that it was not submitted. GET only; never retries POST.',
      parameters: { ...input({ attempt_id: { type: 'string', description: '64 lowercase hex characters returned by image submission, including a network-unknown submission.' } }), required: ['attempt_id'] },
      output, isConcurrencySafe: () => true,
      execute: (args, exec) => operations.imageAttempt(args, exec.signal),
    },
  ];
}

export function registerTools(ctx, operations) {
  let submit, release;
  for (const definition of toolDefinitions(operations)) {
    if (definition.name === 'astelume_image_generate') submit = definition;
    else ctx.effect(() => ctx.tools.register(definition), `dsh-astelume tool ${definition.name}`);
  }
  // Recovery reads stay available even after switching off paid generation.
  ctx.effect(() => () => { release?.(); release = undefined; }, 'dsh-astelume image lifecycle');
  return enabled => {
    if (!enabled) { release?.(); release = undefined; }
    else if (!release) release = ctx.tools.register(submit);
  };
}
