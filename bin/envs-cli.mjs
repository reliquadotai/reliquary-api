import { constants } from 'node:fs';
import { open, mkdtemp, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

// The environment registry: the subnet's own environments (public catalog) and custom environment versions
// (an account's own, and the public ones of every account). See docs/BATCH_API.md, Custom environments.
export const MAX_ENV_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_QUALIFYING = 3;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ENV_ID = /^customer:([A-Za-z0-9-]{1,128})\/([a-z0-9][a-z0-9-]{0,62})@([0-9a-f]{64})$/;
const PENDING = ['queued', 'building', 'qualifying'];
const USES = ['rl', 'batch', 'eval'];
const RESPONSE_LIMIT = 8 * 1024 * 1024;
const PUBLIC_PAGES = 10;

export class UsageError extends Error { code = 'invalid_arguments'; }
const fail = message => { throw new UsageError(message); };
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** A refusal the API explained: its code and message are shown to the caller. */
export class EnvApiError extends Error {
  constructor(code, status, apiMessage, requestId) {
    super(code);
    this.code = code; this.status = status; this.apiMessage = apiMessage; this.requestId = requestId;
  }
}

function checkedOrigin(origin) {
  let url;
  try { url = new URL(origin ?? 'https://api.reliqua.ai'); } catch { fail('Invalid --origin.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) fail('Invalid --origin.');
  return url;
}

export function apiClient({ origin, timeoutMs, apiKey, fetchImpl = fetch,
  keyHint = 'Set RELIQUARY_ORDERS_KEY (a workspace key with orders:write) for custom environments.' }) {
  const base = checkedOrigin(origin);
  const request = async (method, path, { auth = false, body, headers = {} } = {}) => {
    if (auth && !apiKey) fail(keyHint);
    const h = new Headers({ Accept: 'application/json', ...headers });
    if (auth) h.set('Authorization', `Bearer ${apiKey}`);
    let response;
    try {
      response = await fetchImpl(new URL(path, base), { method, headers: h, body, credentials: 'omit', redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs), ...(body && typeof body.pipe === 'function' ? { duplex: 'half' } : {}) });
    } catch { throw new EnvApiError('upstream_unavailable'); }
    const requestId = response.headers.get('x-request-id') ?? undefined;
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new EnvApiError('redirect_refused', response.status); }
    if (Number(response.headers.get('Content-Length')) > RESPONSE_LIMIT) { await response.body?.cancel(); throw new EnvApiError('response_too_large', response.status); }
    const text = await response.text();
    if (text.length > RESPONSE_LIMIT) throw new EnvApiError('response_too_large', response.status);
    let value;
    try { value = JSON.parse(text); } catch { throw new EnvApiError(response.ok ? 'invalid_response' : `http_${response.status}`, response.status, undefined, requestId); }
    if (!response.ok) {
      const error = record(value) && record(value.error) ? value.error : {};
      const code = typeof error.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(error.code) ? error.code : `http_${response.status}`;
      throw new EnvApiError(code, response.status, typeof error.message === 'string' ? error.message : undefined, requestId);
    }
    if (!record(value)) throw new EnvApiError('invalid_response', response.status);
    return value;
  };
  return { request, hasKey: !!apiKey };
}

// One row per environment or version, whatever it comes from.
const nativeRow = e => ({
  id: String(e.id), owner: 'reliquary', source: 'subnet', kind: e.kind ?? null,
  uses: Array.isArray(e.uses) ? e.uses : [], status: Array.isArray(e.uses) && e.uses.length ? 'served' : 'planned',
  description: e.description ?? null,
});
const customerRow = (v, source) => {
  const match = ENV_ID.exec(String(v.id ?? ''));
  return {
    id: String(v.id), owner: match ? match[1] : null, source, kind: v.kind ?? null,
    uses: Array.isArray(v.uses) ? v.uses : [], status: v.status ?? null, name: v.name ?? null,
    public: v.public === true, listed: v.listed === true, license: v.license ?? null,
    upstream: record(v.upstream) ? v.upstream : null,
  };
};

// Reads a v1 list envelope page by page, following next_cursor.
async function pages(api, path, { auth = false, query = {}, max = PUBLIC_PAGES } = {}) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < max; page++) {
    const params = new URLSearchParams({ ...query, limit: '100', ...(cursor ? { cursor } : {}) });
    const answer = await api.request('GET', `${path}?${params}`, { auth });
    if (!Array.isArray(answer.data)) throw new EnvApiError('invalid_response');
    out.push(...answer.data.filter(record));
    if (!answer.has_more || typeof answer.next_cursor !== 'string') return { items: out, complete: true };
    cursor = answer.next_cursor;
  }
  return { items: out, complete: false };
}

