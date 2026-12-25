# Contract reference

This index describes the `@reliquary/api` 0.17.0 source package. A contract file defines a wire format; it does not establish deployment, account approval, funded capacity or successful execution. See the [connection, scope and version guide](../README.md#connection-and-version-boundaries) before calling a service.

The contract documents use OpenAPI 3.1.1 and the JSON Schema 2020-12 dialect. `info.version` is the individual wire protocol version, not the npm package version. Examples are synthetic and validate against the shipped runtime parsers.

| Surface | OpenAPI / package export | Protocol | Client import |
| --- | --- | --- | --- |
| Generation | [generation.openapi.json](generation.openapi.json), `@reliquary/api/openapi` | `0.6.0` | `createGenerationClient`, `createGenerationTransport`, `createBatchFileClient` from `@reliquary/api`; `uploadFile`, `downloadDelivery` from `@reliquary/api/node` |
| Jobs (platform-internal) | [jobs.openapi.json](jobs.openapi.json), `@reliquary/api/jobs/openapi` | `0.2.0` | `createJobsClient`, `createJobsTransport` from `@reliquary/api/jobs` (not exported from the package root; the routes are not public) |
| Evaluations | [evaluations.openapi.json](evaluations.openapi.json), `@reliquary/api/evaluations/openapi` | `0.4.0` | `createEvaluationClient`, `createEvaluationTransport` from `@reliquary/api/evaluations` |
| Adapters | [adapters.openapi.json](adapters.openapi.json), `@reliquary/api/adapters/openapi` | `0.1.0` | `createAdapterClient` from `@reliquary/api` or `@reliquary/api/adapters`, over the generation or the evaluation transport |
| OpenAI-compatible Batch | [openai-batch.openapi.json](openai-batch.openapi.json), `@reliquary/api/openai-batch/openapi` | `0.2.0` | No package client: use the official OpenAI SDK with `base_url` `https://app.reliqua.ai/api/openai/v1` |

Load a contract from the installed artifact, so reference and client version agree:

```js
import generationContract from '@reliquary/api/openapi' with { type: 'json' };
import jobsContract from '@reliquary/api/jobs/openapi' with { type: 'json' };
import evaluationContract from '@reliquary/api/evaluations/openapi' with { type: 'json' };
import openAiBatchContract from '@reliquary/api/openai-batch/openapi' with { type: 'json' };
import adaptersContract from '@reliquary/api/adapters/openapi' with { type: 'json' };

console.log(generationContract.info.version, jobsContract.info.version, evaluationContract.info.version, openAiBatchContract.info.version, adaptersContract.info.version);
```

The older platform artifact `vendor/api-client-0.2.2.tgz` exposes generation and jobs, not the newer evaluation exports. Its job schema has an older browser-cookie label; the actual HTTPS session cookie is `__Host-reliquary_session` (`reliquary_session` on local HTTP). Reuse the platform session transport instead of constructing cookie authentication from that older schema. Updating this repository does not replace an installed artifact or change its integrity pin.

## Route and client coverage

**Evaluation compatibility:** the helpers require deployed support for exact `client_ref` / `quote_id` reconciliation and the documented extended quote fields. Inspect current catalog `qualified_support` and protocol pins; a client version does not upgrade an older service or qualify a fixed-set evaluation.

| Surface / audience | Routes | Access | Client coverage |
| --- | --- | --- | --- |
| Public generation discovery | `GET /api/v1/batches/catalog` | No key | `generation.catalog()`; key audience is the default. `architectures` lists the model architectures quotes accept. |
| Customer generation | `/api/v1/batches` and its quote, detail, cancel and delivery-file routes | `orders:write`, account/source/dispatch gates | `quote`, `create`, `orders`, `detail`, `cancel`, `downloadPath`; file bytes through `transport.download`. |
| Browser generation | Browser session routes, reached through the injected transport | Existing session; mutations retain approved Origin and XSRF | Same client with `{ audience: 'browser' }` and injected session transport. |
| Public evaluation discovery | `GET /api/v1/evaluations/catalog` | No key | `evaluations.catalog()`. |
| Customer evaluations | `/api/v1/evaluations` and its quote, detail, cancel and file routes | `evaluations:write`, evaluation approval and qualified source/harness gates | `quote`, `create`, `orders`, `detail`, `cancel`, `downloadPath`; file bytes through `transport.download`. |
| Customer batch files and evaluations on a file | `/api/v1/files` and its part, complete and content routes; file quotes and orders on `/api/v1/batches` (optional `grader` and `adapter`) | `orders:write`, account/model/dispatch gates | `createBatchFileClient`, `uploadFile`, `downloadDelivery`; quotes and orders through the generation client. |
| Batches and evaluations on an environment version | Quotes and orders with `env` on `/api/v1/batches` (optional `grader`, the same id, and `adapter`) | `orders:write`; a `single_turn` version of the account or a public one, qualified for the task | `quote`, `create`, `orders`, `detail` through the generation client; an agentic version is evaluated over HTTP. |
| Adapters | `GET /api/v1/adapters`, `GET` and `DELETE /api/v1/adapters/{adapterId}` | `orders:write` or `evaluations:write`; adapters open on the service | `createAdapterClient`: `list`, `get`, `delete`. The upload routes are in the public HTTP reference only. |
| OpenAI-compatible Batch | `/api/openai/v1/files`, `/api/openai/v1/batches` and their subroutes | `orders:write`; OpenAI error shape | HTTP contract only; use the official OpenAI SDK. |
| Evaluation webhook secret | `POST /api/v1/evaluations/webhook-secret` | `evaluations:write`, owner isolation | HTTP contract only. No client method or bundled-transport route for secret rotation. |

The generation and jobs documents include both customer-key and browser audiences. The evaluation document describes only the customer-key API. OpenAPI bearer security uses the `workspaceKey` scheme; the operation's `x-required-api-key-scope` states the required scope, or `x-accepted-api-key-scopes` lists the scopes of which one is enough (adapters). Browser mutations retain their Origin/XSRF requirements and cannot be converted into key-authorized operator actions.

JSON Schema handles structural limits. A response schema lists the values known when the contract was published; the readers keep a grader, an adapter `status` or an adapter `source` added since as it was sent. Runtime validators additionally enforce identity, quote/request equality, exact protocol digests, ownership-linked identifiers, monetary sums and artifact digests. Do not treat schema validation alone as execution or result verification.

## Lifecycle and limits

| Concern | Generation | Jobs | Evaluations |
| --- | --- | --- | --- |
| List | Cursor pages (`limit` 1–100, `next_cursor`) of owned orders | Opaque cursor and `limit` 1–100 for jobs/events | Cursor pages (`limit` 1–100, `next_cursor`) of matching owned orders; exact `quote_id` and `client_ref` filters |
| Mutation identity | Order create retains the reviewed quote and a 16–80 character `Idempotency-Key` | UUIDv4 request key; controls also send the reviewed `X-Resource-Revision` | Create retains the reviewed quote, 16–80 character key and optional `client_ref` |
| Unknown result | Preserve original request/key and inspect owned state | Preserve original input/key/revision and reconcile events/state | Preserve original quote/key/client reference and reconcile filtered history |
| Cancellation | May acknowledge before work drains | Revision-controlled CPU pause/resume/cancel | Cooperative, state-specific cancellation; inspect returned state |
| Files / reports | Client download chunks at most 256 KiB; validate 200/206 and final digest | Client verifies validation report against frozen size/SHA-256 | Client chunks at most 256 KiB; verify file size/SHA-256 against the owned receipt |

Fetch transports do not retry mutations automatically. `GenerationApiError` exposes `code`, optional `status`, `retryKey`, `requestId` and `retryAfterSeconds`; `JobApiError` uses `requestKey` and `revision`. A diagnostic hint does not authorize a new mutation or a new key. Job routes currently share an owner limit of 240 GET requests and 120 writes per minute; 429 responses carry `Retry-After` and `X-Request-ID`.

## Other exports and surfaces

`@reliquary/api/batch-orders` and `@reliquary/api/product-inventory` expose generation payload types and parsers. `@reliquary/api/subnet-tasks` exposes native manifest/run types and validators; `@reliquary/api/subnet-client` exposes `createSubnetTaskClient` for an injected administrator browser transport. The operator client has `catalog`, `runs`, `detail`, `launch` and `cancel`; it does not supply a workspace-key transport or replace wallet verification/action proofs.

There is no training, public run/RL monitoring, account/key-management or worker-lease client/OpenAPI export. Their supported platform HTTP surfaces belong to the [public HTTP reference](https://app.reliqua.ai/docs/api-reference/overview). The native operator flow is outside the customer OpenAPI contracts.

## Examples and verification

- [Generation and browser client usage](../README.md#generation) starts with discovery and requires explicit review before order creation.
- [CPU validation](../examples/validate-dataset.mjs) uploads an owned input and creates a real bounded job using retained UUIDs; it provisions no worker.
- [Checkpoint evaluation](../examples/evaluate-checkpoint.mjs) prepares a private journal; submission requires an explicitly approved aggregate ceiling.
- [Benchmark export](../examples/export-checkpoint-benchmarks.mjs) and its [Python bridge](../examples/export-checkpoint-benchmarks.py) require verified reports, reviewed publication evidence and a dedicated evaluation run.

Run `npm ci` and `npm test` on Node.js 22 or later. Tests resolve internal schema references, compare operation/security contracts and validate synthetic examples through runtime parsers. The package test installs a local packed artifact and exercises clients/CLI against a local server; it makes no production request.
