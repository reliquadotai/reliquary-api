/**
 * LoRA adapters of a workspace: the ones its LoRA RL orders delivered and the ones it uploaded. A batch or
 * evaluation quote names a `ready` one with `adapter`, on the base it was trained on. Reads and the end of an
 * unfinished upload only: this client uploads no adapter.
 */
import { isAdapterId } from './adapter-id.js';
import { parseListPage, type ListPage } from './batch-orders.js';
import { GenerationApiError, type GenerationJsonTransport } from './generation.js';
export { ADAPTER_ID, isAdapterId } from './adapter-id.js';

export const ADAPTER_STATUSES = ['uploading', 'validating', 'ready', 'refused'] as const;
export type AdapterStatus = (typeof ADAPTER_STATUSES)[number];
export const ADAPTER_SOURCES = ['upload', 'rl_order'] as const;
export type AdapterSource = (typeof ADAPTER_SOURCES)[number];
export type Adapter = {
  object: 'adapter';
  id: string;
  name: string | null;
  /** The base it was trained on, at this exact revision: a quote on the adapter names both. */
  model: string;
  revision: string;
  /** As sent: a source added since is not refused. */
  source: AdapterSource | (string & {});
  /** The RL order that delivered it; null for an upload. */
  rl_order_id: string | null;
  /** As sent: a status added since is not refused. Only a `ready` adapter can be named in a quote. */
  status: AdapterStatus | (string & {});
  /** Why it was refused; null otherwise. */
  reason: string | null;
  bytes: number;
  sha256: string | null;
  created_at: string;
  updated_at: string;
  /** What is left to send, while an upload is `uploading`. */
  upload?: { part_size: number; parts: number };
};
export type AdapterDeleted = { object: 'adapter'; id: string; deleted: true };
/** A page of GET /api/v1/adapters: `limit` 1-100 (the platform defaults to 20), `cursor` from `next_cursor`. */
export type AdapterListInput = { limit?: number; cursor?: string };

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
const integer = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const time = (v: unknown): v is string => text(v, 40) && Number.isFinite(Date.parse(v));
function fail(): never {
  throw new Error('Adapters returned an unexpected response. Please try again.');
}

export function parseAdapter(value: unknown): Adapter {
  if (
    !record(value) || value['object'] !== 'adapter' || !isAdapterId(value['id']) ||
    !(value['name'] === null || text(value['name'], 500)) ||
    !text(value['model'], 200) ||
    typeof value['revision'] !== 'string' || !/^[0-9a-f]{40}$/.test(value['revision']) ||
    !text(value['source'], 64) || !(value['rl_order_id'] === null || text(value['rl_order_id'], 128)) ||
    !text(value['status'], 64) ||
    !(value['reason'] === null || (typeof value['reason'] === 'string' && value['reason'].length <= 4096)) ||
    !integer(value['bytes'], 0) ||
    !(value['sha256'] === null || (typeof value['sha256'] === 'string' && /^[0-9a-f]{64}$/.test(value['sha256']))) ||
    !time(value['created_at']) || !time(value['updated_at'])
  )
    fail();
  const upload = value['upload'];
  if (upload !== undefined && !(record(upload) && integer(upload['part_size'], 1) && integer(upload['parts'], 1))) fail();
  return {
    object: 'adapter',
    id: value['id'],
    name: value['name'],
    model: value['model'],
    revision: value['revision'],
    source: value['source'],
    rl_order_id: value['rl_order_id'],
    status: value['status'],
    reason: value['reason'],
    bytes: value['bytes'],
    sha256: value['sha256'],
    created_at: value['created_at'],
    updated_at: value['updated_at'],
    ...(upload === undefined ? {} : { upload: { part_size: upload['part_size'] as number, parts: upload['parts'] as number } }),
  };
}
export const parseAdapterList = (value: unknown): ListPage<Adapter> => parseListPage(value, parseAdapter, a => a.id);
export function parseAdapterDeleted(value: unknown): AdapterDeleted {
  if (!record(value) || value['object'] !== 'adapter' || !isAdapterId(value['id']) || value['deleted'] !== true) fail();
  return { object: 'adapter', id: value['id'], deleted: true };
}

export type AdapterRequest = { path: string; method?: 'GET' | 'DELETE' };
/** The adapter routes this client uses, for a workspace key with orders:write or evaluations:write. */
export function adapterRequests() {
  const root = '/api/v1/adapters';
  const path = (id: string) => {
    if (!isAdapterId(id)) throw new Error('This adapter id is invalid.');
    return `${root}/${id}`;
  };
  return {
    list: ({ limit, cursor }: AdapterListInput = {}): AdapterRequest => {
      if (limit !== undefined && !integer(limit, 1, 100)) throw new Error('limit must be an integer from 1 to 100.');
      if (cursor !== undefined && !/^[\w.=~-]{1,512}$/.test(cursor)) throw new Error('cursor must be a next_cursor value.');
      const query = new URLSearchParams();
      if (limit !== undefined) query.set('limit', String(limit));
      if (cursor !== undefined) query.set('cursor', cursor);
      return { path: root + (query.size ? `?${query}` : '') };
    },
    get: (id: string): AdapterRequest => ({ path: path(id) }),
    delete: (id: string): AdapterRequest => ({ path: path(id), method: 'DELETE' }),
  };
}

/** `request` comes from createGenerationTransport or createEvaluationTransport: either key opens these routes. */
export function createAdapterClient(request: GenerationJsonTransport) {
  const requests = adapterRequests();
  return {
    /** One page, newest first; pass `next_cursor` back as `cursor` for the next one. */
    list: async (page?: AdapterListInput, signal?: AbortSignal) =>
      parseAdapterList(await request(requests.list(page).path, signal ? { signal } : {})),
    get: async (id: string, signal?: AbortSignal) => {
      const adapter = parseAdapter(await request(requests.get(id).path, signal ? { signal } : {}));
      if (adapter.id !== id) throw new Error('The adapter response did not match this request.');
      return adapter;
    },
    /** Abandon an upload still `uploading`; any other adapter is refused with 409 invalid_state and stays. */
    delete: async (id: string) => {
      const value = await request(requests.delete(id).path, { method: 'DELETE' });
      let deleted;
      try { deleted = parseAdapterDeleted(value); }
      catch { throw new GenerationApiError('outcome_unknown'); }
      if (deleted.id !== id) throw new GenerationApiError('outcome_unknown', undefined, undefined, 'The deletion response did not match this adapter.');
      return deleted;
    },
  };
}
export type AdapterClient = ReturnType<typeof createAdapterClient>;
