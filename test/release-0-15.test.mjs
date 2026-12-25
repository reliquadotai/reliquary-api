import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { DEVELOPER_PREVIEW, OFFICIAL_SKILLS } from '../dist/index.js';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const spec = JSON.parse(await read('./fixtures/platform-v1.openapi.json'));

const SKILLS = {
  'reliquary-start': ['getting-started', '/docs/start/quickstart'],
  'reliquary-batch': ['generation', '/docs/guides/batch'],
  'reliquary-evaluations': ['evaluation', '/docs/guides/evaluations'],
  'reliquary-environments': ['environments', '/docs/guides/environments'],
  'reliquary-rl': ['rl', '/docs/guides/rl-training'],
  'reliquary-track-and-pay': ['account', '/docs/guides/track-orders'],
};

// The tools the MCP server registers (reliquary-mcp-v1 src/tools.ts and src/batch.ts).
const MCP_TOOLS = new Set([
  'reliquary_models', 'reliquary_environments', 'reliquary_generation_catalog', 'reliquary_generation_quote',
  'reliquary_generation_pinned_quote', 'reliquary_generation_order', 'reliquary_generation_orders',
  'reliquary_generation_order_get', 'reliquary_generation_download', 'reliquary_generation_cancel',
  'reliquary_generation_balance', 'reliquary_batch_upload', 'reliquary_batch_quote', 'reliquary_batch_order',
  'reliquary_batch_files', 'reliquary_batch_download', 'reliquary_batch_input_files', 'reliquary_batch_file_get',
  'reliquary_evaluation_catalog', 'reliquary_evaluation_quote', 'reliquary_evaluation_order',
  'reliquary_evaluations', 'reliquary_evaluation_get', 'reliquary_evaluation_download',
  'reliquary_evaluation_cancel', 'reliquary_evaluation_balance', 'reliquary_adapters', 'reliquary_adapter_get',
  'reliquary_adapter_delete', 'reliquary_environment_quote',
]);

// Routes a customer skill may not name.
const FORBIDDEN = [
  /(?<!reference)\/api\/v1\/training/, /(?<!reference)\/api\/v1\/jobs/, /(?<!reference)\/api\/batch(?:\/|\b)/,
  /(?<!reference)\/api\/evaluations/, /(?<!reference)\/api\/rl-orders/, /(?<!reference)\/api\/tasks/,
  /(?<!reference)\/api\/datasets/, /(?<!reference)\/api\/custody/, /(?<!reference)\/api\/payments/,
  /(?<!reference)\/api\/alpha-funding/, /(?<!reference)\/api\/balance/, /(?<!reference)\/api\/v1\/dataset-orders/,
  /(?<!reference)\/api\/v1\/rl-orders\/[^\s/]+\/checkpoint(?![\w-])/, /\/admin(?:\/|\b)/,
  /(?<!reference)\/api\/admin/, /(?<!reference)\/api\/internal/, /(?<!reference)\/api\/api-keys/,
  /\/api\/gamma-links/, /\btinker\b|tml-|TINKER_API_KEY/i,
];

test('release 0.17.0 ships six task skills', () => {
  assert.equal(DEVELOPER_PREVIEW.version, '0.17.0');
  assert.equal(DEVELOPER_PREVIEW.releaseManifest, '/releases/0.17.0.json');
  assert.deepEqual(OFFICIAL_SKILLS.map(skill => skill.id).sort(), Object.keys(SKILLS).sort());
  for (const skill of OFFICIAL_SKILLS) {
    assert.deepEqual([skill.category, skill.docs], SKILLS[skill.id], skill.id);
    assert.equal(skill.version, '0.17.0');
  }
});

test('every skill route is an operation of the platform spec', () => {
  for (const skill of OFFICIAL_SKILLS) {
    assert.ok(skill.apiRoutes.length > 0, skill.id);
    for (const { method, path } of skill.apiRoutes) {
      assert.ok(spec.paths[path]?.[method.toLowerCase()], `${skill.id}: ${method} ${path}`);
      assert.ok(path.startsWith('/api/v1/'), `${skill.id}: ${path}`);
    }
  }
});

