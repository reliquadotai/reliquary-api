import { isAdapterId } from './adapter-id.js';
import {
  BATCH_OUTPUT_FORMATS, FILE_GRADERS, isCatalogVersionId, isCustomerEnvId, isCustomerEnvQuote, isFileQuote,
  type CustomerEnvBatchQuote, type CustomerEnvQuoteInput, type FileBatchQuote, type FileGrader, type BatchOutputFormat, type FileQuoteInput,
  parseBatchOrderResponse, parseBatchOrders, parseBatchQuote,
  parseGenerationOrderResponse, parseGenerationOrders,
  type BatchOrder, type BatchOrderDetail, type ListPage, type BatchQuote, type BatchQuoteInput,
  type GenerationOrder, type GenerationOrderDetail,
} from './batch-orders.js';
import { parseBatchCatalog, parseGenerationCatalog, type BatchCatalog, type GenerationCatalog } from './product-inventory.js';

export type GenerationAudience = 'browser' | 'key';
export type GenerationOperation = 'catalog' | 'quote' | 'orders' | 'order';
export type GenerationRequest = {
  path: string; method?: 'GET' | 'POST'; headers?: Record<string, string>;
  json?: unknown; download?: boolean;
};
export type FileRange = { offset: number; maxBytes: number };
export const MAX_FILE_CHUNK_BYTES = 262_144;
export class GenerationApiError extends Error {
  constructor(public readonly code: string, public readonly status?: number, public readonly retryKey?: string, message?: string,
    public readonly requestId?: string, public readonly retryAfterSeconds?: number) {
    super(message ?? `API request failed: ${code}.`);
  }
}
const orderId = (id: string) => {
  if (!/^[\w-]{1,64}$/.test(id)) throw new Error('This order link is invalid.');
  return encodeURIComponent(id);
};
const deliveryId = (id: string) => {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('This delivery link is invalid.');
  return encodeURIComponent(id);
};
const fileName = (name: string) => {
  if (!name || name === '.' || name === '..' || /[\x00-\x1f\x7f/\\]/.test(name) ||
      encodeURIComponent(name).length > 200) throw new Error('This file link is invalid.');
  return encodeURIComponent(name);
};

const integer = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const optional = (v: unknown, check: (v: unknown) => boolean) => v === undefined || check(v);
const pinnedModel = (input: Record<string, unknown>) =>
  typeof input['model'] === 'string' && /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/.test(input['model']) && !input['model'].includes('..') &&
  typeof input['revision'] === 'string' && /^[a-f0-9]{40}$/.test(input['revision']);
/** The sampling a request may name, each field optional. Generation refuses temperature zero. */
function samplingInput(value: unknown, minP = false): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const within = (x: unknown, check: (n: number) => boolean) => optional(x, n => typeof n === 'number' && check(n));
  return Object.keys(v).every(k => ['temperature', 'top_p', 'top_k', ...(minP ? ['min_p'] : [])].includes(k)) &&
    within(v['temperature'], n => n > 0 && n <= 2) && within(v['top_p'], n => n >= 0.01 && n <= 1) &&
    optional(v['top_k'], k => k === -1 || integer(k, 1, 1000)) && within(v['min_p'], n => n >= 0 && n < 1);
}

/** A quote on an uploaded batch file (``input_file_id``): model, its pinned revision, optional budget, format, grader and adapter. */
export function parseFileQuoteInput(value: unknown): FileQuoteInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid quote request.');
  const input = value as Record<string, unknown>;
  const fields = ['model', 'revision', 'input_file_id', 'max_new_tokens', 'output_format', 'grader', 'adapter'];
  if (Object.keys(input).some(k => !fields.includes(k)) || typeof input['model'] !== 'string' ||
      !/^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/.test(input['model']) || input['model'].includes('..') ||
      typeof input['revision'] !== 'string' || !/^[a-f0-9]{40}$/.test(input['revision']) ||
      typeof input['input_file_id'] !== 'string' || !/^file-[\w-]{1,80}$/.test(input['input_file_id']) ||
      (input['max_new_tokens'] !== undefined && !(typeof input['max_new_tokens'] === 'number' &&
        Number.isSafeInteger(input['max_new_tokens']) && input['max_new_tokens'] >= 16 && input['max_new_tokens'] <= 131_072)) ||
      (input['output_format'] !== undefined && !BATCH_OUTPUT_FORMATS.includes(input['output_format'] as BatchOutputFormat)) ||
      (input['grader'] !== undefined && !FILE_GRADERS.includes(input['grader'] as FileGrader)) ||
      (input['adapter'] !== undefined && !isAdapterId(input['adapter'])))
    throw new Error('Invalid file quote request.');
  return value as FileQuoteInput;
}

