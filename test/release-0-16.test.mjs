import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  ADAPTER_SOURCES, ADAPTER_STATUSES, FILE_GRADERS, GenerationApiError, OFFICIAL_SKILLS, adapterRequests,
  assertEvaluationQuoteMatches, assertGenerationQuoteMatches, createAdapterClient, createEvaluationClient,
  createEvaluationTransport, createGenerationClient, createGenerationTransport, isAdapterId, parseAdapter,
  parseAdapterDeleted, parseAdapterList, parseBatchOrders, parseBatchQuote, parseEvaluationOrder,
  parseEvaluationOrders, parseEvaluationQuote, parseEvaluationQuoteInput, parseFileEvaluation, parseFileQuoteInput,
  parseGenerationOrderResponse, parseGenerationOrders, parseGenerationQuoteInput,
} from '../dist/index.js';
import { parseCheckpointConfig } from '../examples/evaluate-checkpoint.mjs';
import { fixture } from './evaluation-fixture.mjs';
import { createValidator } from './schema-validator.mjs';

const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const pkg = await json('../package.json');
const reference = await json('./fixtures/platform-v1.openapi.json');
const contracts = {
  generation: await json('../contracts/generation.openapi.json'),
  evaluations: await json('../contracts/evaluations.openapi.json'),
  openai: await json('../contracts/openai-batch.openapi.json'),
  adapters: await json('../contracts/adapters.openapi.json'),
};
const validators = Object.fromEntries(Object.entries({ ...contracts, reference }).map(([name, spec]) => [name, createValidator(spec)]));
const valid = (contract, schema, value) => assert.deepEqual(validators[contract].errors(schema, value), [], `${contract} ${schema}`);
const invalid = (contract, schema, value) => assert.notDeepEqual(validators[contract].errors(schema, value), [], `${contract} ${schema} should refuse`);
const example = (contract, name) => structuredClone(contracts[contract].components.examples[name].value);
const page = data => ({ object: 'list', data, has_more: false, next_cursor: null });
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ADAPTER = `adp-${uuid(1)}`;
const OTHER = `adp-${uuid(2)}`;
const MALFORMED = ['adp-1', 'ADP-' + uuid(1), uuid(1), `adp-${uuid(1)}/x`, '', 7];
const LATER = 'sql_rows_v1';
const KEY = 'original-request-key-0001';

/** A graded order on a file, as the service answers it: its summary holds one entry named after the grader. */
function graded(id, grader, change = {}) {
  const order = example('generation', 'keyFileEvaluationOrder');
  const metrics = Object.values(order.evaluation.summary.envs)[0];
  const rename = value => JSON.parse(JSON.stringify(value).replaceAll(order.id, id));
  return { ...order, id, deliveries: rename(order.deliveries), evaluation: { ...order.evaluation, grader, summary: { ...order.evaluation.summary, envs: { [grader]: metrics } } }, ...change };
}
const pending = (id, grader) => ({ ...graded(id, grader), status: 'running', finished_at: null, deliveries: undefined, refunded_usd: undefined, evaluation: { grader, status: 'pending', complete: null, summary: null } });
const wire = value => JSON.parse(JSON.stringify(value));

test('a list of batch orders holds the five graders and one added later', async () => {
  assert.deepEqual([...FILE_GRADERS], ['boxed_math_v1', 'exact_match_v1', 'numeric_v1', 'choice_v1', 'json_match_v1']);
  const graders = [...FILE_GRADERS, LATER];
  const list = wire(page([
    ...graders.map((grader, i) => pending(uuid(10 + i), grader)),
    ...graders.map((grader, i) => graded(uuid(20 + i), grader)),
    example('generation', 'keyOrder'),
  ].map(({ deliveries: _d, refunded_usd: _r, ...order }) => order)));
  valid('generation', 'KeyOrdersResponse', list);
  for (const order of list.data) valid('reference', 'KeyOrder', order);
  const orders = parseGenerationOrders(list).data;
  assert.equal(orders.length, 13);
  assert.deepEqual(orders.slice(0, 12).map(o => o.evaluation.grader), [...graders, ...graders]);
  assert.deepEqual(orders.slice(6, 12).map(o => Object.keys(o.evaluation.summary.envs)), graders.map(g => [g]));
  assert.equal(orders.at(11).evaluation.summary.envs[LATER]['pass@1'].value, 0.5);
  assert.equal(orders.at(12).evaluation, undefined);

  // The same list through the client, and each order on its own.
  const client = createGenerationClient(async path => path === '/api/v1/batches' ? list : graded(path.split('/').at(-1), LATER));
  assert.deepEqual((await client.orders()).data, orders);
  assert.equal((await client.detail(uuid(25))).evaluation.grader, LATER);
  const detail = graded(uuid(25), LATER);
  valid('generation', 'KeyOrderResponse', detail);
  assert.deepEqual(parseGenerationOrderResponse(detail).evaluation, detail.evaluation);

  // A name that is not text is still a broken answer.
  for (const grader of ['', ' ', 'a\nb', 7, null, 'x'.repeat(301)])
    assert.throws(() => parseFileEvaluation({ grader, status: 'pending', complete: null, summary: null }), String(grader));
});

