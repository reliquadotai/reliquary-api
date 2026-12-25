import { adapterRequests, isAdapterId, parseAdapter, parseAdapterDeleted, parseAdapterList } from '../dist/index.js';
import { apiClient, EnvApiError as ApiRefusal, UsageError } from './envs-cli.mjs';

// The LoRA adapters of a workspace: list them, read one, abandon an unfinished upload. A quote names a `ready` one.
const KEY_HINT = 'Set RELIQUARY_ORDERS_KEY or RELIQUARY_EVALUATIONS_KEY, a workspace key with orders:write or evaluations:write, to use your adapters.';
const fail = message => { throw new UsageError(message); };
const requests = adapterRequests();

function adapterId(options) {
  if (!isAdapterId(options.adapter)) fail('--adapter must be an adapter id, adp-..., from reliqua adapters list.');
  return options.adapter;
}
const read = (parse, value) => {
  try { return parse(value); } catch { throw new ApiRefusal('invalid_response'); }
};

async function list(api, options) {
  let request;
  try { request = requests.list({ ...(options.limit === undefined ? {} : { limit: Number(options.limit) }), ...(options.cursor === undefined ? {} : { cursor: options.cursor }) }); }
  catch (error) { fail(`--${error.message}`); }
  return read(parseAdapterList, await api.request('GET', request.path, { auth: true }));
}

async function show(api, options) {
  const id = adapterId(options);
  const adapter = read(parseAdapter, await api.request('GET', requests.get(id).path, { auth: true }));
  if (adapter.id !== id) throw new ApiRefusal('invalid_response');
  return adapter;
}

async function remove(api, options) {
  const id = adapterId(options);
  if (!options['confirm-delete']) fail('Deleting abandons an upload that is not finished, with the parts already sent. Add --confirm-delete.');
  try {
    const deleted = parseAdapterDeleted(await api.request('DELETE', requests.delete(id).path, { auth: true }));
    if (deleted.id === id) return deleted;
  } catch (error) {
    // Only a definite refusal says that nothing was deleted.
    if (error instanceof UsageError || (error instanceof ApiRefusal && error.status >= 400 && error.status < 500 && error.status !== 408)) throw error;
  }
  throw new ApiRefusal('outcome_unknown', undefined, `The upload may be deleted already. Check it with reliqua adapters show --adapter ${id}.`);
}

export async function adaptersCommand(action, options, context) {
  const api = apiClient({ origin: context.origin, timeoutMs: context.timeoutMs, apiKey: context.apiKey, fetchImpl: context.fetch, keyHint: KEY_HINT });
  switch (action) {
    case 'list': return list(api, options);
    case 'show': return show(api, options);
    case 'delete': return remove(api, options);
    default: fail('Unknown adapters command. Run reliqua --help.');
  }
}

const clean = value => String(value ?? '-').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 600);
const NEXT = {
  ready: 'Name it in a batch quote on a file or in an evaluation quote, with this model and revision.',
  uploading: 'Not ready yet: read it again in a minute.',
  validating: 'Not ready yet: read it again in a minute.',
};

/** The human view of an adapters command's output. */
export function renderAdapters(action, output) {
  if (action === 'list') {
    const lines = ['Adapter\tName\tBase\tSource\tStatus\tUpdated'];
    for (const a of output.data) lines.push([a.id, a.name, `${a.model}@${a.revision}`, a.source, a.status, a.updated_at].map(clean).join('\t'));
    lines.push(`${output.data.length} adapters.${output.has_more ? ` More: --cursor ${clean(output.next_cursor)}` : ''}`);
    return lines.join('\n') + '\n';
  }
  if (action === 'delete') return `${clean(output.id)} deleted.\n`;
  const lines = [clean(output.id), `Name: ${clean(output.name)}`, `Status: ${clean(output.status)}${output.reason ? ` (${clean(output.reason)})` : ''}`,
    `Model: ${clean(output.model)}`, `Revision: ${clean(output.revision)}`,
    `Source: ${clean(output.source)}${output.rl_order_id ? ` ${clean(output.rl_order_id)}` : ''}`];
  if (Object.hasOwn(NEXT, output.status)) lines.push(NEXT[output.status]);
  return lines.join('\n') + '\n';
}
