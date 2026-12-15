import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import {
  OFFICIAL_SKILLS, batchFileRequests, createBatchFileClient, createGenerationTransport, createPublicClient,
  parseBatchFileList, parseBatchOrders, parseEnvironmentList, parseEvaluationOrder, parseEvaluationOrders,
  parseGenerationOrderResponse, parseGenerationOrders, parseModelList, isCustomerEnvId,
} from '../dist/index.js';
import { createValidator } from './schema-validator.mjs';

const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const contracts = {
  generation: await json('../contracts/generation.openapi.json'),
  evaluations: await json('../contracts/evaluations.openapi.json'),
};
const validators = Object.fromEntries(Object.entries(contracts).map(([name, spec]) => [name, createValidator(spec)]));
const valid = (contract, schema, value) => assert.deepEqual(validators[contract].errors(schema, value), [], `${contract} ${schema}`);
const example = (contract, name) => structuredClone(contracts[contract].components.examples[name].value);
const REVISION = 'b968826d9c46dd6066d109eabc6255188de91218';
const CUSTOMER = `customer:6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f/support-tickets@${'a'.repeat(64)}`;
const page = data => ({ object: 'list', data, has_more: false, next_cursor: null });

test('no contract or shipped text names a retired route', async () => {
  const files = (await readdir(new URL('../contracts/', import.meta.url))).filter(name => name.endsWith('.json'));
  for (const name of files) {
    const text = await readFile(new URL(`../contracts/${name}`, import.meta.url), 'utf8');
    for (const needle of ['dataset-orders', 'generation/catalog', '/checkpoint/', '/api/v1/training', 'gamma/v1', 'order.evaluation'])
      assert.ok(!text.includes(needle), `${name} names ${needle}`);
  }
  const openai = await readFile(new URL('../contracts/openai-batch.openapi.json', import.meta.url), 'utf8');
  assert.match(openai, /POST \/api\/v1\/batches\/quotes/);
  assert.match(openai, /GET \/api\/v1\/batches\/\{order id\}/);
});