test('a quote asks for one of the five graders and shows the grader it is answered with', async () => {
  const input = example('generation', 'fileEvaluationQuoteInput');
  for (const grader of FILE_GRADERS) {
    const wanted = { ...input, grader };
    assert.deepEqual(parseFileQuoteInput(wanted), wanted);
    valid('generation', 'FileQuoteInput', wanted);
    const quote = { ...example('generation', 'fileEvaluationQuote'), grader };
    valid('generation', 'FileQuote', quote);
    assertGenerationQuoteMatches(parseBatchQuote(quote), wanted);
    valid('openai', 'CreateBatch', { input_file_id: input.input_file_id, endpoint: '/v1/chat/completions', completion_window: '24h', metadata: { revision: input.revision, reliquary_grader: grader } });
  }
  assert.throws(() => parseFileQuoteInput({ ...input, grader: LATER }));
  invalid('generation', 'FileQuoteInput', { ...input, grader: LATER });
  const later = { ...example('generation', 'fileEvaluationQuote'), grader: LATER };
  valid('generation', 'FileQuote', later);
  assert.equal(parseBatchQuote(later).grader, LATER);
  await assert.rejects(createGenerationClient(async () => later).quote(input), /quoted configuration changed/);
});

test('a batch quote and its order carry the adapter', async () => {
  const input = example('generation', 'fileAdapterQuoteInput');
  const quote = example('generation', 'fileAdapterQuote');
  assert.equal(input.adapter, ADAPTER);
  assert.deepEqual(parseFileQuoteInput(input), input);
  for (const contract of ['generation', 'reference']) { valid(contract, 'FileQuoteInput', input); valid(contract, 'FileQuote', quote); }
  const order = graded(uuid(30), 'numeric_v1', { adapter: ADAPTER });
  valid('generation', 'KeyOrderResponse', order);
  valid('reference', 'KeyOrderDetail', order);

  const sent = [];
  const client = createGenerationClient(async (path, init) => {
    sent.push([init.method ?? 'GET', path, init.body && JSON.parse(init.body)]);
    if (path.endsWith('/quotes')) return quote;
    return path === '/api/v1/batches' && !init.method ? page([(({ deliveries, refunded_usd, ...o }) => o)(order)]) : order;
  });
  assert.equal((await client.quote(input)).adapter, ADAPTER);
  assert.equal((await client.create(quote.id, KEY)).adapter, ADAPTER);
  assert.equal((await client.orders()).data[0].adapter, ADAPTER);
  assert.equal((await client.detail(order.id)).adapter, ADAPTER);
  assert.deepEqual(sent.slice(0, 2), [['POST', '/api/v1/batches/quotes', input], ['POST', '/api/v1/batches', { quote_id: quote.id }]]);

  // An answer on another adapter, on the base alone, or on an adapter nobody asked for is not this quote.
  const { adapter: _a, ...base } = input;
  const { adapter: _q, ...baseQuote } = quote;
  for (const answer of [{ ...quote, adapter: OTHER }, { ...quote, adapter: null }, baseQuote])
    await assert.rejects(createGenerationClient(async () => answer).quote(input), /quoted configuration changed/);
  await assert.rejects(createGenerationClient(async () => quote).quote(base), /quoted configuration changed/);
  // Absent and null both mean the base alone.
  for (const answer of [baseQuote, { ...baseQuote, adapter: null }]) {
    valid('generation', 'FileQuote', answer);
    const read = await createGenerationClient(async () => answer).quote(base);
    assert.ok(!Object.hasOwn(read, 'adapter'));
  }
  assert.ok(!Object.hasOwn(parseGenerationOrderResponse({ ...order, adapter: null }), 'adapter'));
  for (const adapter of MALFORMED) {
    assert.throws(() => parseFileQuoteInput({ ...input, adapter }), String(adapter));
    assert.throws(() => parseBatchQuote({ ...quote, adapter }), String(adapter));
    assert.throws(() => parseGenerationOrderResponse({ ...order, adapter }), String(adapter));
    invalid('generation', 'FileQuoteInput', { ...input, adapter });
  }
  assert.throws(() => parseFileQuoteInput({ ...input, adapter: null }));
});