test('every skill is available and the evaluations skill covers both paths', () => {
  assert.ok(OFFICIAL_SKILLS.every(skill => skill.state === 'available'));
  const routes = Object.fromEntries(OFFICIAL_SKILLS.map(skill => [skill.id, skill.apiRoutes.map(r => `${r.method} ${r.path}`)]));
  for (const route of ['POST /api/v1/files', 'POST /api/v1/batches/quotes', 'POST /api/v1/batches', 'GET /api/v1/batches/{batch_id}', 'GET /api/v1/batches/{batch_id}/deliveries/{delivery_id}/files/{file_name}'])
    assert.ok(routes['reliquary-evaluations'].includes(route), route);
  assert.match(OFFICIAL_SKILLS.find(skill => skill.id === 'reliquary-evaluations').guidance.join('\n'), /GET \/api\/v1\/batches\/\{batch_id\}.*evaluation\.status/);
  assert.ok(routes['reliquary-track-and-pay'].includes('GET /api/v1/rl-orders/{order_id}/checkpoints/files/{artifact_id}'));
});

test('MCP tools exist, and the environments skill names those that list, quote and order', () => {
  for (const skill of OFFICIAL_SKILLS) for (const tool of skill.mcpTools) assert.ok(MCP_TOOLS.has(tool), `${skill.id}: ${tool}`);
  const byId = Object.fromEntries(OFFICIAL_SKILLS.map(skill => [skill.id, skill]));
  assert.deepEqual(byId['reliquary-rl'].mcpTools, []);
  assert.deepEqual(byId['reliquary-environments'].mcpTools, ['reliquary_environments', 'reliquary_environment_quote', 'reliquary_batch_order', 'reliquary_generation_order_get']);
});

test('guidance is short, says it works over HTTP and stops for the human', () => {
  for (const skill of OFFICIAL_SKILLS) {
    const text = skill.guidance.join('\n');
    const stops = skill.guidance.filter(step => /^Ask your human first:/.test(step));
    assert.ok(stops.length > 0, skill.id);
    assert.ok(skill.guidance.every(step => !/.Ask your human first/.test(step)), `${skill.id}: a stop point is its own entry`);
    assert.ok(skill.guidance.length - stops.length <= 8, skill.id);
    assert.match(text, /plain HTTP/, skill.id);
    assert.ok(!/\bguess/i.test(text.replace(/never (?:guess|build)[^.]*/gi, '')), skill.id);
  }
});

test('no skill text names a forbidden route, a vendor or a price rationale', async () => {
  for (const skill of OFFICIAL_SKILLS) {
    const content = await read(`../skills/${skill.id}/SKILL.md`);
    for (const text of [JSON.stringify(skill), content])
      for (const pattern of FORBIDDEN) assert.doesNotMatch(text, pattern, `${skill.id}: ${pattern}`);
  }
});

test('built SKILL.md files follow the layout and stay under 4 KiB', async () => {
  for (const skill of OFFICIAL_SKILLS) {
    const content = await read(`../skills/${skill.id}/SKILL.md`);
    assert.ok(Buffer.byteLength(content) < 4096, `${skill.id}: ${Buffer.byteLength(content)} bytes`);
    assert.ok(content.startsWith(`---\nname: ${skill.id}\n`), skill.id);
    assert.match(content, /\nHTTP: https:\/\/api\.reliqua\.ai\n/);
    for (const { method, path } of skill.apiRoutes) assert.ok(content.includes(`- \`${method} ${path}\``), `${skill.id}: ${path}`);
    assert.match(content, skill.mcpTools.length ? /\nMCP shortcuts: `reliquary_/ : /\nMCP shortcuts: none yet\n/);
    assert.ok(content.includes(`\nGuide: https://app.reliqua.ai${skill.docs}\n`), skill.id);
    assert.ok(content.endsWith('\nReference: https://api.reliqua.ai/api/v1/openapi.json\n'), skill.id);
    assert.match(content, /\n## Ask your human first\n/, skill.id);
    assert.ok(Buffer.byteLength(content) < 4096);
  }
});

test('built SKILL.md stop points start a sentence', async () => {
  for (const skill of OFFICIAL_SKILLS) {
    const content = await read(`../skills/${skill.id}/SKILL.md`);
    assert.doesNotMatch(content, /\*\*Ask your human first\.\*\* [a-z]/, skill.id);
  }
});

test('the generation contract has no session batch path', async () => {
  const contract = JSON.parse(await read('../contracts/generation.openapi.json'));
  assert.deepEqual(Object.keys(contract.paths).filter(path => path.startsWith('/api/batch')), []);
});
