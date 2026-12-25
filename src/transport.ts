import { GenerationApiError, generationRequests, MAX_FILE_CHUNK_BYTES, type FileRange, type GenerationJsonTransport } from './generation.js';
import { responseDiagnostics } from './error-diagnostics.js';
import { evaluationRequests } from './evaluations.js';
import { MAX_BATCH_PART_BYTES } from './batch-files.js';

export type GenerationFileChunk = { bytes: Uint8Array; contentType: string; contentRange: string | null };
export type GenerationTransportOptions = {
  origin?: string; apiKey?: string; fetch?: typeof fetch; timeoutMs?: number;
};
async function boundedBody(response: Response, limit: number): Promise<Uint8Array> {
  if (Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel(); throw new GenerationApiError('response_too_large');
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new GenerationApiError('response_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** Scoped customer key transport. Browser callers inject their existing session transport instead. */
function createOrderTransport(options: GenerationTransportOptions, evaluation: boolean) {
  let origin: URL;
  try { origin = new URL(options.origin ?? 'https://api.reliqua.ai'); } catch { throw new GenerationApiError('invalid_origin'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) throw new GenerationApiError('invalid_origin');
  const key = options.apiKey;
  if (key !== undefined && (!key || key !== key.trim() || /[\x00-\x20\x7f]/.test(key) || key.length > 4096)) throw new GenerationApiError('invalid_credential');
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new GenerationApiError('invalid_timeout');
  const fetcher = options.fetch ?? fetch;
  // `stream`: the caller reads the body itself (a file written to disk), never buffered here.
  const exchange = async (path: string, init: RequestInit, fileLimit?: number, stream = false) => {
    const url = new URL(path, origin);
    const method = init.method ?? 'GET';
    const mutating = method !== 'GET';
    const part = !evaluation && /^\/api\/v1\/files\/file-[\w-]{1,80}\/parts\/[1-9][0-9]{0,4}$/.test(url.pathname);
    const files = !evaluation && (/^\/api\/v1\/files(?:\/file-[\w-]{1,80}(?:\/complete|\/content)?)?$/.test(url.pathname) || part);
    // Either key reads the workspace's adapters and abandons an upload.
    const adapter = /^\/api\/v1\/adapters\/adp-[0-9a-f-]{36}$/.test(url.pathname);
    const adapters = adapter || url.pathname === '/api/v1/adapters';
    const allowed = adapters || (evaluation
      ? url.pathname !== '/api/v1/evaluations/webhook-secret' && /^\/api\/v1\/evaluations(?:\/quotes|\/[\w-]{1,64}(?:\/cancel|\/files\/[^/]{1,200})?)?$/.test(url.pathname)
      : files || /^\/api\/v1\/batches(?:\/quotes|\/[\w-]{1,64}(?:\/cancel|\/deliveries\/[\w-]{1,80}\/files\/[^/]{1,200})?)?$/.test(url.pathname));
    const pagedList = method === 'GET' && (url.pathname === '/api/v1/adapters' || (!evaluation && url.pathname === '/api/v1/batches')) && url.search !== '' &&
      [...url.searchParams.keys()].every(k => ['limit', 'cursor'].includes(k)) &&
      [...url.searchParams.keys()].every(k => url.searchParams.getAll(k).length === 1) &&
      [...url.searchParams].every(([k, v]) => k === 'limit' ? /^(?:[1-9][0-9]?|100)$/.test(v) : /^[\w.=~-]{1,512}$/.test(v));
    const fileList = !evaluation && method === 'GET' && url.pathname === '/api/v1/files' && url.searchParams.get('purpose') === 'batch' &&
      [...url.searchParams.keys()].every(k => ['purpose', 'limit', 'cursor'].includes(k)) &&
      [...url.searchParams.keys()].every(k => url.searchParams.getAll(k).length === 1) &&
      [...url.searchParams].every(([k, v]) => k === 'purpose' || (k === 'limit' ? /^(?:[1-9][0-9]?|100)$/.test(v) : /^[A-Za-z0-9_.=~-]{1,512}$/.test(v)));
    const publicRead = url.pathname === (evaluation ? '/api/v1/evaluations/catalog' : '/api/v1/batches/catalog') && method === 'GET';
    const filteredList = evaluation && method === 'GET' && url.pathname === '/api/v1/evaluations' &&
      [...url.searchParams.keys()].every(k => ['quote_id', 'client_ref', 'limit', 'cursor'].includes(k)) &&
      [...url.searchParams.keys()].every(k => url.searchParams.getAll(k).length === 1) &&
      [...url.searchParams].every(([k, v]) => k === 'quote_id' ? /^[\w-]{1,64}$/.test(v) : k === 'limit' ? /^(?:[1-9][0-9]?|100)$/.test(v) : k === 'cursor' ? /^[\w.=~-]{1,512}$/.test(v) : /^[A-Za-z0-9][A-Za-z0-9._:/+=@-]{0,127}$/.test(v));
    if (!path.startsWith('/api/v1/') || path !== url.pathname + url.search || url.origin !== origin.origin || url.hash || (url.search && !filteredList && !fileList && !pagedList) ||
        (!allowed && !publicRead) ||
        !(adapters ? method === 'GET' || (method === 'DELETE' && adapter) : ['GET', 'POST'].includes(method) || (method === 'PUT' && part)) ||
        (part && method !== 'PUT'))
      throw new GenerationApiError('invalid_route');
    if (!publicRead && !key) throw new GenerationApiError('credential_required');
    const headers = new Headers(init.headers);
    headers.delete('Cookie'); headers.delete('Authorization');
    headers.set('Accept', fileLimit === undefined ? 'application/json' : '*/*');
    if (!publicRead) headers.set('Authorization', `Bearer ${key}`);
    if (part) {
      if (!(init.body instanceof Uint8Array) || init.body.byteLength < 1 || init.body.byteLength > MAX_BATCH_PART_BYTES)
        throw new GenerationApiError('request_too_large');
      headers.set('Content-Type', 'application/octet-stream');
    } else if (init.body !== undefined && init.body !== null) {
      if (typeof init.body !== 'string' || new TextEncoder().encode(init.body).length > 32 * 1024) throw new GenerationApiError('request_too_large');
      headers.set('Content-Type', 'application/json');
    }
    const retryKey = headers.get('Idempotency-Key') ?? undefined;
    // A streamed file is bounded by its headers' arrival, not by the time its body takes to read.
    const headersOnly = stream ? new AbortController() : null;
    const timer = headersOnly ? setTimeout(() => headersOnly.abort(), timeoutMs) : undefined;
    const deadline = headersOnly ? headersOnly.signal : AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    let status: number | undefined;
    let diagnostics: ReturnType<typeof responseDiagnostics> = { requestId: undefined, retryAfterSeconds: undefined };
    const failure = (code: string) => new GenerationApiError(code, status, retryKey, undefined, diagnostics.requestId, diagnostics.retryAfterSeconds);
    try {
      const response = await fetcher(url, { method, headers, ...(init.body == null ? {} : { body: init.body }), signal, redirect: 'manual', credentials: 'omit' })
        .finally(() => clearTimeout(timer));
      status = response.status;
      diagnostics = responseDiagnostics(response.headers);
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel(); throw failure(mutating ? 'outcome_unknown' : 'redirect_refused');
      }
      if (stream && response.ok) return { response, bytes: new Uint8Array() };
      const bytes = await boundedBody(response, response.ok && fileLimit !== undefined ? fileLimit : 4 * 1024 * 1024);
      if (!response.ok) {
        if (mutating && (response.status >= 500 || response.status === 408)) throw failure('outcome_unknown');
        let code = `http_${response.status}`;
        try {
          const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
          if (value && typeof value === 'object' && 'error' in value && value.error && typeof value.error === 'object' && 'code' in value.error &&
              typeof value.error.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(value.error.code)) code = value.error.code;
        } catch { /* A refusal may use a plain-text body. */ }
        throw failure(code);
      }
      return { response, bytes };
    } catch (error) {
      if (error instanceof GenerationApiError) {
        if (error.code === 'response_too_large') throw failure(mutating ? 'outcome_unknown' : error.code);
        throw error;
      }
      throw failure(mutating ? 'outcome_unknown' : signal.aborted ? 'request_aborted' : 'upstream_unavailable');
    }
  };
  const request: GenerationJsonTransport = async (path, init = {}) => {
    const { response, bytes } = await exchange(path, init);
    try {
      const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      const diagnostics = responseDiagnostics(response.headers);
      throw new GenerationApiError((init.method ?? 'GET') === 'GET' ? 'invalid_response' : 'outcome_unknown', response.status, new Headers(init.headers).get('Idempotency-Key') ?? undefined, undefined, diagnostics.requestId, diagnostics.retryAfterSeconds);
    }
  };
  return {
    request,
    // A part of a batch file upload: raw bytes, the JSON receipt back. Parts are idempotent: an ambiguous
    // failure is safe to send again.
    putPart: async (path: string, bytes: Uint8Array, signal?: AbortSignal): Promise<unknown> => {
      const { bytes: body } = await exchange(path, { method: 'PUT', body: bytes as unknown as BodyInit, ...(signal ? { signal } : {}) });
      try { return JSON.parse(new TextDecoder().decode(body)) as unknown; }
      catch { throw new GenerationApiError('outcome_unknown'); }
    },
    // A whole owned file from `offset` (Range resume), its body left to the caller to stream to disk.
    stream: async (path: string, offset: number, signal?: AbortSignal): Promise<{ status: number; body: ReadableStream<Uint8Array> | null; total: number | null }> => {
      if (!Number.isSafeInteger(offset) || offset < 0) throw new GenerationApiError('invalid_file_range');
      const { response } = await exchange(path, { ...(offset ? { headers: { Range: `bytes=${offset}-` } } : {}), ...(signal ? { signal } : {}) }, undefined, true);
      let total: number | null = null;
      if (response.status === 206) {
        const match = response.headers.get('Content-Range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (!match || Number(match[1]) !== offset) { await response.body?.cancel(); throw new GenerationApiError('invalid_file_range'); }
        total = Number(match[3]);
      } else if (response.status !== 200 || offset !== 0) {
        await response.body?.cancel(); throw new GenerationApiError('invalid_file_range');
      } else {
        const length = Number(response.headers.get('Content-Length'));
        total = Number.isSafeInteger(length) && response.headers.has('Content-Length') ? length : null;
      }
      return { status: response.status, body: response.body, total };
    },
    download: async (descriptor: { path: string; headers?: Record<string, string> }, range: FileRange, signal?: AbortSignal): Promise<GenerationFileChunk> => {
      const { response, bytes } = await exchange(descriptor.path, { headers: descriptor.headers, ...(signal ? { signal } : {}) }, range.maxBytes);
      if (response.status === 206) {
        const contentRange = response.headers.get('Content-Range');
        const match = contentRange?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (!match || !match.slice(1).every(value => Number.isSafeInteger(Number(value))) || Number(match[1]) !== range.offset || Number(match[2]) < range.offset ||
            Number(match[2]) >= range.offset + range.maxBytes || Number(match[2]) >= Number(match[3]) ||
            bytes.length !== Number(match[2]) - Number(match[1]) + 1) throw new GenerationApiError('invalid_file_range');
      } else if (response.status !== 200 || range.offset !== 0) throw new GenerationApiError('invalid_file_range');
      return { bytes, contentType: response.headers.get('Content-Type') ?? 'application/octet-stream', contentRange: response.headers.get('Content-Range') };
    },
  };
}

export function createGenerationTransport(options: GenerationTransportOptions = {}) {
  const transport = createOrderTransport(options, false);
  return { request: transport.request, putPart: transport.putPart, stream: transport.stream,
    download: (orderId: string, deliveryId: string, name: string, range: FileRange = { offset: 0, maxBytes: MAX_FILE_CHUNK_BYTES }, signal?: AbortSignal) =>
      transport.download(generationRequests().download(orderId, deliveryId, name, range), range, signal),
  };
}

/** Evaluation routes retain their own allowlist and the same bounded exchange. */
export function createEvaluationTransport(options: GenerationTransportOptions = {}) {
  const transport = createOrderTransport(options, true);
  return { request: transport.request,
    download: (orderId: string, name: string, range: FileRange = { offset: 0, maxBytes: MAX_FILE_CHUNK_BYTES }, signal?: AbortSignal) =>
      transport.download(evaluationRequests().download(orderId, name, range), range, signal),
  };
}