test('a pinned quote keeps the adapter for the service to refuse, a catalogue source does not take one', async () => {
  const input = { ...example('generation', 'pinnedQuoteInput'), adapter: ADAPTER };
  const quote = { ...example('generation', 'pinnedQuote'), adapter: ADAPTER };
  assert.deepEqual(parseGenerationQuoteInput(input), input);
  valid('generation', 'PinnedQuoteInput', input);
  // No adapter runs on a catalog environment (400 adapter_unsupported): the reference no longer offers the field.
  invalid('reference', 'PinnedQuoteInput', input);
  for (const contract of ['generation', 'reference']) valid(contract, 'PinnedQuote', quote);
  assertGenerationQuoteMatches(parseBatchQuote(quote), input);
  assert.throws(() => assertGenerationQuoteMatches(parseBatchQuote({ ...quote, adapter: OTHER }), input), /quoted configuration changed/);
  assert.throws(() => assertGenerationQuoteMatches(parseBatchQuote(example('generation', 'pinnedQuote')), input), /quoted configuration changed/);
  assert.throws(() => parseGenerationQuoteInput({ ...input, adapter: 'adp-1' }));
  assert.throws(() => parseGenerationQuoteInput({ ...example('generation', 'catalogQuoteInput'), adapter: ADAPTER }));
  invalid('generation', 'CatalogQuoteInput', { ...example('generation', 'catalogQuoteInput'), adapter: ADAPTER });
});

test('an order on a customer environment shows its adapter', () => {
  const env = `customer:acct-1/support-tickets@${'a'.repeat(64)}`;
  const { input_file_id: _f, purpose: _p, evaluation: _e, deliveries: _d, refunded_usd: _r, ...order } = graded(uuid(31), 'numeric_v1');
  const listed = { ...order, env, adapter: ADAPTER };
  valid('generation', 'KeyOrdersResponse', page([listed]));
  assert.equal(parseGenerationOrders(page([listed])).data[0].adapter, ADAPTER);
  // The browser's own list shares the parser.
  const billing = { status: 'settled', reserved_micro_usd: 2925130, held_micro_usd: 0, charged_micro_usd: 2925114, released_micro_usd: 16 };
  assert.equal(parseBatchOrders(page([{ ...listed, billing }])).data[0].adapter, ADAPTER);
});