const natives = async api => (await pages(api, '/api/v1/environments', { query: { source: 'catalog' } })).items;
const publicVersions = (api, query = {}) => pages(api, '/api/v1/environments', { query: { source: 'customer', ...query } });
const ownVersions = async api => (await pages(api, '/api/v1/custom-environments', { auth: true })).items;

function envId(options) {
  const id = options.env;
  if (typeof id !== 'string' || !ENV_ID.test(id)) fail('--env must be a custom environment id: customer:<account>/<name>@<sha256>.');
  return id;
}

const versionPath = id => `/api/v1/custom-environments/${encodeURIComponent(id)}`;

async function list(api, options) {
  if (options.kind !== undefined && !/^[a-z_]{1,32}$/.test(options.kind)) fail('--kind must be a kind such as single_turn, suite, episode or agentic.');
  if (options.use !== undefined && !USES.includes(options.use)) fail('--use must be rl, batch or eval.');
  if (options.mine && options.public) fail('Choose --mine or --public, not both.');
  const sources = {};
  const rows = [];
  const query = options.use === undefined ? {} : { task: options.use };
  if (!options.mine && !options.public) {
    // One public read: the catalog first, then the public versions; ids tell the two apart.
    const { items, complete } = await pages(api, '/api/v1/environments', { query });
    for (const e of items) rows.push(ENV_ID.test(String(e.id)) ? customerRow(e, 'public') : nativeRow(e));
    sources.subnet = 'read';
    sources.public = complete ? 'read' : `first ${PUBLIC_PAGES} pages`;
  }
  if (options.public) {
    const { items, complete } = await publicVersions(api, query);
    rows.push(...items.map(v => customerRow(v, 'public')));
    sources.public = complete ? 'read' : `first ${PUBLIC_PAGES} pages`;
  }
  if (api.hasKey || options.mine) {
    if (!options.public) {
      const seen = new Set(rows.map(r => r.id));
      for (const v of await ownVersions(api)) {
        if (seen.has(v.id)) rows.find(r => r.id === v.id).source = 'mine';
        else rows.push(customerRow(v, 'mine'));
      }
      sources.mine = 'read';
    }
  } else if (!options.public) sources.custom = 'skipped: set RELIQUARY_ORDERS_KEY to list custom environments';
  const data = rows.filter(r => (options.kind === undefined || r.kind === options.kind) && (options.use === undefined || r.uses.includes(options.use)));
  return { object: 'list', data, sources };
}

async function show(api, options) {
  const wanted = options.env;
  if (typeof wanted !== 'string' || !wanted) fail('--env is required: a subnet environment name or a custom environment id.');
  if (wanted.startsWith('customer:')) return { environment: await api.request('GET', versionPath(envId(options)), { auth: true }), source: 'custom' };
  const native = (await natives(api)).find(e => e.id === wanted);
  if (native) return { environment: native, source: 'subnet' };
  if (!api.hasKey) fail(`No subnet environment named ${wanted}. Run reliqua envs list.`);
  const versions = [...(await ownVersions(api)), ...(await publicVersions(api)).items].filter(v => v.name === wanted);
  if (!versions.length) fail(`No environment named ${wanted}. Run reliqua envs list.`);
  const unique = [...new Map(versions.map(v => [v.id, v])).values()];
  return unique.length === 1 ? { environment: unique[0], source: 'custom' } : { object: 'list', data: unique, notice: 'Several versions share this name; show one with --env <id>.' };
}