/** A quote on the rows of a customer environment version (`env`): only the model, its pinned revision and the version are required. */
export function parseCustomerEnvQuoteInput(value: unknown): CustomerEnvQuoteInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid quote request.');
  const input = value as Record<string, unknown>;
  const fields = ['model', 'revision', 'env', 'prompt_start', 'prompt_count', 'samples_per_prompt', 'max_new_tokens', 'sampling', 'seed',
    'output_format', 'grader', 'adapter'];
  if (Object.keys(input).some(k => !fields.includes(k)) || !pinnedModel(input) ||
      !isCustomerEnvId(input['env']) || isCatalogVersionId(input['env']) ||
      !optional(input['prompt_start'], v => integer(v, 0, Number.MAX_SAFE_INTEGER)) ||
      !optional(input['prompt_count'], v => integer(v, 1, 1_000_000)) ||
      !optional(input['samples_per_prompt'], v => integer(v, 1, 64)) ||
      !optional(input['max_new_tokens'], v => integer(v, 16, 131_072)) ||
      !optional(input['seed'], v => integer(v, 0, 2 ** 31 - 1)) ||
      !optional(input['output_format'], v => BATCH_OUTPUT_FORMATS.includes(v as BatchOutputFormat)) ||
      !optional(input['adapter'], isAdapterId))
    throw new Error('Invalid environment quote request.');
  if (!optional(input['grader'], v => v === input['env'])) throw new Error('An environment grades its own rows: set grader to the same id as env.');
  if (!samplingInput(input['sampling'], true)) throw new Error('Invalid sampling.');
  return value as CustomerEnvQuoteInput;
}

export function parseGenerationQuoteInput(value: unknown): BatchQuoteInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid quote request.');
  if (Object.hasOwn(value, 'input_file_id')) return parseFileQuoteInput(value);
  const input = value as Record<string, unknown>;
  if (isCustomerEnvId(input['env']) && !isCatalogVersionId(input['env'])) return parseCustomerEnvQuoteInput(value);
  const pinned = Object.hasOwn(input, 'revision') || Object.hasOwn(input, 'env');
  const fields = ['model', 'prompt_count', 'samples_per_prompt', 'max_new_tokens', 'thinking',
    ...(pinned ? ['revision', 'env', 'sampling', 'adapter'] : ['source'])];
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
  if (Object.keys(input).some(k => !fields.includes(k)) || !text(input['model'], 200) ||
      !integer(input['prompt_count'], 1, 1_000_000) || !integer(input['samples_per_prompt'], 1, 64) ||
      !integer(input['max_new_tokens'], 16, pinned ? 131_072 : 32_768) || typeof input['thinking'] !== 'boolean')
    throw new Error('Invalid quote request.');
  if (pinned) {
    if (!pinnedModel(input) || typeof input['env'] !== 'string' || !(/^[\w.-]{1,64}$/.test(input['env']) || isCatalogVersionId(input['env'])) ||
        !optional(input['adapter'], isAdapterId)) throw new Error('Invalid pinned quote request.');
    if (!samplingInput(input['sampling'])) throw new Error('Invalid sampling.');
  } else if (!text(input['source'], 200)) throw new Error('Invalid catalogue quote request.');
  return value as BatchQuoteInput;
}