test('an evaluation quote and its order carry the adapter', async () => {
  const input = { ...example('evaluations', 'subnetQuoteInput'), adapter: ADAPTER };
  const quote = { ...example('evaluations', 'subnetQuote'), adapter: ADAPTER };
  assert.deepEqual(parseEvaluationQuoteInput(input), input);
  valid('evaluations', 'QuoteInput', input); valid('evaluations', 'Quote', quote);
  valid('reference', 'EvalQuoteInput', input); valid('reference', 'EvalQuote', quote);
  const f = fixture();
  const order = { ...f.order, quote_id: quote.id, adapter: ADAPTER };
  valid('evaluations', 'Order', order);

  const sent = [];
  const client = createEvaluationClient(async (path, init = {}) => {
    sent.push([init.method ?? 'GET', path, init.body && JSON.parse(init.body)]);
    return path.endsWith('/quotes') ? quote : order;
  });
  assert.equal((await client.quote(input)).adapter, ADAPTER);
  assert.deepEqual(sent[0], ['POST', '/api/v1/evaluations/quotes', input]);
  assert.equal((await client.create(quote.id, KEY, order.client_ref)).adapter, ADAPTER);
  assert.equal((await client.detail(order.id)).adapter, ADAPTER);
  const { refunded_usd: _r, summary: _s, generation: _g, files: _f, ...listed } = order;
  assert.equal(parseEvaluationOrders(page([listed])).data[0].adapter, ADAPTER);

  const { adapter: _a, ...base } = input;
  const { adapter: _q, ...baseQuote } = quote;
  for (const answer of [{ ...quote, adapter: OTHER }, { ...quote, adapter: null }, baseQuote])
    assert.throws(() => assertEvaluationQuoteMatches(parseEvaluationQuote(answer), input), /does not match the reviewed request/);
  assert.throws(() => assertEvaluationQuoteMatches(parseEvaluationQuote(quote), base), /does not match the reviewed request/);
  assertEvaluationQuoteMatches(parseEvaluationQuote({ ...baseQuote, adapter: null }), base);
  assert.ok(!Object.hasOwn(parseEvaluationOrder({ ...order, adapter: null }), 'adapter'));
  for (const adapter of MALFORMED) {
    assert.throws(() => parseEvaluationQuoteInput({ ...input, adapter }), String(adapter));
    assert.throws(() => parseEvaluationQuote({ ...quote, adapter }), String(adapter));
    assert.throws(() => parseEvaluationOrder({ ...order, adapter }), String(adapter));
    invalid('evaluations', 'QuoteInput', { ...input, adapter });
  }
  assert.throws(() => parseEvaluationQuoteInput({ ...input, adapter: null }));
});

// The adapter refusals of the published reference, by operation. The first list is compared with the reference, so
// a code it gains fails here until the client documents it.
const REFUSALS = {
  createBatchQuote: { 400: ['adapter_model_mismatch', 'adapter_unsupported', 'invalid_adapter'], 404: ['adapter_not_found', 'adapters_unavailable'], 409: ['adapter_not_ready', 'adapter_refused'], 422: ['adapter_greedy_unsupported'] },
  createBatch: { 404: ['adapters_unavailable'], 409: ['adapter_not_ready'] },
  createEvaluationQuote: { 400: ['adapter_model_mismatch', 'invalid_adapter'], 404: ['adapter_not_found', 'adapters_unavailable'], 409: ['adapter_not_ready', 'adapter_refused'], 422: ['adapter_greedy_unsupported', 'adapter_unsupported'] },
  createEvaluation: { 404: ['adapters_unavailable'], 409: ['adapter_not_ready'] },
  listAdapters: { 400: ['invalid_cursor', 'invalid_limit'], 401: ['authentication_required'], 403: ['insufficient_scope'], 404: ['adapters_unavailable', 'not_available', 'not_found'] },
  getAdapter: { 401: ['authentication_required'], 403: ['insufficient_scope'], 404: ['adapters_unavailable', 'not_available', 'not_found'] },
  deleteAdapter: { 401: ['authentication_required'], 403: ['insufficient_scope'], 404: ['adapters_unavailable', 'not_available', 'not_found'], 409: ['invalid_state'] },
};
const PATHS = {
  createBatchQuote: ['generation', '/api/v1/batches/quotes', 'post'], createBatch: ['generation', '/api/v1/batches', 'post'],
  createEvaluationQuote: ['evaluations', '/api/v1/evaluations/quotes', 'post'], createEvaluation: ['evaluations', '/api/v1/evaluations', 'post'],
  listAdapters: ['adapters', '/api/v1/adapters', 'get'], getAdapter: ['adapters', '/api/v1/adapters/{adapter_id}', 'get'], deleteAdapter: ['adapters', '/api/v1/adapters/{adapter_id}', 'delete'],
};

test('the documented adapter refusals are the ones of the reference, and the contracts name each of them', () => {
  for (const [operation, expected] of Object.entries(REFUSALS)) {
    const [contract, path, method] = PATHS[operation];
    const documented = reference.paths[path][method];
    assert.equal(documented.operationId, operation);
    const adaptersOnly = contract === 'adapters';
    const found = {};
    for (const [status, response] of Object.entries(documented.responses)) {
      const codes = (response['x-error-codes'] ?? []).filter(code => adaptersOnly || /adapter/.test(code)).sort();
      if (codes.length) found[status] = codes;
    }
    assert.deepEqual(found, expected, operation);
    const shipped = contracts[contract].paths[path.replace('{adapter_id}', '{adapterId}')][method].responses;
    for (const [status, codes] of Object.entries(expected))
      for (const code of codes) assert.match(shipped[status].description, new RegExp(`\\b${code}\\b`), `${operation} ${status} ${code}`);
  }
});