async function packDirectory(directory) {
  const scratch = await mkdtemp(join(tmpdir(), 'reliqua-env-'));
  const archive = join(scratch, 'env.tar.gz');
  await new Promise((done, reject) => {
    const tar = spawn('tar', ['--exclude=.git', '--exclude=__pycache__', '--exclude=.venv', '-czf', archive, '-C', directory, '.'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    tar.stderr.on('data', b => { stderr += b; });
    tar.on('error', () => reject(new UsageError('Packing a directory needs tar on PATH; pass a .tar.gz instead.')));
    tar.on('close', code => code === 0 ? done() : reject(new UsageError(`tar could not pack the directory: ${stderr.slice(0, 200)}`)));
  });
  return { archive, cleanup: () => rm(scratch, { recursive: true, force: true }) };
}

async function readArchive(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile()) fail('--file must be a regular .tar.gz file or a directory.');
    if (info.size < 2 || info.size > MAX_ENV_ARCHIVE_BYTES) fail(`An environment archive holds 1..${MAX_ENV_ARCHIVE_BYTES} bytes (50 MiB); this one has ${info.size}.`);
    const bytes = Buffer.alloc(info.size);
    let length = 0;
    while (length < bytes.length) {
      const read = await file.read(bytes, length, bytes.length - length, null);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length !== info.size) fail('The archive changed while reading.');
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) fail('The file is not a gzip archive (.tar.gz).');
    return bytes;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    fail('--file must be a readable .tar.gz file or a directory.');
  } finally { await file?.close(); }
}

async function submit(api, options) {
  const name = options.name;
  if (typeof name !== 'string' || !NAME.test(name)) fail('--name must be a-z, 0-9 and -, up to 63 characters, starting with a letter or digit.');
  if (typeof options.file !== 'string') fail('--file is required: the package directory or its .tar.gz.');
  if (!api.hasKey) fail('Set RELIQUARY_ORDERS_KEY (a workspace key with orders:write) to submit an environment.');
  const path = resolve(options.file);
  let info;
  try { info = await lstat(path); } catch { fail('--file does not exist.'); }
  let packed;
  if (info.isDirectory()) packed = await packDirectory(path);
  try {
    const bytes = await readArchive(packed?.archive ?? path);
    const form = new FormData();
    form.set('name', name);
    form.set('file', new Blob([bytes], { type: 'application/gzip' }), `${name}.tar.gz`);
    // A plain upload: an identical archive answers the existing version, so a retry never duplicates it.
    const version = await api.request('POST', '/api/v1/custom-environments', { auth: true, body: form });
    return { environment: version, packed: !!packed, bytes: bytes.length,
      notice: `Qualification runs on the subnet; follow it with reliqua envs status --env ${version.id} --wait. At most ${MAX_QUALIFYING} versions per account qualify at once.` };
  } finally { await packed?.cleanup(); }
}

async function status(api, options, { sleep, now }) {
  const id = envId(options);
  const interval = options.interval === undefined ? 15 : Number(options.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 600) fail('--interval must be 1..600 seconds.');
  const maxWait = options['max-wait'] === undefined ? 3600 : Number(options['max-wait']);
  if (!Number.isInteger(maxWait) || maxWait < 1 || maxWait > 86400) fail('--max-wait must be 1..86400 seconds.');
  const deadline = now() + maxWait * 1000;
  for (;;) {
    const version = await api.request('GET', versionPath(id), { auth: true });
    const settled = !PENDING.includes(version.status);
    if (settled || !options.wait) return { environment: version, settled };
    if (now() + interval * 1000 > deadline) return { environment: version, settled: false, notice: `Still ${version.status} after --max-wait ${maxWait} s.` };
    await sleep(interval * 1000);
  }
}