test('batch-generation skills discover models and environments on their own routes', async () => {
  for (const id of ['reliquary-generation-discover', 'reliquary-generation-quote']) {
    const skill = OFFICIAL_SKILLS.find(s => s.id === id);
    const routes = skill.apiRoutes.map(r => `${r.method} ${r.path}`);
    assert.ok(routes.includes('GET /api/v1/models') && routes.includes('GET /api/v1/environments'), id);
    assert.ok(skill.mcpTools.includes('reliquary_models') && skill.mcpTools.includes('reliquary_environments'), id);
  }
  assert.ok(OFFICIAL_SKILLS.find(s => s.id === 'reliquary-batch-files').mcpTools.includes('reliquary_batch_input_files'));
  const text = JSON.stringify(OFFICIAL_SKILLS);
  assert.doesNotMatch(text, /catalog lists no models/);
  assert.doesNotMatch(text, /Resources\/training/);
  const skill = await readFile(new URL('../skills/reliquary-generation-discover/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /GET \/api\/v1\/environments\?task=batch/);
});

test('public model and environment lists page with filters and never send a key', async () => {
  const seen = [];
  const model = {
    object: 'model', id: 'qwen3-8b', label: 'Qwen3 8B', architecture: 'Qwen3ForCausalLM', params_b: { total: 8.2, active: 8.2 },
    bases: [{ repo: 'Qwen/Qwen3-8B', revision: REVISION }], tasks: { batch: 'open', eval: 'open', agentic: 'closed', rl_tinker: 'early_access', rl_full: 'closed' },
    prices: { batch: { input_usd_per_mtok: 0.03, output_usd_per_mtok: 0.12 } },
  };
  const catalogEnv = { object: 'environment', id: 'gsm8k', source: 'catalog', name: 'gsm8k', kind: 'single_turn', uses: ['batch', 'eval'], planned_uses: [], batch: { pinned: null, catalog: [] } };
  const version = { object: 'environment', id: CUSTOMER, source: 'customer', name: 'support-tickets', kind: 'agentic', uses: ['eval', 'rl'], status: 'qualified', prompt_set: null };
  const client = createPublicClient({ fetch: async (url, init) => {
    seen.push(url.href);
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(init.credentials, 'omit');
    if (url.pathname === '/api/v1/models') return Response.json({ object: 'list', data: [model], has_more: true, next_cursor: 'eyJrIjoicXdlbiJ9' });
    return Response.json(page([catalogEnv, version]));
  } });
  const models = await client.models({ limit: 1 });
  assert.equal(models.data[0].tasks.batch, 'open');
  assert.equal(models.next_cursor, 'eyJrIjoicXdlbiJ9');
  await client.models({ cursor: models.next_cursor });
  const envs = await client.environments({ task: 'batch', source: 'catalog', limit: 100 });
  assert.deepEqual(envs.data.map(e => e.id), ['gsm8k', CUSTOMER]);
  assert.deepEqual(envs.data[0].batch, { pinned: null, catalog: [] });
  assert.deepEqual(seen, [
    'https://api.reliqua.ai/api/v1/models?limit=1',
    'https://api.reliqua.ai/api/v1/models?cursor=eyJrIjoicXdlbiJ9',
    'https://api.reliqua.ai/api/v1/environments?source=catalog&task=batch&limit=100',
  ]);
  for (const bad of [{ limit: 0 }, { limit: 101 }, { cursor: 'a b' }, { task: 'train' }, { source: 'mine' }, { other: 1 }])
    await assert.rejects(client.environments(bad));
  await assert.rejects(client.models({ task: 'batch' }));
  assert.equal(seen.length, 3);
  assert.throws(() => parseModelList(page([{ ...model, tasks: { batch: 'maybe' } }])));
  assert.throws(() => parseModelList(page([{ ...model, params_b: 8 }])));
  assert.throws(() => parseModelList(page([{ ...model, params_b: { total: 8 } }])));
  assert.throws(() => parseModelList(page([{ ...model, bases: [{ repo: 'Qwen/Qwen3-8B', revision: '' }] }])));
  // The registry pins any non-empty revision, not only a 40-hex sha.
  assert.equal(parseModelList(page([{ ...model, bases: [{ repo: 'Qwen/Qwen3-8B', revision: 'abc' }] }])).data[0].bases[0].revision, 'abc');
  assert.equal(parseEnvironmentList(page([{ ...version, kind: null }])).data[0].kind, null);
  assert.throws(() => parseEnvironmentList(page([{ ...version, kind: 7 }])));
  assert.throws(() => parseEnvironmentList(page([{ ...version, id: 'customer:bad' }])));
  assert.throws(() => parseEnvironmentList(page([{ ...catalogEnv, source: 'other' }])));
  assert.throws(() => parseEnvironmentList({ object: 'list', data: [], has_more: true, next_cursor: null }));
});

// Pages the platform's own handlers served (modelListApi over scripts/fixtures/models-v1.json, environmentsApi over
// a migrated D1 with a kind-less catalog version), captured from a Miniflare run of the platform worker.
test('real platform model and environment pages parse whole', async () => {
  const models = await json('./fixtures/models-v1-page.json');
  const parsed = parseModelList(models);
  assert.equal(parsed.data.length, models.data.length);
  assert.ok(parsed.data.length > 1);
  assert.deepEqual(parsed.data[0].params_b, { total: 9, active: 9 });
  assert.ok(parsed.data.some(m => m.params_b.active < m.params_b.total), 'an MoE family');
  assert.ok(parsed.data.some(m => Object.keys(m.prices).length === 0), 'a family with no price row');
  assert.deepEqual(parsed.data.map(m => m.id), models.data.map(m => m.id));
  // Exactly as modelListApi emits it, through the public client.
  const client = createPublicClient({ fetch: async url =>
    Response.json(url.pathname === '/api/v1/models' ? models : await json('./fixtures/environments-v1-page.json')) });
  assert.deepEqual((await client.models()).data, parsed.data);
  const envs = await client.environments();
  const sent = await json('./fixtures/environments-v1-page.json');
  assert.equal(envs.data.length, sent.data.length);
  const kindless = envs.data.filter(e => e.kind === null);
  assert.equal(kindless.length, 1);
  assert.ok(isCustomerEnvId(kindless[0].id));
  assert.equal(kindless[0].source, 'catalog');
  assert.ok(envs.data.some(e => e.source === 'customer' && e.kind === 'agentic'));
  assert.ok(envs.data.some(e => e.source === 'catalog' && !e.id.startsWith('customer:')));
  assert.deepEqual(envs.data, sent.data);
});

test('the batch file list pages with limit and cursor', async () => {
  const requests = batchFileRequests();
  assert.equal(requests.list().path, '/api/v1/files?purpose=batch');
  assert.equal(requests.list('batch').path, '/api/v1/files?purpose=batch');
  assert.equal(requests.list({ limit: 50, cursor: 'eyJhdCI6MX0' }).path, '/api/v1/files?purpose=batch&limit=50&cursor=eyJhdCI6MX0');
  for (const bad of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { cursor: '' }, { cursor: 'a/b' }, { purpose: 'fine-tune' }])
    assert.throws(() => requests.list(bad));
  const file = example('generation', 'batchFileProcessed');
  const first = parseBatchFileList({ object: 'list', data: [file], has_more: true, next_cursor: 'eyJhdCI6MX0' });
  assert.deepEqual([first.has_more, first.next_cursor], [true, 'eyJhdCI6MX0']);
  valid('generation', 'BatchFileList', first);
  assert.deepEqual([parseBatchFileList({ data: [file] }).has_more, parseBatchFileList({ data: [file] }).next_cursor], [false, null]);
  assert.throws(() => parseBatchFileList({ object: 'list', data: [], has_more: true, next_cursor: null }));
  assert.throws(() => parseBatchFileList({ object: 'list', data: [], has_more: false, next_cursor: 'x' }));

  const paths = [];
  const transport = createGenerationTransport({ apiKey: 'key-1', fetch: async url => {
    paths.push(url.pathname + url.search);
    return Response.json(url.search.includes('cursor') ? page([]) : { object: 'list', data: [file], has_more: true, next_cursor: 'eyJhdCI6MX0' });
  } });
  const files = createBatchFileClient(transport);
  const one = await files.list({ limit: 1 });
  const two = await files.list({ limit: 1, cursor: one.next_cursor });
  assert.equal(two.has_more, false);
  assert.deepEqual(paths, ['/api/v1/files?purpose=batch&limit=1', '/api/v1/files?purpose=batch&limit=1&cursor=eyJhdCI6MX0']);
  for (const path of ['/api/v1/files?purpose=other', '/api/v1/files?purpose=batch&limit=0', '/api/v1/files?purpose=batch&order=asc', '/api/v1/files?purpose=batch&limit=1&limit=2'])
    await assert.rejects(transport.request(path), error => error.code === 'invalid_route', path);
});

// As worker/dataset-any.ts anyOrderPayload writes an order on a customer environment's rows.
const customerOrder = (extra = {}) => ({
  object: 'batch', id: 'order-cust', status: 'running', model: 'Qwen/Qwen3-8B', revision: REVISION, env: CUSTOMER,
  output_format: 'parquet', verification: 'draw', seed: 3, gpu_count: 1, prompt_count: 40, samples_per_prompt: 2,
  max_new_tokens: 2048, thinking: true, sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, max_tokens: 2048, seed: 3, n: 2 },
  price_usd: 1.5, cancel_requested: false, status_reason: null, needs_attention: false, progress: null,
  created_at: '2026-12-14T10:00:00.000Z', updated_at: '2026-12-14T10:01:00.000Z', finished_at: null, ...extra,
});