test('each refusal reaches the caller with its code and status, never as an unknown outcome', async () => {
  const refuse = (status, code) => async () => Response.json({ error: { code, message: 'The reason, in the API\'s words.' } }, { status, headers: { 'X-Request-ID': 'request-a:1' } });
  const options = (status, code) => ({ apiKey: 'test-key', fetch: refuse(status, code) });
  const file = example('generation', 'fileAdapterQuoteInput');
  const set = { ...example('evaluations', 'subnetQuoteInput'), adapter: ADAPTER };
  const calls = {
    createBatchQuote: o => createGenerationClient(createGenerationTransport(o).request).quote(file),
    createBatch: o => createGenerationClient(createGenerationTransport(o).request).create('quote-a', KEY),
    createEvaluationQuote: o => createEvaluationClient(createEvaluationTransport(o).request).quote(set),
    createEvaluation: o => createEvaluationClient(createEvaluationTransport(o).request).create('quote-a', KEY),
    listAdapters: o => createAdapterClient(createGenerationTransport(o).request).list(),
    getAdapter: o => createAdapterClient(createEvaluationTransport(o).request).get(ADAPTER),
    deleteAdapter: o => createAdapterClient(createGenerationTransport(o).request).delete(ADAPTER),
  };
  let checked = 0;
  for (const [operation, expected] of Object.entries(REFUSALS))
    for (const [status, codes] of Object.entries(expected))
      for (const code of codes) {
        await assert.rejects(calls[operation](options(Number(status), code)), error => {
          assert.ok(error instanceof GenerationApiError, `${operation} ${code}`);
          assert.deepEqual([error.code, error.status, error.requestId], [code, Number(status), 'request-a:1'], operation);
          return true;
        });
        checked++;
      }
  assert.equal(checked, 38);
});

test('adapters list, read and end an upload through either key', async () => {
  const list = example('adapters', 'adapterList');
  const [uploading, ready, refused] = list.data;
  for (const [transport, name] of [[createGenerationTransport, 'orders'], [createEvaluationTransport, 'evaluations']]) {
    const seen = [];
    const client = createAdapterClient(transport({ apiKey: `${name}-key`, fetch: async (url, init) => {
      seen.push([init.method, url.pathname + url.search, new Headers(init.headers).get('Authorization'), init.body ?? null]);
      if (init.method === 'DELETE') return Response.json(example('adapters', 'adapterDeleted'));
      return Response.json(url.pathname === '/api/v1/adapters' ? { ...list, has_more: true, next_cursor: 'eyJhdCI6MX0' } : ready);
    } }).request);
    const first = await client.list();
    assert.deepEqual(first.data, list.data);
    assert.equal(first.next_cursor, 'eyJhdCI6MX0');
    await client.list({ limit: 100, cursor: first.next_cursor });
    assert.deepEqual(await client.get(ready.id), ready);
    assert.deepEqual(await client.delete(uploading.id), { object: 'adapter', id: uploading.id, deleted: true });
    const auth = `Bearer ${name}-key`;
    assert.deepEqual(seen, [
      ['GET', '/api/v1/adapters', auth, null], ['GET', '/api/v1/adapters?limit=100&cursor=eyJhdCI6MX0', auth, null],
      ['GET', `/api/v1/adapters/${ready.id}`, auth, null], ['DELETE', `/api/v1/adapters/${uploading.id}`, auth, null]]);
  }
  assert.deepEqual([uploading.upload, ready.upload, refused.reason], [{ part_size: 8388608, parts: 20 }, undefined, 'rank 64 over 32']);
  // Another adapter's answer is refused; after a deletion the outcome is unknown, never a success.
  const wrong = createAdapterClient(async (_path, init) => init.method ? { object: 'adapter', id: OTHER, deleted: true } : { ...ready, id: OTHER });
  await assert.rejects(wrong.get(ADAPTER), /did not match/);
  await assert.rejects(wrong.delete(ADAPTER), error => error.code === 'outcome_unknown');
  await assert.rejects(createAdapterClient(async () => ({ ok: true })).delete(ADAPTER), error => error.code === 'outcome_unknown');
});