export function generationRequests(audience: GenerationAudience = 'key') {
  const root = audience === 'browser' ? '/api/batch/orders' : '/api/v1/batches';
  const path = (id: string) => root + '/' + orderId(id);
  return {
    catalog: (): GenerationRequest => ({ path: audience === 'browser' ? '/api/batch/catalog' : '/api/v1/batches/catalog' }),
    quote: (input: BatchQuoteInput): GenerationRequest => ({ path: audience === 'browser' ? '/api/batch/quotes' : root + '/quotes', method: 'POST', json: parseGenerationQuoteInput(input) }),
    create: (quoteId: string, requestKey: string): GenerationRequest => {
      if (!/^[\w-]{1,64}$/.test(quoteId) || !/^[\w-]{16,80}$/.test(requestKey)) throw new Error('This confirmation could not be verified. Request a new quote.');
      return { path: root, method: 'POST', headers: { 'Idempotency-Key': requestKey }, json: { quote_id: quoteId } };
    },
    orders: (page: { limit?: number; cursor?: string } = {}): GenerationRequest => {
      const { limit, cursor } = page;
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) throw new Error('Invalid page size.');
      if (cursor !== undefined && !/^[\w.=~-]{1,512}$/.test(cursor)) throw new Error('Invalid page cursor.');
      const query = [limit !== undefined ? `limit=${limit}` : '', cursor !== undefined ? `cursor=${encodeURIComponent(cursor)}` : ''].filter(Boolean).join('&');
      return { path: query ? `${root}?${query}` : root };
    },
    detail: (id: string): GenerationRequest => ({ path: path(id) }),
    cancel: (id: string): GenerationRequest => ({ path: path(id) + '/cancel', method: 'POST', json: {} }),
    download: (id: string, delivery: string, name: string, range?: FileRange): GenerationRequest => {
      if (range && (!Number.isSafeInteger(range.offset) || range.offset < 0 || !Number.isSafeInteger(range.maxBytes) ||
          range.maxBytes < 1 || range.maxBytes > MAX_FILE_CHUNK_BYTES || range.offset > Number.MAX_SAFE_INTEGER - range.maxBytes)) throw new Error('Invalid file range.');
      return { path: path(id) + '/deliveries/' + deliveryId(delivery) + '/files/' + fileName(name), download: true,
        ...(range ? { headers: { Range: `bytes=${range.offset}-${range.offset + range.maxBytes - 1}` } } : {}) };
    },
  };
}

type UploadQuote = FileBatchQuote | CustomerEnvBatchQuote;
/** What a quote on a file and one on a customer environment must both repeat of their request. */
const sameUpload = (quote: UploadQuote, input: FileQuoteInput | CustomerEnvQuoteInput) =>
  quote.model === input.model && quote.revision === input.revision && quote.adapter === input.adapter &&
  optional(input.max_new_tokens, v => quote.max_new_tokens === v) &&
  optional(input.output_format, v => quote.output_format === undefined || quote.output_format === v) &&
  (quote.grader ?? null) === (input.grader ?? null) && (input.grader !== undefined) === (quote.purpose === 'eval');
/** The service writes "no limit" as 0, and leaves a zero min_p out. */
const sameSampling = (quote: CustomerEnvBatchQuote['sampling'], input: CustomerEnvQuoteInput['sampling'] = {}) =>
  optional(input.temperature, v => quote.temperature === v) && optional(input.top_p, v => quote.top_p === v) &&
  optional(input.top_k, v => Math.max(0, quote.top_k) === Math.max(0, v as number)) && optional(input.min_p, v => (quote.min_p ?? 0) === v);
const isEnvInput = (input: BatchQuoteInput): input is CustomerEnvQuoteInput =>
  'env' in input && isCustomerEnvId(input.env) && !isCatalogVersionId(input.env);