test('an order on a customer environment parses in order pages instead of failing the page', () => {
  const catalogOrder = {
    object: 'batch', id: 'order-cat', status: 'delivered', model: 'qwen3-8b', source: 'gsm8k', prompt_count: 10, samples_per_prompt: 1,
    max_new_tokens: 512, thinking: false, price_usd: 0.5, cancel_requested: false, status_reason: null, needs_attention: false,
    progress: null, created_at: '2026-12-13T10:00:00.000Z', updated_at: '2026-12-13T11:00:00.000Z', finished_at: '2026-12-13T11:00:00.000Z',
  };
  const orders = parseGenerationOrders(page([customerOrder(), catalogOrder]));
  assert.equal(orders.data[0].env, CUSTOMER);
  assert.equal(orders.data[0].sampling.n, 2);
  assert.ok(!('input_file_id' in orders.data[0]));
  valid('generation', 'KeyOrder', customerOrder());

  const summary = example('generation', 'keyFileEvaluationOrder').evaluation.summary;
  const metrics = Object.values(summary.envs)[0];
  const evaluation = { grader: CUSTOMER, status: 'graded', complete: true, summary: { ...summary, envs: { [CUSTOMER]: metrics } } };
  const graded = customerOrder({ status: 'delivered', purpose: 'eval', evaluation, refunded_usd: 0, deliveries: [] });
  const parsed = parseGenerationOrderResponse(graded);
  assert.equal(parsed.evaluation.grader, CUSTOMER);
  assert.ok(parsed.evaluation.summary.envs[CUSTOMER]);
  valid('generation', 'KeyOrderDetail', graded);

  const billing = { status: 'held', reserved_micro_usd: 1_500_000, held_micro_usd: 1_500_000, released_micro_usd: 0, charged_micro_usd: null };
  assert.equal(parseBatchOrders(page([customerOrder({ billing })])).data[0].env, CUSTOMER);

  for (const broken of [
    customerOrder({ env: 'customer:acct/name@abc' }),
    customerOrder({ input_file_id: 'file-abc' }),
    customerOrder({ purpose: 'eval', evaluation: { ...evaluation, grader: 'boxed_math_v1' } }),
    customerOrder({ sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, other: 1 } }),
  ]) assert.throws(() => parseGenerationOrders(page([broken])));
  assert.ok(isCustomerEnvId(CUSTOMER) && !isCustomerEnvId('gsm8k'));
});

test('an evaluation on a customer environment version parses in evaluation pages', () => {
  const order = example('evaluations', 'order');
  const metrics = order.summary.envs.test;
  order.envs = [{ env: CUSTOMER, set_id: 'cust-0123abcd', problems: 40, samples: 2 }];
  order.summary.envs = { [CUSTOMER]: metrics };
  const parsed = parseEvaluationOrder(order);
  assert.equal(parsed.envs[0].env, CUSTOMER);
  assert.ok(parsed.summary.envs[CUSTOMER]);
  assert.equal(parseEvaluationOrders(page([order])).data.length, 1);
  valid('evaluations', 'SetSelection', order.envs[0]);
  for (const env of ['customer:acct/name', `customer:acct/Name@${'a'.repeat(64)}`, 'x'.repeat(65)])
    assert.throws(() => parseEvaluationOrder({ ...order, envs: [{ ...order.envs[0], env }] }), env);
});