test('a deletion without a definite answer is an unknown outcome', async () => {
  const run = answer => createAdapterClient(createGenerationTransport({ apiKey: 'test-key', fetch: answer }).request).delete(ADAPTER);
  for (const status of [302, 408, 500, 502, 503])
    await assert.rejects(run(async () => new Response('{}', { status })), error => error.code === 'outcome_unknown' && error.status === status, String(status));
  await assert.rejects(run(async () => { throw new TypeError('connection lost'); }), error => error.code === 'outcome_unknown');
  await assert.rejects(run(async () => new Response('<html>', { status: 200 })), error => error.code === 'outcome_unknown');
});

test('adapter readers follow the contract and keep a state added later', () => {
  const adapter = example('adapters', 'adapter');
  for (const contract of ['adapters', 'reference']) {
    valid(contract, 'AdapterList', example('adapters', 'adapterList'));
    valid(contract, 'Adapter', adapter);
    valid(contract, 'AdapterDeleted', example('adapters', 'adapterDeleted'));
  }
  assert.deepEqual([...ADAPTER_STATUSES], reference.components.schemas.Adapter.properties.status.enum);
  assert.deepEqual([...ADAPTER_SOURCES], reference.components.schemas.Adapter.properties.source.enum);
  assert.deepEqual(contracts.adapters.components.schemas.Adapter.required, reference.components.schemas.Adapter.required);
  assert.deepEqual(parseAdapter({ ...adapter, added_later: true }), adapter);
  // An RL order's adapter while its files are copied: no size, no digest, no part to send.
  const copying = { ...adapter, status: 'uploading', bytes: 0, sha256: null };
  valid('reference', 'Adapter', copying);
  assert.deepEqual(parseAdapter(copying), copying);
  // One adapter in a new state must not hide the others.
  const later = parseAdapterList(page([adapter, { ...adapter, id: OTHER, status: 'archived', source: 'import' }]));
  assert.deepEqual(later.data.map(a => [a.status, a.source]), [['ready', 'rl_order'], ['archived', 'import']]);
  const long = { ...adapter, status: 'refused', reason: 'module not allowed: a\nb\t' + 'x'.repeat(480) };
  assert.equal(parseAdapter(long).reason, long.reason);
  for (const broken of [
    null, [], { ...adapter, object: 'file' }, { ...adapter, id: 'adp-1' }, { ...adapter, name: 7 }, { ...adapter, model: '' }, { ...adapter, revision: 'main' },
    { ...adapter, source: null }, { ...adapter, rl_order_id: 7 }, { ...adapter, status: '' }, { ...adapter, reason: undefined }, { ...adapter, bytes: -1 }, { ...adapter, bytes: '12' },
    { ...adapter, sha256: 'D'.repeat(64) }, { ...adapter, created_at: 'yesterday' }, { ...adapter, updated_at: 1 }, { ...adapter, upload: { part_size: 0, parts: 1 } }, { ...adapter, upload: null },
  ]) assert.throws(() => parseAdapter(broken), /unexpected response/);
  assert.throws(() => parseAdapterList(page([adapter, adapter])));
  assert.throws(() => parseAdapterList({ data: [adapter] }));
  for (const broken of [{}, { object: 'adapter', id: ADAPTER, deleted: false }, { object: 'adapter', id: 'adp-1', deleted: true }]) assert.throws(() => parseAdapterDeleted(broken));
  assert.ok(isAdapterId(ADAPTER));
  for (const id of MALFORMED) assert.ok(!isAdapterId(id));
});