function quoteMatches(quote: BatchQuote, input: BatchQuoteInput): boolean {
  if ('input_file_id' in input) return isFileQuote(quote) && quote.input_file_id === input.input_file_id && sameUpload(quote, input);
  if (isEnvInput(input))
    return isCustomerEnvQuote(quote) && quote.env === input.env && sameUpload(quote, input) &&
      optional(input.prompt_count, v => quote.prompt_count === v) && optional(input.samples_per_prompt, v => quote.samples_per_prompt === v) &&
      optional(input.seed, v => quote.seed === v) && sameSampling(quote.sampling, input.sampling);
  if (isFileQuote(quote) || isCustomerEnvQuote(quote)) return false;
  if (quote.model !== input.model || quote.prompt_count !== input.prompt_count || quote.samples_per_prompt !== input.samples_per_prompt ||
      quote.max_new_tokens !== input.max_new_tokens || quote.thinking !== input.thinking) return false;
  if ('source' in input) return 'source' in quote && quote.source === input.source;
  // One of our own versions is answered under its catalog name, which only the service knows.
  return 'revision' in quote && quote.revision === input.revision && (isCatalogVersionId(input.env) || quote.env === input.env) &&
    quote.adapter === input.adapter &&
    Object.entries(input.sampling ?? {}).every(([key, value]) => quote.sampling[key as keyof typeof quote.sampling] === value);
}
export function assertGenerationQuoteMatches(quote: BatchQuote, input: BatchQuoteInput): void {
  if (!quoteMatches(quote, input)) throw new Error('The quoted configuration changed. Request a new quote.');
}
export function parseGenerationResponse(operation: GenerationOperation, value: unknown, audience: GenerationAudience = 'key', expected: { input?: BatchQuoteInput; id?: string } = {}) {
  switch (operation) {
    case 'catalog': return audience === 'browser' ? parseGenerationCatalog(value) : parseBatchCatalog(value);
    case 'quote': {
      const quote = parseBatchQuote(value);
      if (expected.input) assertGenerationQuoteMatches(quote, expected.input);
      return quote;
    }
    case 'orders': return audience === 'browser' ? parseBatchOrders(value) : parseGenerationOrders(value);
    case 'order': {
      const order = audience === 'browser' ? parseBatchOrderResponse(value) : parseGenerationOrderResponse(value);
      if (expected.id !== undefined && order.id !== expected.id) throw new Error('The order response did not match this request.');
      return order;
    }
  }
}
export type GenerationJsonTransport = (path: string, init?: RequestInit) => Promise<unknown>;
type GenerationClient<Order, Orders> = {
  catalog(signal?: AbortSignal): Promise<GenerationCatalog | BatchCatalog>;
  quote(input: BatchQuoteInput, signal?: AbortSignal): Promise<BatchQuote>;
  create(quoteId: string, requestKey: string): Promise<Order>;
  orders(page?: { limit?: number; cursor?: string }, signal?: AbortSignal): Promise<Orders>;
  detail(id: string, signal?: AbortSignal): Promise<Order>;
  cancel(id: string): Promise<Order>;
  downloadPath(id: string, deliveryId: string, name: string): string;
};
export function createGenerationClient(request: GenerationJsonTransport, options: { audience: 'browser' }): GenerationClient<BatchOrderDetail, ListPage<BatchOrder>>;
export function createGenerationClient(request: GenerationJsonTransport, options?: { audience: 'key' }): GenerationClient<GenerationOrderDetail, ListPage<GenerationOrder>>;
export function createGenerationClient(request: GenerationJsonTransport, options: { audience: GenerationAudience } = { audience: 'key' }) {
  const audience = options.audience;
  const requests = generationRequests(audience);
  const call = async (r: GenerationRequest, signal?: AbortSignal) => {
    try {
      return await request(r.path, {
        ...(r.method ? { method: r.method } : {}), ...(r.headers ? { headers: r.headers } : {}),
        ...(r.json !== undefined ? { body: JSON.stringify(r.json) } : {}), ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (r.method !== 'POST') throw error;
      if (error instanceof GenerationApiError && ['outcome_unknown', 'credential_required', 'invalid_origin', 'invalid_route', 'invalid_credential', 'invalid_timeout', 'request_too_large', 'writes_disabled'].includes(error.code)) throw error;
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) throw error;
      throw new GenerationApiError('outcome_unknown', typeof status === 'number' ? status : undefined, r.headers?.['Idempotency-Key'], undefined,
        error instanceof GenerationApiError ? error.requestId : undefined, error instanceof GenerationApiError ? error.retryAfterSeconds : undefined);
    }
  };
  const parseOrder = (v: unknown) => audience === 'browser' ? parseBatchOrderResponse(v) : parseGenerationOrderResponse(v);
  const owned = (v: unknown, id: string) => {
    const order = parseOrder(v);
    if (order.id !== id) throw new Error('The order response did not match this request.');
    return order;
  };
  return {
    catalog: async (signal?: AbortSignal) => { const value = await call(requests.catalog(), signal); return audience === 'browser' ? parseGenerationCatalog(value) : parseBatchCatalog(value); },
    quote: async (input: BatchQuoteInput, signal?: AbortSignal) => {
      const quote = parseBatchQuote(await call(requests.quote(input), signal));
      assertGenerationQuoteMatches(quote, input);
      return quote;
    },
    create: async (quoteId: string, requestKey: string) => {
      const value = await call(requests.create(quoteId, requestKey));
      try { return parseOrder(value); }
      catch { throw new GenerationApiError('outcome_unknown', undefined, requestKey); }
    },
    orders: async (page?: { limit?: number; cursor?: string }, signal?: AbortSignal) => {
      const value = await call(requests.orders(page), signal);
      return audience === 'browser' ? parseBatchOrders(value) : parseGenerationOrders(value);
    },
    detail: async (id: string, signal?: AbortSignal) => owned(await call(requests.detail(id), signal), id),
    cancel: async (id: string) => {
      const value = await call(requests.cancel(id));
      let order;
      try { order = parseOrder(value); }
      catch { throw new GenerationApiError('outcome_unknown'); }
      if (order.id !== id) throw new GenerationApiError('outcome_unknown', undefined, undefined, 'The cancellation response did not match this order.');
      return order;
    },
    downloadPath: (id: string, delivery: string, name: string) => requests.download(id, delivery, name).path,
  };
}
