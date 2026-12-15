/**
 * The public model and environment lists (GET /api/v1/models, GET /api/v1/environments): what a batch,
 * evaluation or RL quote can name. Both are v1 list pages; follow `next_cursor` with the same filters.
 */
import { isCustomerEnvId, parseListPage, type ListPage } from './batch-orders.js';

export const MODEL_TASKS = ['batch', 'eval', 'agentic', 'rl_tinker', 'rl_full'] as const;
export type ModelTask = (typeof MODEL_TASKS)[number];
export type ModelTaskState = 'open' | 'early_access' | 'closed';
export type ModelPrice = Record<string, number>;
/** A model family: its parameter counts (billions), pinned bases, which tasks are open on it and its token prices per product. */
export type ModelEntry = {
  object: 'model';
  id: string;
  label: string;
  architecture: string;
  /** total and active parameters, in billions (equal on a dense family). */
  params_b: { total: number; active: number };
  /** revision: the pinned Hugging Face revision as the registry states it (usually a commit sha). */
  bases: { repo: string; revision: string }[];
  tasks: Record<string, ModelTaskState>;
  prices: Record<string, ModelPrice>;
};
export const ENVIRONMENT_SOURCES = ['catalog', 'customer'] as const;
export type EnvironmentSource = (typeof ENVIRONMENT_SOURCES)[number];
export const ENVIRONMENT_TASKS = ['batch', 'eval', 'agentic', 'rl'] as const;
export type EnvironmentTask = (typeof ENVIRONMENT_TASKS)[number];
/**
 * A catalog environment (id = its name) or a public version (id = customer:<account>/<name>@<sha256>).
 * Only the common fields are checked; the rest (lengths, ranges, batch offers, prompt_set ...) is kept as sent.
 */
export type EnvironmentEntry = Record<string, unknown> & {
  object: 'environment';
  id: string;
  source: EnvironmentSource;
  /** null on a version whose qualification did not state one. */
  kind: string | null;
  uses: string[];
};
export type ModelListInput = { limit?: number; cursor?: string };
export type EnvironmentListInput = ModelListInput & { source?: EnvironmentSource; task?: EnvironmentTask };

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
// The registry's own string rule (subnet admin parse): non-empty, at most 200 characters.
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
function fail(): never {
  throw new Error('The public catalogue returned an unexpected response.');
}
const CURSOR = /^[A-Za-z0-9_.=~-]{1,512}$/;

export function parseModelEntry(value: unknown): ModelEntry {
  if (
    !record(value) || value['object'] !== 'model' || !str(value['id']) || !str(value['label']) ||
    !str(value['architecture']) ||
    !record(value['params_b']) || !finite(value['params_b']['total']) || !finite(value['params_b']['active']) ||
    !Array.isArray(value['bases']) || !value['bases'].every(b => record(b) && str(b['repo']) && str(b['revision'])) ||
    !record(value['tasks']) ||
    !Object.values(value['tasks']).every(s => s === 'open' || s === 'early_access' || s === 'closed') ||
    !record(value['prices']) ||
    !Object.values(value['prices']).every(p => record(p) && Object.values(p).every(finite))
  )
    fail();
  return {
    object: 'model', id: value['id'] as string, label: value['label'] as string,
    architecture: value['architecture'] as string,
    params_b: { total: value['params_b']['total'] as number, active: value['params_b']['active'] as number },
    bases: (value['bases'] as { repo: string; revision: string }[]).map(b => ({ repo: b.repo, revision: b.revision })),
    tasks: { ...(value['tasks'] as Record<string, ModelTaskState>) },
    prices: Object.fromEntries(Object.entries(value['prices'] as Record<string, ModelPrice>).map(([k, p]) => [k, { ...p }])),
  };
}

export function parseEnvironmentEntry(value: unknown): EnvironmentEntry {
  if (
    !record(value) || value['object'] !== 'environment' ||
    !(isCustomerEnvId(value['id']) || (str(value['id']) && !value['id'].startsWith('customer:'))) ||
    !ENVIRONMENT_SOURCES.includes(value['source'] as EnvironmentSource) ||
    !(value['kind'] === null || str(value['kind'])) ||
    !Array.isArray(value['uses']) || !value['uses'].every(u => str(u))
  )
    fail();
  return { ...value, uses: [...(value['uses'] as string[])] } as EnvironmentEntry;
}

export const parseModelList = (value: unknown): ListPage<ModelEntry> => parseListPage(value, parseModelEntry, m => m.id);
export const parseEnvironmentList = (value: unknown): ListPage<EnvironmentEntry> =>
  parseListPage(value, parseEnvironmentEntry, e => e.id);

/** The query of one page; throws on a value the platform would refuse. */
export function catalogueListQuery(input: EnvironmentListInput = {}, filters = false): URLSearchParams {
  if (!record(input)) throw new Error('Invalid list request.');
  const allowed = filters ? ['source', 'task', 'limit', 'cursor'] : ['limit', 'cursor'];
  if (Object.keys(input).some(k => !allowed.includes(k))) throw new Error('Invalid list request.');
  const query = new URLSearchParams();
  if (input.source !== undefined) {
    if (!ENVIRONMENT_SOURCES.includes(input.source)) throw new Error('source must be catalog or customer.');
    query.set('source', input.source);
  }
  if (input.task !== undefined) {
    if (!ENVIRONMENT_TASKS.includes(input.task)) throw new Error('task must be batch, eval, agentic or rl.');
    query.set('task', input.task);
  }
  if (input.limit !== undefined) {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) throw new Error('limit must be an integer from 1 to 100.');
    query.set('limit', String(input.limit));
  }
  if (input.cursor !== undefined) {
    if (typeof input.cursor !== 'string' || !CURSOR.test(input.cursor)) throw new Error('cursor must be a next_cursor value.');
    query.set('cursor', input.cursor);
  }
  return query;
}