test('adapter requests and both transports open only the list, one adapter and its deletion', async () => {
  const requests = adapterRequests();
  assert.deepEqual(requests.list(), { path: '/api/v1/adapters' });
  assert.deepEqual(requests.delete(ADAPTER), { path: `/api/v1/adapters/${ADAPTER}`, method: 'DELETE' });
  for (const query of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { cursor: 'a&b' }, { cursor: '' }]) assert.throws(() => requests.list(query));
  for (const id of [...MALFORMED, '..', '../batches']) { assert.throws(() => requests.get(id)); assert.throws(() => requests.delete(id)); }
  let calls = 0;
  for (const create of [createGenerationTransport, createEvaluationTransport]) {
    const { request } = create({ apiKey: 'test-key', fetch: async () => { calls++; return new Response('{}'); } });
    for (const [method, path] of [
      ['POST', '/api/v1/adapters'], ['DELETE', '/api/v1/adapters'], ['PUT', `/api/v1/adapters/${ADAPTER}`], ['POST', `/api/v1/adapters/${ADAPTER}`], ['PATCH', `/api/v1/adapters/${ADAPTER}`],
      ['PUT', `/api/v1/adapters/${ADAPTER}/parts/1`], ['POST', `/api/v1/adapters/${ADAPTER}/complete`], ['GET', '/api/v1/adapters/other'], ['GET', '/api/v1/adapters?limit=0'],
      ['GET', '/api/v1/adapters?status=ready'], ['GET', '/api/v1/adapters?limit=1&limit=2'], ['GET', `/api/v1/adapters/${ADAPTER}?limit=1`], ['DELETE', `/api/v1/adapters/${ADAPTER}?limit=1`],
      ['DELETE', '/api/v1/batches/order-a'], ['DELETE', '/api/v1/evaluations/order-a'], ['DELETE', '/api/v1/files/file-a'],
    ]) await assert.rejects(request(path, { method }), error => error.code === 'invalid_route', `${method} ${path}`);
    await assert.rejects(create({ fetch: async () => { calls++; return new Response('{}'); } }).request('/api/v1/adapters'), error => error.code === 'credential_required');
  }
  assert.equal(calls, 0);
});

test('the adapters contract covers those three operations for either scope', () => {
  const spec = contracts.adapters;
  assert.equal(spec.openapi, '3.1.1');
  assert.equal(spec.info.version, '0.1.0');
  assert.equal(pkg.exports['./adapters/openapi'], './contracts/adapters.openapi.json');
  assert.equal(pkg.exports['./adapters'].import, './dist/adapters.js');
  assert.deepEqual(Object.entries(spec.paths).map(([path, methods]) => [path, Object.keys(methods)]),
    [['/api/v1/adapters', ['get']], ['/api/v1/adapters/{adapterId}', ['get', 'delete']]]);
  const { errors, resolve } = validators.adapters;
  const walk = value => { if (!value || typeof value !== 'object') return; if (value.$ref) resolve(value.$ref); for (const child of Object.values(value)) walk(child); };
  walk(spec);
  for (const operation of Object.values(spec.paths).flatMap(Object.values)) {
    assert.deepEqual(operation.security, [{ workspaceKey: [] }]);
    assert.deepEqual(operation['x-accepted-api-key-scopes'], ['orders:write', 'evaluations:write']);
    for (const [status, response] of Object.entries(operation.responses)) {
      const media = response.content['application/json'];
      if (Number(status) >= 400) assert.equal(media.schema.$ref, '#/components/schemas/ApiError');
      else for (const entry of Object.values(media.examples)) assert.deepEqual(errors(media.schema, resolve(entry.$ref).value), []);
    }
  }
});

test('a checkpoint evaluation refuses an adapter, whose score would pass for its base', () => {
  const { config, input } = fixture();
  assert.equal(parseCheckpointConfig(config).requests.length, 1);
  assert.throws(() => parseCheckpointConfig({ ...config, requests: [{ ...input, adapter: ADAPTER }] }), /scores a whole model/);
});

test('the skills name the graders and where a trained adapter goes', async () => {
  const text = id => readFile(new URL(`../skills/${id}/SKILL.md`, import.meta.url), 'utf8');
  const evaluations = await text('reliquary-evaluations');
  for (const grader of FILE_GRADERS) assert.ok(evaluations.includes(`\`${grader}\``), grader);
  for (const id of ['reliquary-batch', 'reliquary-evaluations', 'reliquary-rl']) assert.ok((await text(id)).includes('- `GET /api/v1/adapters`'), id);
  for (const id of ['reliquary-batch', 'reliquary-evaluations']) assert.ok(OFFICIAL_SKILLS.find(skill => skill.id === id).mcpTools.includes('reliquary_adapters'), id);
});

const cli = (args, env = {}) => new Promise((done, reject) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/reliqua.mjs', import.meta.url)), ...args], { timeout: 15_000,
    env: { ...process.env, RELIQUARY_ORDERS_KEY: '', GENERATION_API_KEY: '', RELIQUARY_EVALUATIONS_KEY: '', EVALUATIONS_API_KEY: '', ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('error', reject);
  child.on('close', code => done({ code, stdout, stderr }));
});

