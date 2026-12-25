import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  DEVELOPER_PREVIEW, FILE_GRADERS, GenerationApiError, OFFICIAL_SKILLS, assertGenerationQuoteMatches, createGenerationClient,
  createGenerationTransport, isCatalogVersionId, isCustomerEnvId, isCustomerEnvQuote, isFileQuote, parseBatchQuote,
  parseCustomerEnvQuoteInput, parseGenerationQuoteInput,
} from '../dist/index.js';
import { createValidator } from './schema-validator.mjs';

const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const pkg = await json('../package.json');
const contract = await json('../contracts/generation.openapi.json');
const reference = await json('./fixtures/platform-v1.openapi.json');
const validators = { contract: createValidator(contract), reference: createValidator(reference) };
const errors = (name, schema, value) => validators[name].errors(schema, value);
const valid = (name, schema, value) => assert.deepEqual(errors(name, schema, value), [], `${name} ${schema}`);
const invalid = (name, schema, value) => assert.notDeepEqual(errors(name, schema, value), [], `${name} ${schema} should refuse`);
const example = name => structuredClone(contract.components.examples[name].value);
const without = (value, ...keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

const ENV = `customer:acct-1/support-tickets@${'a'.repeat(64)}`;
const OTHER_ENV = `customer:acct-1/support-tickets@${'b'.repeat(64)}`;
const PUBLIC_ENV = `customer:reliquary-catalog/arc-tasks@${'c'.repeat(64)}`;
const OWN = `customer:reliquary/reliquary-dapo-math-v1@${'d'.repeat(64)}`;
const ADAPTER = 'adp-00000000-0000-4000-8000-000000000001';
const KEY = 'original-request-key-0001';
const CHANGED = /quoted configuration changed/;

test('a quote on a customer environment needs a model, its revision and the version, nothing else', () => {
  const minimal = without(example('environmentEvaluationQuoteInput'), 'grader', 'max_new_tokens');
  assert.deepEqual(Object.keys(minimal), ['model', 'revision', 'env']);
  const full = { ...example('environmentQuoteInput'), adapter: ADAPTER, grader: ENV };
  for (const input of [
    minimal, full, example('environmentQuoteInput'), example('environmentEvaluationQuoteInput'), { ...minimal, env: PUBLIC_ENV },
    { ...minimal, prompt_start: 0, sampling: {} }, { ...minimal, sampling: { min_p: 0, top_k: 1000, top_p: 0.01, temperature: 2 }, seed: 0 },
  ]) {
    assert.deepEqual(parseCustomerEnvQuoteInput(input), input);
    assert.deepEqual(parseGenerationQuoteInput(input), input);
    for (const name of ['contract', 'reference']) { valid(name, 'CustomerEnvQuoteInput', input); valid(name, 'QuoteInput', input); }
  }

  // What the API answers invalid_quote to, refused before the request leaves.
  for (const change of [
    { model: 'gpt2' }, { model: 'a..b/c' }, { revision: 'main' }, { prompt_start: -1 }, { prompt_start: 1.5 }, { prompt_count: 0 },
    { samples_per_prompt: 65 }, { max_new_tokens: 15 }, { max_new_tokens: 131_073 }, { seed: -1 }, { seed: 2 ** 31 }, { output_format: 'csv' },
    { sampling: { temperature: 0 } }, { sampling: { top_p: 0 } }, { sampling: { top_k: 0 } }, { sampling: { min_p: 1 } }, { sampling: { n: 2 } },
    { sampling: null }, { thinking: false }, { source: 'example' }, { adapter: 'adp-1' }, { adapter: null },
  ]) {
    const input = { ...full, ...change };
    assert.throws(() => parseGenerationQuoteInput(input), /^Error: Invalid/, JSON.stringify(change));
    if (!String(change.model).includes('..')) invalid('contract', 'CustomerEnvQuoteInput', input);
  }
  for (const key of ['model', 'revision']) assert.throws(() => parseGenerationQuoteInput(without(minimal, key)));
  // An order names a file or an environment, never both.
  assert.throws(() => parseGenerationQuoteInput({ ...minimal, input_file_id: 'file-a' }));
  // Not a version id: no other form of quote takes it.
  for (const env of ['customer:nope', `customer:acct/Name@${'a'.repeat(64)}`, `customer:acct/name@${'A'.repeat(64)}`, `${ENV}x`, ` ${ENV}`])
    assert.throws(() => parseGenerationQuoteInput({ ...minimal, env }), String(env));
  // The version grades its own rows; a file grader or another version is refused with the reason.
  for (const grader of [...FILE_GRADERS, OTHER_ENV, null])
    assert.throws(() => parseGenerationQuoteInput({ ...minimal, grader }), /set grader to the same id as env/, String(grader));
});

test('the quote on a customer environment is read and compared with what was asked', async () => {
  for (const [asked, answered] of [['environmentQuoteInput', 'environmentQuote'], ['environmentEvaluationQuoteInput', 'environmentEvaluationQuote']]) {
    const quote = example(answered);
    valid('contract', 'CustomerEnvQuote', quote);
    valid('contract', 'GenerationQuote', quote);
    const parsed = parseBatchQuote(quote);
    assert.deepEqual(parsed, quote);
    assert.ok(isCustomerEnvQuote(parsed) && !isFileQuote(parsed));
    assertGenerationQuoteMatches(parsed, example(asked));
  }
  const input = { ...example('environmentQuoteInput'), adapter: ADAPTER };
  const quote = { ...example('environmentQuote'), adapter: ADAPTER };
  const read = answer => createGenerationClient(async () => answer).quote(input);
  assert.equal((await read(quote)).prompt_count, 2);
  // The service writes a top_k without limit as 0 or -1.
  await read({ ...quote, sampling: { ...quote.sampling, top_k: -1 } });
  for (const change of [
    { env: OTHER_ENV }, { model: 'example/other' }, { revision: 'f'.repeat(40) }, { prompt_count: 3 }, { samples_per_prompt: 2 }, { max_new_tokens: 128 },
    { seed: 8 }, { output_format: 'parquet' }, { adapter: null }, { adapter: ADAPTER.replace(/1$/, '2') },
    { sampling: { ...quote.sampling, temperature: 0.6 } }, { sampling: { ...quote.sampling, top_k: 20 } }, { sampling: without(quote.sampling, 'min_p') },
    { purpose: 'eval', grader: ENV, pricing: { ...quote.pricing, grading_fee_usd: 1 } },
  ]) await assert.rejects(read({ ...quote, ...change }), CHANGED, JSON.stringify(change));
  await assert.rejects(read(without(quote, 'seed')), CHANGED);
  // A quote on a file, or on a catalog environment, is not this quote; nor is this one theirs.
  await assert.rejects(read(example('fileAdapterQuote')), CHANGED);
  await assert.rejects(read(example('pinnedQuote')), CHANGED);
  for (const other of ['fileQuoteInput', 'pinnedQuoteInput', 'catalogQuoteInput'])
    await assert.rejects(createGenerationClient(async () => quote).quote(example(other)), CHANGED, other);

  // Fields the request left out are the service's to choose; the quote shows them for review.
  const minimal = without(input, 'prompt_start', 'prompt_count', 'samples_per_prompt', 'max_new_tokens', 'sampling', 'seed', 'output_format');
  const chosen = await createGenerationClient(async () => quote).quote(minimal);
  assert.deepEqual([chosen.prompt_count, chosen.max_new_tokens, chosen.output_format], [2, 64, 'openai_jsonl']);
  // An evaluation nobody asked for, or a batch in place of the evaluation, is refused.
  const evaluation = example('environmentEvaluationQuoteInput');
  await assert.rejects(createGenerationClient(async () => without(example('environmentEvaluationQuote'), 'purpose', 'grader')).quote(evaluation), CHANGED);
  await assert.rejects(createGenerationClient(async () => example('environmentEvaluationQuote')).quote(without(evaluation, 'grader')), CHANGED);
});

test('a malformed quote on a customer environment is refused', () => {
  const batch = example('environmentQuote'), evaluation = example('environmentEvaluationQuote');
  for (const broken of [
    { ...batch, input_file_id: 'file-a' }, { ...batch, source: 'example' }, { ...batch, preview: undefined }, { ...batch, line_errors: -1 },
    { ...batch, prompt_count: 0 }, { ...batch, max_tokens: 1 }, { ...batch, sampling: { ...batch.sampling, other: 1 } }, { ...batch, grader: ENV },
    { ...evaluation, grader: 'numeric_v1' }, { ...evaluation, grader: OTHER_ENV }, { ...evaluation, pricing: {} }, without(evaluation, 'grader'),
  ]) assert.throws(() => parseBatchQuote(broken), /unexpected response/);
});

test("one of Reliquary's own versions is quoted as the catalog environment it stands for", async () => {
  assert.ok(isCustomerEnvId(OWN) && isCatalogVersionId(OWN));
  for (const id of [ENV, PUBLIC_ENV, 'reliquary_dapo_math_v1', 'customer:reliquary/name']) assert.ok(!isCatalogVersionId(id), id);
  const input = { ...example('pinnedQuoteInput'), env: OWN };
  assert.deepEqual(parseGenerationQuoteInput(input), input);
  for (const name of ['contract', 'reference']) { valid(name, 'PinnedQuoteInput', input); valid(name, 'QuoteInput', input); }
  // It keeps the rules of a catalog environment: its own fields, all of them named, and no grader.
  assert.throws(() => parseGenerationQuoteInput(without(input, 'thinking')));
  assert.throws(() => parseGenerationQuoteInput({ ...input, grader: OWN }));
  assert.throws(() => parseCustomerEnvQuoteInput(without({ ...input }, 'thinking')));
  invalid('contract', 'CustomerEnvQuoteInput', { model: input.model, revision: input.revision, env: OWN });

  const quote = { ...example('pinnedQuote'), env: 'reliquary_dapo_math_v1' };
  const answer = value => createGenerationClient(async () => value).quote(input);
  assert.equal((await answer(quote)).env, 'reliquary_dapo_math_v1');
  for (const changed of [{ ...quote, prompt_count: quote.prompt_count + 1 }, { ...quote, revision: 'f'.repeat(40) }, example('environmentQuote'), example('fileQuote'), example('catalogQuote')])
    await assert.rejects(answer(changed), CHANGED);
  // By its name, the environment must come back as asked.
  await assert.rejects(createGenerationClient(async () => quote).quote({ ...input, env: 'reliquary_code_v1' }), CHANGED);
});

test('quote, order and result of an evaluation on a customer environment through the key transport', async () => {
  const input = example('environmentEvaluationQuoteInput'), quote = example('environmentEvaluationQuote');
  const graded = example('keyFileEvaluationOrder');
  const metrics = Object.values(graded.evaluation.summary.envs)[0];
  const order = {
    ...without(graded, 'input_file_id'), env: ENV,
    evaluation: { ...graded.evaluation, grader: ENV, summary: { ...graded.evaluation.summary, envs: { [ENV]: metrics } } },
  };
  valid('contract', 'KeyOrderDetail', order);
  const seen = [];
  const transport = createGenerationTransport({ apiKey: 'test-key', fetch: async (url, init) => {
    seen.push([init.method ?? 'GET', new URL(url).pathname, init.body ? JSON.parse(init.body) : null]);
    return Response.json(String(url).endsWith('/quotes') ? quote : order, { status: init.method === 'POST' ? 201 : 200 });
  } });
  const client = createGenerationClient(transport.request);
  const quoted = await client.quote(input);
  assert.deepEqual([quoted.env, quoted.purpose, quoted.grader], [ENV, 'eval', ENV]);
  await client.create(quoted.id, KEY);
  const done = await client.detail(order.id);
  assert.deepEqual([done.env, done.evaluation.grader, done.evaluation.status], [ENV, ENV, 'graded']);
  assert.deepEqual(seen, [
    ['POST', '/api/v1/batches/quotes', input], ['POST', '/api/v1/batches', { quote_id: quote.id }], ['GET', `/api/v1/batches/${order.id}`, null]]);
});

// The refusals the reference documents for an environment, by status: a code it gains fails here until documented.
const REFUSALS = {
  400: ['invalid_environment'], 404: ['environment_not_found'],
  409: ['environment_not_qualified', 'environment_solver_unverified', 'environment_use_not_available', 'environment_use_not_qualified'],
  422: ['invalid_environment_order'],
};
test('the contract names each environment refusal, and each reaches the caller with its code', async () => {
  const documented = reference.paths['/api/v1/batches/quotes'].post.responses, shipped = contract.paths['/api/v1/batches/quotes'].post.responses;
  const found = {};
  for (const [status, response] of Object.entries(documented)) {
    const codes = (response['x-error-codes'] ?? []).filter(code => /environment/.test(code)).sort();
    if (codes.length) found[status] = codes;
  }
  assert.deepEqual(found, REFUSALS);
  assert.match(contract.paths['/api/v1/batches'].post.responses[409].description, /\benvironment_not_qualified\b/);
  for (const [status, codes] of Object.entries(REFUSALS)) for (const code of codes) {
    assert.match(shipped[status].description, new RegExp(`\\b${code}\\b`));
    const refuse = async () => Response.json({ error: { code, message: 'The reason.' } }, { status: Number(status) });
    const client = createGenerationClient(createGenerationTransport({ apiKey: 'test-key', fetch: refuse }).request);
    await assert.rejects(client.quote(example('environmentQuoteInput')), error => error instanceof GenerationApiError && error.code === code && error.status === Number(status), code);
  }
});

test('release 0.17.0 ships its contract version and guides an agent to the quote', () => {
  assert.deepEqual([pkg.version, DEVELOPER_PREVIEW.version, DEVELOPER_PREVIEW.releaseManifest], ['0.17.0', '0.17.0', '/releases/0.17.0.json']);
  assert.equal(contract.info.version, '0.6.0');
  const skill = id => OFFICIAL_SKILLS.find(s => s.id === id);
  for (const id of ['reliquary-batch', 'reliquary-evaluations', 'reliquary-environments']) assert.ok(skill(id).mcpTools.includes('reliquary_environment_quote'), id);
  assert.match(skill('reliquary-evaluations').guidance.join('\n'), /`env` and `grader`/);
});