async function publish(api, options) {
  const id = envId(options);
  // Public lists the version in the catalog unless --unlisted. The license comes from the package itself.
  const body = options.unlisted ? { public: true, listed: false } : { public: true };
  if (!options['confirm-public']) fail('Making a version public is final: any account may read and order it, for good. Add --confirm-public.');
  const version = await api.request('PATCH', versionPath(id), { auth: true, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { environment: version };
}

async function listing(api, options) {
  const id = envId(options);
  if (!!options.listed === !!options.unlisted) fail('Choose --listed or --unlisted.');
  const version = await api.request('PATCH', versionPath(id), { auth: true, body: JSON.stringify({ listed: !!options.listed }), headers: { 'Content-Type': 'application/json' } });
  return { environment: version };
}

export async function envsCommand(action, options, context) {
  const api = apiClient({ origin: context.origin, timeoutMs: context.timeoutMs, apiKey: context.apiKey, fetchImpl: context.fetch });
  const clock = { sleep: context.sleep ?? (ms => new Promise(r => setTimeout(r, ms))), now: context.now ?? Date.now };
  switch (action) {
    case 'list': return list(api, options);
    case 'show': return show(api, options);
    case 'submit': return submit(api, options);
    case 'status': return status(api, options, clock);
    case 'publish': return publish(api, options);
    case 'listing': return listing(api, options);
    default: fail('Unknown envs command. Run reliqua --help.');
  }
}

const clean = value => String(value ?? '-').replace(/[\x00-\x1f\x7f-\x9f‪-‮⁦-⁩]/g, '').slice(0, 300);

/** The human view of an envs command's output. */
export function renderEnvs(action, output) {
  if (action === 'list') {
    const lines = ['Environment\tOwner\tKind\tUses\tStatus\tFrom'];
    for (const r of output.data) lines.push([r.id, r.owner, r.kind, r.uses.join(',') || '-', r.status, r.source].map(clean).join('\t'));
    lines.push(`${output.data.length} environments. Sources: ${Object.entries(output.sources).map(([k, v]) => `${k} ${v}`).join('; ')}`);
    return lines.join('\n') + '\n';
  }
  const v = output.environment;
  if (!v) return JSON.stringify(output, null, 2) + '\n';
  if (output.source === 'subnet') {
    const lines = [`${clean(v.name)} (subnet environment, ${clean(v.kind)})`, clean(v.description), `Uses: ${clean((v.uses ?? []).join(', ') || 'none yet')}`];
    for (const r of v.ranges ?? []) lines.push(`  ${clean(r.use)}\t${clean(r.split)}\t[${clean(r.start)}, ${r.end === null ? 'end' : clean(r.end)})`);
    return lines.join('\n') + '\n';
  }
  const lines = [`${clean(v.id)}`, `Status: ${clean(v.status)}${v.reason ? ` (${clean(v.reason)})` : ''}`, `Kind: ${clean(v.kind)}  Uses: ${clean((v.uses ?? []).join(', ') || 'none')}`,
    `Public: ${v.public ? 'yes' : 'no'}  Listed: ${v.listed ? 'yes' : 'no'}  License: ${clean(v.license)}`];
  if (v.detail) lines.push(`Detail: ${clean(v.detail)}`);
  if (Array.isArray(v.examples) && v.examples.length) {
    lines.push('Examples (expected / scored):');
    for (const e of v.examples.slice(0, 20)) lines.push(`  ${clean(e.key)}\t${clean(e.expected_score)}\t${clean(e.score)}${e.error ? `\t${clean(e.error)}` : ''}`);
  }
  if (output.notice) lines.push(output.notice);
  return lines.join('\n') + '\n';
}