test('reliqua adapters lists, shows and deletes, and keeps the API\'s refusal', async t => {
  const list = example('adapters', 'adapterList');
  const [uploading, ready, refused] = list.data;
  const seen = [];
  let lost = false;
  const server = createServer((request, response) => {
    seen.push([request.method, request.url, request.headers.authorization ?? null]);
    const answer = (value, status = 200) => { response.statusCode = status; response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(value)); };
    const refusal = (status, code, message) => answer({ error: { code, message } }, status);
    if (!['Bearer orders-key', 'Bearer evaluations-key'].includes(request.headers.authorization)) return refusal(401, 'authentication_required', 'Use a valid workspace API key.');
    if (lost) return refusal(502, 'bad_gateway', 'Try again.');
    if (request.url.startsWith('/api/v1/adapters?')) return answer({ ...list, has_more: true, next_cursor: 'c2' });
    if (request.url === '/api/v1/adapters') return answer(list);
    const adapter = list.data.find(a => request.url === `/api/v1/adapters/${a.id}`);
    if (!adapter) return refusal(404, 'not_found', 'Adapter not found.');
    if (request.method !== 'DELETE') return answer(adapter);
    return adapter === uploading ? answer(example('adapters', 'adapterDeleted')) : refusal(409, 'invalid_state', 'Only an adapter still uploading can be deleted.');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const run = (args, env = { RELIQUARY_ORDERS_KEY: 'orders-key' }) => cli(['adapters', ...args, '--origin', origin], env);

  const table = await run(['list']);
  assert.equal(table.code, 0, table.stderr);
  assert.match(table.stdout, /^Adapter\tName\tBase\tSource\tStatus\tUpdated\n/);
  assert.ok(table.stdout.includes(`${ready.id}\texample-adapter\texample/model@${'c'.repeat(40)}\trl_order\tready\t`));
  assert.match(table.stdout, /3 adapters\.\n$/);
  assert.deepEqual(JSON.parse((await run(['list', '--json'], { RELIQUARY_EVALUATIONS_KEY: 'evaluations-key' })).stdout), list);
  assert.match((await run(['list', '--limit', '2', '--cursor', 'c1'])).stdout, /More: --cursor c2\n$/);
  assert.deepEqual(seen, [['GET', '/api/v1/adapters', 'Bearer orders-key'], ['GET', '/api/v1/adapters', 'Bearer evaluations-key'], ['GET', '/api/v1/adapters?limit=2&cursor=c1', 'Bearer orders-key']]);

  const shown = await run(['show', '--adapter', ready.id]);
  assert.match(shown.stdout, /Status: ready\nModel: example\/model\nRevision: c{40}\nSource: rl_order 11111111-/);
  assert.match((await run(['show', '--adapter', refused.id])).stdout, /Status: refused \(rank 64 over 32\)/);
  const missing = await run(['show', '--adapter', `adp-${uuid(9)}`]);
  assert.equal(missing.code, 1);
  assert.deepEqual(JSON.parse(missing.stderr).error, { code: 'not_found', message: 'Adapter not found.', status: 404 });

  seen.length = 0;
  for (const args of [['delete', '--adapter', uploading.id], ['delete', '--confirm-delete'], ['delete', '--adapter', 'adp-1', '--confirm-delete'], ['show'], ['list', '--adapter', ready.id], ['rename']])
    assert.equal((await run(args)).code, 2, args.join(' '));
  assert.equal((await run(['list'], {})).code, 2, 'a key is required');
  assert.deepEqual(seen, [], 'nothing is sent before the arguments are complete');
  const deleted = await run(['delete', '--adapter', uploading.id, '--confirm-delete']);
  assert.equal(deleted.stdout, `${uploading.id} deleted.\n`);
  const kept = await run(['delete', '--adapter', ready.id, '--confirm-delete']);
  assert.equal(kept.code, 1);
  assert.deepEqual(JSON.parse(kept.stderr).error, { code: 'invalid_state', message: 'Only an adapter still uploading can be deleted.', status: 409 });
  lost = true;
  const unknown = JSON.parse((await run(['delete', '--adapter', uploading.id, '--confirm-delete'])).stderr).error;
  assert.equal(unknown.code, 'outcome_unknown');
  assert.match(unknown.message, /reliqua adapters show --adapter adp-/);
});
