# API contracts and clients

Source candidate `@reliquary/api` 0.17.0 contains versioned batch (generation), evaluation and adapter contracts, runtime validators, TypeScript clients and bounded fetch transports. It is for customer integrations and the platform's existing browser transport. It does not provision capacity or enable services.

Use the [public HTTP reference](https://app.reliqua.ai/docs/api-reference/overview) for current platform routes and access requirements. Use the [contract index](contracts/README.md) for this package's exact OpenAPI files, exports and coverage. The source is [MIT licensed](LICENSE). Install a reviewed source build or local tarball; the manifest retains `private: true` to prevent npm registry publication. Security reports use the private channels described in [SECURITY.md](SECURITY.md).

## Start here

| Need | Reference |
| --- | --- |
| Base URL, credentials, installed version and availability | [Connection and version boundaries](#connection-and-version-boundaries) |
| Generate datasets from a catalogue or pinned model | [Generation](#generation) |
| Generate or evaluate on an environment, yours or a public one | [Environment quotes](#environment-quotes) |
| Generate or evaluate with a LoRA adapter of your workspace | [Adapters](#adapters) |
| Inspect environments and submit a custom one | [CLI](#cli) |
| Compare exact model checkpoints on frozen sets | [Pinned checkpoint evaluations](#pinned-checkpoint-evaluations) |
| Export approved, verified benchmark results | [Approved benchmark publication](#approved-benchmark-publication) |
| Request/response schemas and audience-specific paths | [Contract index](contracts/README.md) |

## Customer developer preview

The package also ships the lightweight `reliqua` CLI and six official task skills. Node.js 22 or later is required. From a reviewed source checkout:

```sh
npm ci
npm test
npm pack
```

This produces `reliquary-api-0.17.0.tgz`. Record and verify its checksum when handing off the reviewed artifact. Install that local tarball for the CLI:

```sh
npm install --global ./reliquary-api-0.17.0.tgz
reliqua doctor
reliqua compute list --gpu H200 --limit 20 --json
reliqua inventory --json
reliqua network --json
reliqua generation catalog --json
reliqua evaluations catalog --json
reliqua monitoring health --json
reliqua runs list --json
reliqua runs inspect --json
reliqua capabilities --json
reliqua envs list --json
reliqua skills list --category generation --json
reliqua skills show --skill reliquary-batch
reliqua skills install --skill reliquary-start --directory "$HOME/.agents/skills"
```

Public reads use the existing APIs without sending credentials. `createPublicClient` provides the same fixed public GET routes with bounded responses and deadlines; it never follows redirects or retries. `OFFICIAL_SKILLS` supplies the shared workflow manifest: categories, supported interfaces, access requirements, support states, actual tool sequences, HTTP routes and task guidance. The six skills are `reliquary-start`, `reliquary-batch`, `reliquary-evaluations`, `reliquary-environments`, `reliquary-rl` and `reliquary-track-and-pay`. Each is the matching public guide in short form: the steps, the points where the agent stops and asks its human first, the HTTP routes (the whole path works over plain HTTP), the MCP shortcuts and the link to the guide. Every route is listed in `https://api.reliqua.ai/api/v1/openapi.json`. Installing instructions never enables capabilities or authorizes execution. Each skill's `state` is `available`, `qualified-pilot`, `gated` or `not-yet-available`. Use `skills install --skill ID` to install one workflow, or omit `--skill` for the entire catalog. Public commands remain read-only. `envs submit`, `publish` and `listing` change owned custom environments only with an explicit workspace key and flags, and `adapters delete` abandons an unfinished adapter upload the same way. No command provisions hardware or retries a mutation.

Use `--json` for machine output. Errors are structured JSON on stderr with safe request diagnostics. Exit codes are 0 for a successful read (including empty/unavailable catalogs), 1 for a failed command/request and 2 for invalid arguments. `--origin`/`RELIQUARY_API_URL` support HTTPS origins and loopback HTTP; `--timeout` is a bounded request deadline in milliseconds. Skill installation is repeatable and refuses to overwrite local edits or symlink destinations. Remove the chosen skill folders separately; `npm uninstall --global @reliquary/api` removes the client.

This 0.17.0 source candidate ships matching bundled instructions; repository visibility, hosted release manifests and registry publication remain separate release decisions. Existing 0.7 hosted artifacts remain a separate immutable release. Reconnect a host only when explicitly adopting the reviewed candidate.

## Connection and version boundaries

Customer fetch transports default to `https://api.reliqua.ai`. Pass an origin only, without `/api`, a path, query or fragment. `https://app.reliqua.ai` is the existing application proxy. Other reviewed HTTPS origins and HTTP loopback development origins are accepted. Browser clients inject their existing same-origin session transport instead of a workspace key.

| Audience / surface | Credential | Additional authority and availability |
| --- | --- | --- |
| Generation or evaluation catalogue | None | Discovery does not authorize ordering or establish qualified capacity. |
| Owned generation orders, quotes and files | Bearer workspace key with `orders:write` | Account approval, source/model support, credit and dispatch gates are checked by the service. |
| Owned evaluations, quotes and files | Bearer workspace key with `evaluations:write` | Evaluation approval, frozen-set/harness support, credit and execution gates remain server checks. |
| The workspace's LoRA adapters | Bearer workspace key with `orders:write` or `evaluations:write` | Adapters must be open on the service (`adapters_unavailable` otherwise); a quote on one keeps the gates of its own product. |
| Browser generation | Existing session transport | It owns cookies, approved origins and XSRF; native projections additionally require fresh administrator verification. |
| Native subnet operator client | Existing administrator browser transport | Wallet verification and exact-action proofs; customer workspace keys do not authorize these operations. |

Keys stay in a server-side environment or secret store. The bundled key transports omit browser cookies, refuse redirects, restrict requests to their own route allowlists and never retry mutations automatically. `timeoutMs` defaults to 60,000 and accepts 1–120,000 milliseconds; `fetch` can be injected for a reviewed transport or local tests.

The package version, each wire protocol and the artifact installed by a consumer are independent:

| Package / consumer | Covered contract artifacts | Meaning |
| --- | --- | --- |
| This source package, `0.17.0` | Generation `0.6.0`, evaluations `0.4.0`, adapters `0.1.0`, jobs `0.2.0` (internal subpath), OpenAI-compatible Batch `0.2.0` | Defines the exports and helpers described here; it is not evidence of a deployed service or consumer upgrade. |
| Older platform pin `vendor/api-client-0.2.2.tgz` | Generation and jobs exports | A consumer retaining this pin does not acquire the newer evaluation exports by reading this README. |
| A reviewed consumer artifact | Inspect its manifest, lockfile, version and integrity | Upgrade explicitly; never replace a tarball under an unchanged version or assume source `main` is installed. |

For SDK use, copy the reviewed `reliquary-api-0.17.0.tgz` into the consuming project as `vendor/api-client-0.17.0.tgz`, then run `npm install --save-exact ./vendor/api-client-0.17.0.tgz` there. Keep its manifest and lockfile together so the version and integrity pin agree. No public registry is required. The clients, CLI and examples require Node.js 22 or later. The checkpoint helper retains up to 24 fixed-set requests under one aggregate approval and polls pending orders every 30 seconds; verified reports use digest-pinned sidecars.

Release 0.17.0 quotes a batch on a customer environment version, and an evaluation graded by that version (generation contract 0.6.0, see [Environment quotes](#environment-quotes)). A quote then takes a third form: it names `env` and no `input_file_id`, and `isCustomerEnvQuote` tells it from the others. A pinned quote also accepts the ids under which the environment list gives Reliquary's own environments, `customer:reliquary/<name>@<sha256>`.

Release 0.16.0 reads an order whatever its grader: a quote asks for one of the five graders of `FILE_GRADERS`, and a grader the service adds later is shown under its own name instead of failing the whole list of orders. It adds the workspace's LoRA adapters (`createAdapterClient`, `reliqua adapters`, [adapters contract 0.1.0](contracts/adapters.openapi.json)) and `adapter` on batch and evaluation quotes and orders (generation contract 0.5.0, evaluations contract 0.4.0). In TypeScript, `grader` on a quote or an order is now `GraderName`, any text, and no longer the closed list `FileGrader`.

Generation contract 0.4.0 moves batches to `/api/v1/batches` and reads the v1 list, object and catalogue shapes. Release 0.14.0 drops the retired helpers from the package root and the CLI; `@reliquary/api/jobs` stays as a subpath for the platform's own job fleet. `createPublicClient().models()` and `.environments({ source, task })` read the paged public lists `GET /api/v1/models` and `GET /api/v1/environments`, which name the models and the sources or environments a quote accepts (the batch catalogue keeps only ordering state and limits). `createBatchFileClient(transport).list({ limit, cursor })` pages the file list. Batch and evaluation order lists accept orders on customer environment versions (`customer:<account>/<name>@<sha256>`). Evaluations contract 0.3.0 names the `object` field of the catalogue and the webhook-secret answer and documents the optional `Idempotency-Key` on quotes and webhook-secret. Environment objects name their provenance `upstream` (it was `source`; `source` is now `catalog` or `customer`). Generation contract 0.4.0 also pages `GET /api/v1/files` (`limit`, `cursor`, `has_more`, `next_cursor`). Evaluations on a customer's file carry `purpose` and `grader` on the quote and `purpose` and `evaluation` on the order. Evaluations contract 0.2.0 adds `verification` to forced-draw quotes and orders. The new OpenAI-compatible Batch contract 0.1.0 (`@reliquary/api/openai-batch/openapi`) describes `/api/openai/v1/files` and `/api/openai/v1/batches` for the official OpenAI SDKs; this package has no client for it. Jobs retains the wire version listed above. The bounded evaluation transport now rejects the HTTP-only webhook-secret rotation path. Direct generation/evaluation transport mutations classify HTTP 408 as `outcome_unknown`, preserving the original key and response diagnostics without retrying.

Public run monitoring is available through `createPublicClient().read("runs")` and `.run(publishedId?)`; results retain the upstream envelope, source clocks, unavailable states, nulls and metric meanings. The CLI supports the same stored telemetry reads without credentials. This is a bounded public-read helper, not a generated monitoring OpenAPI. Account/key management and worker protocols keep their separately scoped HTTP contracts and native operator boundaries.

## Generation

Start with a public discovery request; it creates no order and needs no credential:

```sh
curl --fail-with-body --silent --show-error https://api.reliqua.ai/api/v1/batches/catalog
```

After installing the reviewed package, the equivalent client request is:

```ts
import { createGenerationClient, createGenerationTransport, createPublicClient } from '@reliquary/api';

const transport = createGenerationTransport({
  origin: 'https://api.reliqua.ai',
  apiKey: process.env.GENERATION_API_KEY, // existing orders:write workspace key
});
const generation = createGenerationClient(transport.request);
const catalog = await generation.catalog();
// catalog.architectures: the config.json architectures[0] values pinned-model, Batch and evaluation
// quotes accept (null until the platform has read the list).
const publicReads = createPublicClient();
const models = await publicReads.models({ limit: 100 }); // tasks.batch: open, early_access or closed
const sources = await publicReads.environments({ task: 'batch', limit: 100 }); // follow next_cursor
```

To inspect owned history without creating work, call `await generation.orders()` and then `await generation.detail(ownedOrderId)` with an ID from `data` of that page. To request a quote, select an exact model ID whose `tasks.batch` is open from `models()` and a source ID from `environments({ task: 'batch' })`:

```ts
const quote = await generation.quote({
  model: 'MODEL_ID_FROM_MODELS',
  source: 'SOURCE_ID_FROM_ENVIRONMENTS',
  prompt_count: 1,
  samples_per_prompt: 1,
  max_new_tokens: 128,
  thinking: false,
});
console.log({ quoteId: quote.id, priceUsd: quote.price_usd, expiresAt: quote.expires_at });
```

Replace the two identifiers with reviewed listed values. A quote does not create an order or reserve credit. Pinned-model requests instead use an exact `model` repository, 40-character `revision` and `env`: a catalogue environment by its name, or by the `customer:reliquary/<name>@<sha256>` id the list gives it, in which case the quote shows its catalogue name. See the [generation schema examples](contracts/generation.openapi.json).

The client provides `catalog`, `quote`, `create`, `orders`, `detail`, `cancel` and `downloadPath`. Public catalogue, model and environment reads need no key. An approved account reviews the quote's configuration, price and expiry before explicitly calling `create(quoteId, originalRequestKey)`. Preserve that quote and its 16–80 character `Idempotency-Key` if the result is ambiguous. The transport never retries mutations automatically. Cancellation can remain asynchronous; read the resulting order state.

Browser callers reuse their existing same-origin session transport:

```ts
const generation = createGenerationClient(
  (path, init) => platformApi.request(path, init),
  { audience: 'browser' },
);
```

That transport owns session cookies, approved mutation origins, XSRF and session expiry. API-key routes use `/api/v1/batches`; browser routes go through the injected session transport. Browser order responses include billing and browser delivery URLs; key responses omit that receipt. `catalog()` and `quote()` preserve the common response format. `orders({ limit, cursor })` returns one page `{ object: 'list', data, has_more, next_cursor }`; pass `next_cursor` back as `cursor` while `has_more` is true. Orders and quotes are returned unwrapped, with `object` and `id`.

For key downloads, `transport.download(orderId, deliveryId, fileName, { offset, maxBytes })` returns bytes and content metadata. Each read is bounded to at most 256 KiB by the client, checks 200/206 and validates partial ranges. The server also permits full-file responses; the client bound is not a server range limit. Resolve identifiers from owned detail and verify file size/digest when assembling an artifact.

### Batch files

A batch file is an OpenAI Batch JSONL (`custom_id`, `method`, `url` `/v1/chat/completions` or `/v1/completions`, `body`) of at most 200 MB, uploaded in parts and then quoted on a pinned model. Its lines carry their own messages and sampling; the platform renders and checks them and reports refused lines in the quote's `line_errors` and the delivery's errors file. The Node entry point does the parts and the disk writes:

```ts
import { createGenerationClient, createGenerationTransport } from '@reliquary/api';
import { uploadFile, downloadDelivery } from '@reliquary/api/node';

const transport = createGenerationTransport({ apiKey: process.env.GENERATION_API_KEY });
const file = await uploadFile(transport, './requests.jsonl'); // resumable: pass { fileId } to finish an interrupted upload
const generation = createGenerationClient(transport.request);
const quote = await generation.quote({ model: 'org/name', revision: 'FULL_40_HEX_COMMIT', input_file_id: file.id, output_format: 'openai_jsonl' });
// Review price, line_errors, preview and expiry, then order with a stable key:
const order = await generation.create(quote.id, 'stable-request-key-0001');
// Later, once delivered:
const files = await downloadDelivery(transport, await generation.detail(order.id), './results');
```

`downloadDelivery` writes `<directory>/<delivery id>/<file>`, resumes a partial file by `Range`, and checks each file's size and verifies its sha256 when supplied by the order. It preserves existing completed files, reuses matching files, and refuses links or special-file destinations. Downloaded bytes with a mismatching digest stay outside the final filename; `.rejected` is used when available without replacing an existing file. New directories and files have owner-only permissions. Use a directory you control and do not replace its entries concurrently; hostile shared destinations are unsupported. Resume uploads with the same unchanged source and file id.

Outputs are `output-*.jsonl` (OpenAI batch output lines) or `part-*.parquet`, `errors-*.jsonl` and `report.json` (verification and billing basis). `createBatchFileClient(transport)` exposes the file routes directly (`create`, `putPart`, `complete`, `get`, `list`); a processed file carries its `sha256` (null until the platform has read a file uploaded in parts). `list({ limit, cursor })` returns one page, newest first; pass `next_cursor` back as `cursor` while `has_more` is true. The quote names the model's `architecture`, the `gpu_count` of the node that verifies it, `verification: 'draw'` and the lines' `seed`.

To evaluate a model on your own questions, give every line a top-level `reference` (the expected answer, at most 4,096 characters) and quote with a `grader`, one of `FILE_GRADERS`:

| Grader | The `reference` | A completion passes when |
| --- | --- | --- |
| `boxed_math_v1` | A number, a fraction or a LaTeX expression | its last `\boxed{}` equals the reference by value |
| `exact_match_v1` | Any text | the answer equals the reference, surrounding whitespace removed |
| `numeric_v1` | A number, with an optional tolerance: `100 ± 5` | its last boxed value, else its last number, is within the tolerance |
| `choice_v1` | One letter | the letter it chooses is the reference |
| `json_match_v1` | One JSON value, written as text | its last `json` block, else the whole answer, equals the reference as JSON |

The [evaluations guide](https://app.reliqua.ai/docs/guides/evaluations) gives the exact rules. Any other grader in a request is refused before it is sent.

```ts
const quote = await generation.quote({ model: 'org/name', revision: 'FULL_40_HEX_COMMIT', input_file_id: file.id, grader: 'boxed_math_v1' });
// quote.purpose === 'eval', quote.grader, quote.pricing.grading_fee_usd (the grading part of price_usd)
const order = await generation.create(quote.id, 'stable-request-key-0002');
// Later: (await generation.detail(order.id)).evaluation -> { grader, status: 'pending' | 'graded' | 'ungraded', complete, summary }
```

`summary.envs` holds one entry named after the grader (pass@1 with its 95 % interval, pass@k, mean_score and row counts) and `summary.macro` the macro scores. The graded files are delivered under delivery `evaluation` (`graded.parquet`, `report.json`, `manifest.json`) beside the completions; `downloadDelivery` saves both. Without a grader, lines that carry a `reference` are refused. See the [file evaluation reference](https://app.reliqua.ai/docs/api-reference/file-evaluations).

`grader` on a quote or an order is the name the service gives: an order graded by a grader added after this release is still listed, under that name.

Customers that prefer the official OpenAI SDK send the same file to the platform's OpenAI-compatible routes (`base_url` `https://app.reliqua.ai/api/openai/v1`, same `orders:write` key); `metadata.reliquary_grader` makes such a batch an evaluation. [openai-batch.openapi.json](contracts/openai-batch.openapi.json) describes those routes; they quote and order in one call. Review a native quote first, set `metadata.max_price_usd` to the approved ceiling, and send a stable `Idempotency-Key` with the OpenAI SDK request and any retry.

### Environment quotes

A `single_turn` environment version (`customer:<account>/<name>@<sha256>`), yours or a public one, is quoted on its own rows. Take the id from `reliqua envs list` or from its registration, once its `status` is `qualified`:

```ts
const env = 'customer:ACCOUNT/my-env@SHA256';
const quote = await generation.quote({
  model: 'org/name', revision: 'FULL_40_HEX_COMMIT', env,
  prompt_start: 0, prompt_count: 100, samples_per_prompt: 4, max_new_tokens: 2048,
  sampling: { temperature: 0.7 },
});
// The version's own code scores every sample: name it as the grader too.
const evaluation = await generation.quote({ model: 'org/name', revision: 'FULL_40_HEX_COMMIT', env, grader: env });
```

Only `model`, `revision` and `env` are required. Left out, `prompt_count` takes every row from `prompt_start`, and the service applies its defaults: one sample per prompt, 4,096 new tokens, temperature 0.6, `top_p` 0.95, `top_k` 20 and `parquet`. `seed`, `output_format`, `sampling.min_p` and `adapter` are optional too. Review `prompt_count`, `preview` and the price: the quote says how many rows it covers, not which one is first. It is then ordered, followed and downloaded like a quote on a file; an evaluation gives its score in `evaluation`, under the version's id.

The service refuses a version that is neither yours nor public (`environment_not_found`), one that is not qualified (`environment_not_qualified`) or not for this task (`environment_use_not_qualified`), and an evaluation on an imported version whose reference solutions were not graded (`environment_solver_unverified`). An `agentic` version takes no batch (`environment_use_not_available`); its evaluation goes through `POST /api/v1/evaluations/quotes`, which this client does not cover for customer environments.

### Adapters

A LoRA adapter comes from a LoRA RL order of your workspace, or from an upload (over HTTP, see the [adapters guide](https://app.reliqua.ai/docs/guides/adapters)). Read your adapters, then name a `ready` one in a quote:

```ts
import { createAdapterClient } from '@reliquary/api';

const adapters = createAdapterClient(transport.request); // createEvaluationTransport works too: either scope opens them
const { data } = await adapters.list({ limit: 100 }); // newest first; pass next_cursor back as cursor
const adapter = data.find(a => a.status === 'ready');
if (!adapter) throw new Error('No adapter is ready.');
const quote = await generation.quote({
  model: adapter.model, revision: adapter.revision, // the base the adapter was trained on
  input_file_id: file.id, adapter: adapter.id,
});
```

`adapter` goes on a batch quote on a file or on an environment version, and on an evaluation quote in subnet mode, and comes back on the quote and the order. The client refuses a quote that answers for another adapter, or for the base alone. An order without `adapter` ran on the base alone. `get(id)` reads one adapter: `uploading`, `validating`, `ready`, or `refused` with its `reason`; read it again once a minute at most while it is not ready. `delete(id)` abandons an upload that is not finished; any other adapter answers `409 invalid_state` and stays.

| Status | Code | What to do |
| --- | --- | --- |
| 404 | `adapters_unavailable` | Adapters are not open on the service. |
| 404 | `adapter_not_found` | Take an id from your own list. |
| 409 | `adapter_not_ready` | It is still uploading or validating: wait until it is `ready`. The order checks it again. |
| 409 | `adapter_refused` | Read its `reason`. |
| 400 | `adapter_model_mismatch` | Quote the adapter's own `model` and `revision`. |
| 400, 422 | `adapter_unsupported` | A catalogue source, a subnet environment and a direct-mode evaluation take no adapter. |
| 422 | `adapter_greedy_unsupported` | Sample with a temperature above 0 and a `top_k` other than 1. |
| 400 | `invalid_adapter` | `adapter` is an id of the form `adp-…`. |

Catalogue visibility, account permission, ordering gates, execution capacity, delivery, verification and financial settlement are separate facts. This package documents the existing workflow and does not enable services or guarantee live ordering. Structural schemas complement runtime checks for configuration identity, resolved delivery links, unique identifiers, monetary precision and receipt sums. Existing runtime contracts and workload qualification remain authoritative.

## Jobs

The jobs, job-input and job-worker routes are not part of the public API. `@reliquary/api/jobs` and `@reliquary/api/jobs/openapi` remain as subpath exports for the platform's own job fleet and are not re-exported from the package root.

## CLI

### Environments

`reliqua envs` reads the environment registry: the subnet's own environments and the public custom versions (`GET /api/v1/environments`, no key, paged with `next_cursor`), and your own custom environment versions, which need a workspace key with `orders:write` in `RELIQUARY_ORDERS_KEY` (`GENERATION_API_KEY` is also read) and the custom environments pilot.

```sh
reliqua envs list --use rl                  # subnet environments, plus public and owned versions with a key
reliqua envs show --env reliquary_code_v1   # a subnet environment's rows and uses
export RELIQUARY_ORDERS_KEY=...             # supply through your normal secret mechanism
reliqua envs submit --file ./my-env --name my-env   # a verifiers v1 package (directory or .tar.gz, at most 50 MiB)
reliqua envs status --env 'customer:ACCOUNT/my-env@SHA256' --wait
reliqua envs publish --env 'customer:ACCOUNT/my-env@SHA256' --confirm-public   # final: any account may order it
reliqua envs listing --env 'customer:ACCOUNT/my-env@SHA256' --unlisted
```

`submit` uploads the archive once; the same bytes again answer the existing version. At most 3 versions per account qualify at once (`qualification_limit`); the API's refusal code and message are printed as is. A version is ordered by its id (`customer:<account>/<name>@<sha256>`) once `status` says `qualified` with the product in its uses (see [Environment quotes](#environment-quotes)). A public version's license comes from its package (`[tool.reliquary] license`).

### Your adapters

```sh
reliqua adapters list                       # RELIQUARY_ORDERS_KEY or RELIQUARY_EVALUATIONS_KEY: either scope reads them
reliqua adapters show --adapter adp-ID      # status, model and revision to quote, or why it was refused
reliqua adapters delete --adapter adp-ID --confirm-delete   # abandons an upload that is not finished
```

### Checks

```sh
npm ci
npm test
npm pack
```

Checks use Node's test runner, OpenAPI reference/operation assertions and synthetic examples through the shipped validators. A clean packed installation and CLI are exercised against a local HTTP server. Tests make no production requests, orders or provisioned rentals.

### Test reports

CI keeps a unit-test count summary for seven days, including failed runs.
Generated reports stay in ignored `test-results/`; logs, credentials and raw
response bodies are not uploaded. Maintained tests and fixtures remain versioned.

## Pinned checkpoint evaluations

**Service compatibility:** these helpers require deployed evaluation support for `client_ref`, exact reconciliation filters and the documented quote fields. Read current catalog `qualified_support` and protocol pins before selecting frozen sets; older services or retained consumer packages may not support them. Installing this client does not upgrade the service or qualify execution.

The evaluation client's `orders` method is now `list` (cursor pages: `limit`, `cursor`, `next_cursor`), and quotes carry `id` instead of `quote_id`.

The evaluation client uses the existing `/api/v1/evaluations` order API and an
`evaluations:write` workspace key. Evaluation approval, current qualified sets,
pricing and execution availability remain server gates. These examples do not
provision capacity or make a source support an unqualified harness.

```js
import { createEvaluationClient, createEvaluationTransport } from '@reliquary/api/evaluations';
const transport = createEvaluationTransport({ apiKey: process.env.EVALUATIONS_API_KEY });
const evaluations = createEvaluationClient(transport.request);
const catalog = await evaluations.catalog();
```

The client provides `quote`, `create`, `list`, `detail`, `cancel` and
`downloadPath`, plus bounded file downloads through `transport.download(id,
name, range)`. It shares the existing safe exchange without allowing generation
or administrator routes. `list({quote_id, client_ref, limit, cursor})` returns a cursor page and
reconciles exact owned receipts before an explicit retry. Mutations are sent once; an ambiguous result
retains the original quote, key and request. Cancellation is a separate explicit
action. The [evaluation OpenAPI](contracts/evaluations.openapi.json) describes
the wire contract and synthetic examples.
The contract also describes webhook-secret creation/rotation as an HTTP-only operation; the evaluation client and bounded transport do not expose it.

Qualified set cards retain `protocol`, exact `protocol_json`, its SHA-256 and
`qualified_support`. Producer JSON bytes are the digest authority; duplicate
decoded keys are rejected. The global request protocol is model independent,
so unchanged sets, graders, harness, sampling and budgets keep one comparison
identity across checkpoints. Model repository, revision and access intent are
separate immutable pins. Older unpinned reports remain readable; they cannot
qualify a pinned checkpoint comparison.

`examples/evaluate-checkpoint.mjs` accepts 1–24 distinct fixed-set requests and
one model checkpoint per owner-only journal, with one fixed set per request.
It requires explicit set IDs, 40-character model revisions, sampling seeds,
source-qualified harness/turn bounds and transcript/time budgets. Current frozen
comparisons require qualified direct mode. Unsupported multi-turn sources fail closed.
`telecom-episode-v1` requires explicit `thinking: true` because its pinned
renderer and response parser use the reasoning format.
`max_new_tokens` limits each model turn; `max_episode_tokens` includes the full
prompt, history and tool transcript. A small model context can require a lower
episode budget than the default offered by the server.

Prepare a configuration such as this synthetic example, replacing the model,
revision and set with reviewed current catalog values:

```json
{
  "schema_version": 1,
  "trainer_run_id": "actual-trainer-source-id",
  "checkpoint_step": 100,
  "client_ref": "checkpoint-100",
  "max_total_usd": 0,
  "requests": [{
    "model": "example/model",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "mode": "direct",
    "model_access": "public",
    "envs": [{"env": "example", "set_id": "fixed-heldout-set", "problems": 2, "samples": 1}],
    "sampling": {"temperature": 0.6, "top_p": 0.95, "top_k": 20, "seed": 0},
    "thinking": false,
    "max_new_tokens": 128,
    "harness": "single-turn",
    "max_turns": 1,
    "max_episode_tokens": 4096,
    "episode_timeout_seconds": 300
  }]
}
```

Use the optimizer step from the actual checkpoint or trainer manifest.
Neither a W&B history step nor a checkpoint filename establishes that value.
Keep the state in a directory with mode0700 outside repositories:

```sh
node examples/evaluate-checkpoint.mjs checkpoint.json /private/state/checkpoint.private.json
```

Preparation retains the exact quote IDs, prices, expiry and protocol, without
placing an order. After reviewing those quotes, set the approved numeric
`max_total_usd` ceiling and explicitly add `--confirm`. The ceiling covers the
sum of all selected requests in that journal, checked before any order POST;
separate journals have separate ceilings. The journal records that exact
approval before any order POST. Once confirmation was attempted, changing the ceiling,
quote, checkpoint, set, seed or other input is refused. No key or quote is
replaced after an unknown outcome. An expired quote requires reconciliation
and a new reviewed intent; this journal does not silently refresh it.

A rerun without `--confirm` reconciles and reads only. After a lost
acknowledgement it queries the original quote and client reference; explicit
`--confirm` may replay the unchanged original confirmation when no receipt was
found. A401/403 does not establish that the earlier order was absent. Read
retries honor bounded `Retry-After` hints, with at most five attempts; ordinary
polling reads pending orders immediately, then every 30 seconds, and stops
after 30 rounds or 90 seconds. Timeout never cancels or submits
another order. Exit2 means results remain pending or were not delivered.

The journal uses atomic replacement, mode0600 and a local exclusive lock. It
binds the normalized API origin and a local credential fingerprint without
storing the key. A rotated key requires operator reconciliation; there is no
credential bypass. Following a process crash, verify that process stopped
before removing its stale `.lock` file. This is a local single-writer journal.

Verified reports retain their exact UTF-8 bytes in digest-named mode0600 files
inside the owner-only mode0700 `<journal>.reports` directory. Each report is
bounded to 8 MiB and durably published before its journal reference; parsed
reports are hydrated in memory rather than duplicated in the journal. Keep the
journal and its report directory together outside source repositories. Resume
and export verify the filename, size, SHA-256 and report schema; missing,
modified or symbolic-link reports stop without automatic downloads or order
retries. Existing bounded journals with inline reports remain readable.

The script verifies the report's bytes, size, digest, evaluation ID, checkpoint,
set provenance and frozen protocol. Machine output retains unique graded
problem counts separately from requested/completed/graded sample rows.
`mean_score` is the native per-problem mean, with `n_problems_graded` as its
denominator. `pass@1`, `pass@k`, truncation and format metrics retain their
native names; absent observed turns, tool calls or attempts remain null.
`graded.parquet` is the existing actual per-problem sample artifact. Its owned
file descriptor is returned alongside the report; download it through the same
authenticated, range-bounded API and verify the complete file digest. No R2
credentials or manual storage work are required.

## Approved benchmark publication

`examples/export-checkpoint-benchmarks.mjs` publishes only complete verified
reports whose frozen set has reviewed `disjointness.disjoint: true` and an
`evidence_sha256`. Unknown overlap or training data cannot become `held_out`
through a CLI flag. Results must retain actual native producer `created_at`
clocks, converted from seconds to milliseconds; fetch and order timestamps are
never substitutes.

Export additionally requires an owner-only reviewed publication evidence file.
It retains `approved: true`, the actual W&B `trainer_run_id`, `repo_id` and exact
40-character `revision`; `publication_source` and `profile_source` must name
`https://huggingface.co/<repo>/resolve/<revision>/reliquary_publication.json`
and `reliquary_protocol_profile.json` respectively. Preserve each file's exact
UTF-8 bytes in `publication_json`/`profile_json` with its SHA-256 in
`publication_sha256`/`profile_sha256`. Review those immutable sources and the
native `training_run_id` to W&B trainer mapping before approving the file.
The exporter verifies the native receipt pins the profile, both native run IDs
agree, and `lr_schedule_step` equals the configured optimizer step. It never
uses `checkpoint_n`, a filename or W&B history step as an optimizer step.
An `async_hf_backup` publication also binds the same `async_checkpoint_run`
and `async_task_id` in its manifest and profile. Its first commit may retain
`parent_revision: null`; other publication kinds still require an immutable
parent revision. The uploaded checkpoint revision remains mandatory in every case.
These reviewed source copies are evidence inputs, not an online authenticity
check; no HF or object-storage credentials are requested. Missing publication
metadata prevents benchmark export while evaluation remains usable.

Standalone evaluations may set `checkpoint_step: null` when the optimizer step
is unknown. A null step can be exported only when `baseline_checkpoint` exactly
matches that model and revision. For that baseline, the reviewed evidence file
retains `approved`, `trainer_run_id`, `repo_id`, `revision`, `checkpoint_source`
(`https://huggingface.co/api/models/<repo>/revision/<revision>?blobs=true`),
the exact metadata bytes as `checkpoint_json` and their `checkpoint_sha256`.
The metadata must bind the snapshot and a weight artifact. The baseline keeps
`step: null`; it does not acquire an invented training counter or trainer lineage.
Trajectory checkpoints still require the native publication and optimizer step
described above.

Use one export journal and one exporter for an already-created dedicated W&B
run in the trainer's entity/project. That run must have `job_type="evaluation"`
and a different ID from the actual trainer. The optional Python bridge uses the
[official W&B Public API](https://github.com/wandb/wandb/blob/main/wandb/apis/public/runs.py)
from an environment where `wandb` is installed. It does not call `wandb.init`,
write trainer summaries, log training history or fall back to another run.

```json
{
  "schema_version": 1,
  "entity": "approved-entity",
  "project": "approved-project",
  "evaluation_run_id": "dedicated-evaluation-id",
  "trainer_run_id": "actual-trainer-source-id",
  "approved": true
}
```

```sh
node examples/export-checkpoint-benchmarks.mjs target.json /private/state/export.private.json /private/state/checkpoint.private.json /private/state/publication.private.json
```

`WANDB_API_KEY` remains in the environment; optional
`EVALUATIONS_WANDB_PYTHON` selects the existing interpreter. The exporter reads
the exact trainer identity and writes only the dedicated run's
`reliquary_run_benchmarks` summary object. Its envelope uses
`reliquary.run-benchmarks.v1`, the actual trainer `run_id`, fractional native
mean scores and unique graded-problem denominators. Evaluation charges never
populate training `cost_usd` or `gpu_hours`; both remain null.

A changed protocol gets a new series ID. Checkpoints and optimizer steps are
unique and strictly increasing; retries of an identical result are no-ops.
An optional `baseline_checkpoint` in the target must explicitly name the
`model@revision`; the first checkpoint is never assumed to be a baseline.
The envelope is bounded to 24 protocols, 120 checkpoints each and 512 KiB UTF-8.
Private samples, credentials and infrastructure metadata are excluded. Unknown
publication acknowledgements retain the exact pending object; the bridge
compares the previous object and rereads the dedicated summary before marking
publication verified. One journal per dedicated run is required; this does not
provide a distributed compare-and-swap service.

Release 0.17.0 adds the environment quotes described above; the batch, evaluation and environment skills name them.

Release 0.16.0 adds the graders and the adapters described above; the three workflow skills that use them name both.

Release 0.15.0 replaces the 27 workflow skills of 0.14 with the six above, drops the browser session paths from the generation contract and adds `scripts/sync-platform-openapi.mjs`, which refreshes `test/fixtures/platform-v1.openapi.json` from a platform checkout.
