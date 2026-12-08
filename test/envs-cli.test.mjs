import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envsCommand, MAX_ENV_ARCHIVE_BYTES } from '../bin/envs-cli.mjs';

const sha = c => c.repeat(64);
const MINE = `customer:acct-1/my-env@${sha('a')}`;
const THEIRS = `customer:acct-2/shared-env@${sha('b')}`;
const version = (id, extra = {}) => ({ id, object: 'environment', name: id.split('/')[1].split('@')[0], kind: 'single_turn',
  status: 'qualified', reason: null, detail: null, uses: ['batch', 'eval'], examples: [], public: false, listed: false, license: 'MIT', source: null, ...extra });
const NATIVE = { schema: 'reliquary/env-catalog/v1', environments: [
  { name: 'reliquary_code_v1', kind: 'single_turn', description: 'Code', uses: ['batch', 'eval', 'rl'], ranges: [{ use: 'rl', split: 'train', start: 0, end: 10 }] },
  { name: 'reliquary-swe', kind: 'episode', description: 'SWE', uses: ['rl'], ranges: [] },
] };

const resolvePath = path => resolve(import.meta.dirname, '..', path);
const run = (args, env = {}) => new Promise((done, reject) => {
  const child = spawn(process.execPath, [resolvePath('bin/reliqua.mjs'), ...args], { timeout: 15000,
    env: { ...process.env, RELIQUARY_ORDERS_KEY: '', GENERATION_API_KEY: '', ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', b => { stdout += b; });
  child.stderr.on('data', b => { stderr += b; });
  child.on('error', reject);
  child.on('close', code => done({ code, stdout, stderr }));
});

async function fixture(t) {
  const state = { requests: [], mine: [version(MINE, { status: 'qualifying' })], polls: 0 };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    state.requests.push({ method: req.method, path: req.url, auth: req.headers.authorization ?? null, type: req.headers['content-type'] ?? null, body });
    res.setHeader('Content-Type', 'application/json');
    const json = (value, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    const authed = req.headers.authorization === 'Bearer orders-key';
    if (req.url === '/api/v1/environments') return req.headers.authorization ? json({ error: { code: 'leak' } }, 500) : json(NATIVE);
    if (!authed) return json({ error: { code: 'authentication_required', message: 'Use a valid workspace API key.' } }, 401);
    if (req.url.startsWith('/api/v1/custom-environments/public')) {
      if (!req.url.includes('cursor=')) return json({ object: 'list', data: [version(THEIRS, { public: true, listed: true })], has_more: true, next_cursor: 'c1' });
      return json({ object: 'list', data: [version(`customer:acct-3/third@${sha('c')}`, { public: true, listed: true, kind: 'agentic', uses: ['rl'] })], has_more: false, next_cursor: null });
    }
    if (req.url === '/api/v1/custom-environments' && req.method === 'GET') return json({ object: 'list', data: state.mine });
    if (req.url === '/api/v1/custom-environments' && req.method === 'POST') {
      if (state.refuse) return json({ error: { code: 'qualification_limit', message: 'At most 3 environment versions qualify at once. Wait for one to finish.' } }, 429);
      return json(version(`customer:acct-1/new-env@${sha('d')}`, { status: 'queued', uses: [] }), 201);
    }
    const id = decodeURIComponent(req.url.slice('/api/v1/custom-environments/'.length));
    if (id === MINE && req.method === 'GET') {
      state.polls++;
      return json(version(MINE, { status: state.polls >= 3 ? 'qualified' : 'qualifying' }));
    }
    if (id === MINE && req.method === 'PATCH') {
      const change = JSON.parse(body);
      if (change.public && state.noLicense) return json({ error: { code: 'environment_license_missing', message: 'A public version names its license.' } }, 409);
      return json(version(MINE, { public: true, listed: change.listed ?? true }));
    }
    json({ error: { code: 'not_found', message: 'Environment not found.' } }, 404);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const cli = (args, key = 'orders-key') => run(['envs', ...args, '--origin', origin], key ? { RELIQUARY_ORDERS_KEY: key } : {});
  return { state, origin, cli };
}

test('envs list merges the subnet catalog, public versions and the caller\'s own, and filters', async t => {
  const { state, cli } = await fixture(t);
  const all = await cli(['list', '--json']);
  assert.equal(all.code, 0, all.stderr);
  const rows = JSON.parse(all.stdout).data;
  assert.deepEqual(rows.map(r => [r.id.split('@')[0], r.owner, r.source]), [
    ['reliquary_code_v1', 'reliquary', 'subnet'], ['reliquary-swe', 'reliquary', 'subnet'],
    ['customer:acct-2/shared-env', 'acct-2', 'public'], ['customer:acct-3/third', 'acct-3', 'public'], ['customer:acct-1/my-env', 'acct-1', 'mine']]);
  assert.ok(state.requests.filter(r => r.path === '/api/v1/environments').every(r => r.auth === null), 'the public catalog read sends no key');
  const rl = JSON.parse((await cli(['list', '--use', 'rl', '--json'])).stdout).data.map(r => r.id.split('@')[0]);
  assert.deepEqual(rl, ['reliquary_code_v1', 'reliquary-swe', 'customer:acct-3/third']);
  const mine = JSON.parse((await cli(['list', '--mine', '--kind', 'single_turn', '--json'])).stdout).data;
  assert.deepEqual(mine.map(r => r.id), [MINE]);
  const table = await cli(['list']);
  assert.match(table.stdout, /^Environment\tOwner\tKind\tUses\tStatus\tFrom\n/);
  assert.match(table.stdout, /reliquary_code_v1\treliquary\tsingle_turn\tbatch,eval,rl\tserved\tsubnet/);
  const anonymous = await cli(['list', '--json'], null);
  const out = JSON.parse(anonymous.stdout);
  assert.equal(out.data.length, 2);
  assert.match(out.sources.custom, /RELIQUARY_ORDERS_KEY/);
  const bad = await cli(['list', '--use', 'train']);
  assert.equal(bad.code, 2);
});

test('envs show finds a subnet environment by name and a version by id', async t => {
  const { cli } = await fixture(t);
  const native = await cli(['show', '--env', 'reliquary_code_v1']);
  assert.equal(native.code, 0, native.stderr);
  assert.match(native.stdout, /reliquary_code_v1 \(subnet environment, single_turn\)/);
  assert.match(native.stdout, /rl\ttrain\t\[0, 10\)/);
  const byName = JSON.parse((await cli(['show', '--env', 'shared-env', '--json'])).stdout);
  assert.equal(byName.environment.id, THEIRS);
  const missing = await cli(['show', '--env', `customer:acct-9/none@${sha('e')}`]);
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.stderr).error.code, 'not_found');
  assert.equal(JSON.parse(missing.stderr).error.message, 'Environment not found.');
});

test('envs submit packs a directory, uploads multipart and shows the API\'s refusal', async t => {
  const { state, cli } = await fixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'envs-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pkg = join(directory, 'pkg');
  await mkdir(join(pkg, '.git'), { recursive: true });
  await writeFile(join(pkg, 'pyproject.toml'), '[tool.reliquary]\nlicense = "MIT"\n');
  await writeFile(join(pkg, '.git', 'HEAD'), 'ref');
  const done = await cli(['submit', '--file', pkg, '--name', 'new-env', '--json']);
  assert.equal(done.code, 0, done.stderr);
  const answer = JSON.parse(done.stdout);
  assert.equal(answer.environment.status, 'queued');
  assert.equal(answer.packed, true);
  const upload = state.requests.find(r => r.method === 'POST');
  assert.match(upload.type, /^multipart\/form-data; boundary=/);
  assert.equal(upload.auth, 'Bearer orders-key');
  const text = upload.body.toString('latin1');
  assert.match(text, /name="name"\r\n\r\nnew-env/);
  assert.match(text, /filename="new-env.tar.gz"/);

  const notGzip = join(directory, 'plain.tar.gz');
  await writeFile(notGzip, 'not gzip');
  const refused = await cli(['submit', '--file', notGzip, '--name', 'new-env']);
  assert.equal(refused.code, 2);
  assert.match(JSON.parse(refused.stderr).error.message, /not a gzip archive/);
  const badName = await cli(['submit', '--file', notGzip, '--name', 'Bad_Name']);
  assert.equal(badName.code, 2);

  state.refuse = true;
  const archive = join(directory, 'env.tar.gz');
  await writeFile(archive, gzipSync(Buffer.from('tar bytes')));
  const limited = await cli(['submit', '--file', archive, '--name', 'new-env']);
  assert.equal(limited.code, 1);
  const error = JSON.parse(limited.stderr).error;
  assert.deepEqual([error.code, error.status], ['qualification_limit', 429]);
  assert.match(error.message, /At most 3 environment versions/);
  assert.equal(state.requests.filter(r => r.method === 'POST').length, 2, 'refused locally before any upload');
  const noKey = await cli(['submit', '--file', archive, '--name', 'new-env'], null);
  assert.equal(noKey.code, 2);
});

test('envs submit refuses an archive over 50 MiB before uploading', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'envs-cli-big-'));
  try {
    const big = join(directory, 'big.tar.gz');
    await writeFile(big, Buffer.alloc(MAX_ENV_ARCHIVE_BYTES + 1, 0x1f));
    let calls = 0;
    await assert.rejects(envsCommand('submit', { file: big, name: 'big' }, { apiKey: 'k', timeoutMs: 1000, fetch: async () => { calls++; } }),
      /at most|holds 1\.\./);
    assert.equal(calls, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('envs status waits for qualification to settle, bounded by --max-wait', async t => {
  const { state, origin } = await fixture(t);
  const slept = [];
  let now = 0;
  const context = { origin, timeoutMs: 5000, apiKey: 'orders-key', sleep: async ms => { slept.push(ms); now += ms; }, now: () => now };
  const once = await envsCommand('status', { env: MINE }, context);
  assert.deepEqual([once.environment.status, once.settled], ['qualifying', false]);
  const waited = await envsCommand('status', { env: MINE, wait: true, interval: '2' }, context);
  assert.deepEqual([waited.environment.status, waited.settled], ['qualified', true]);
  assert.deepEqual(slept, [2000]);
  state.polls = -100;
  const bounded = await envsCommand('status', { env: MINE, wait: true, interval: '5', 'max-wait': '9' }, context);
  assert.equal(bounded.settled, false);
  assert.match(bounded.notice, /max-wait 9/);
  await assert.rejects(envsCommand('status', { env: 'reliquary_code_v1' }, context), /customer:<account>/);
});

test('envs publish needs explicit confirmation and passes the API\'s refusal on', async t => {
  const { state, cli } = await fixture(t);
  const unconfirmed = await cli(['publish', '--env', MINE]);
  assert.equal(unconfirmed.code, 2);
  assert.equal(state.requests.filter(r => r.method === 'PATCH').length, 0);
  const done = await cli(['publish', '--env', MINE, '--confirm-public', '--unlisted', '--json']);
  assert.equal(done.code, 0, done.stderr);
  assert.deepEqual(JSON.parse(state.requests.find(r => r.method === 'PATCH').body), { public: true, listed: false });
  const listed = await cli(['listing', '--env', MINE, '--listed', '--json']);
  assert.equal(JSON.parse(listed.stdout).environment.listed, true);
  assert.deepEqual(JSON.parse(state.requests.filter(r => r.method === 'PATCH')[1].body), { listed: true });
  state.noLicense = true;
  const refused = await cli(['publish', '--env', MINE, '--confirm-public']);
  assert.equal(JSON.parse(refused.stderr).error.code, 'environment_license_missing');
});
