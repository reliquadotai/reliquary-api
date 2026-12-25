/**
 * Task-oriented workflows; status describes documented support, never live capacity.
 * not-yet-available marks a workflow whose product is not open yet: its instructions are kept for when it opens.
 */
export type OfficialSkill = {
  id: string;
  title: string;
  description: string;
  prompt: string;
  category: string;
  interfaces: readonly ('cli' | 'mcp' | 'http')[];
  access: 'public-read' | 'authenticated-read' | 'approval-required';
  state: 'available' | 'qualified-pilot' | 'gated' | 'not-yet-available';
  stateReason: string;
  /** Set when state is not-yet-available: the product is not open yet, and what to use instead. */
  availability?: string;
  requiredScopes: readonly ('resources' | 'orders' | 'evaluations')[];
  apiRoutes: readonly { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string }[];
  mcpTools: readonly string[];
  guidance: readonly string[];
  expectedResult: string;
  docs: string;
  /** API reference page for the routes this workflow uses, when it has one. */
  reference?: string;
  version: string;
  command?: string;
};

export const OFFICIAL_SKILLS: readonly OfficialSkill[] = [
  {
    "id": "reliquary-start",
    "title": "Get started: read the catalogue and get a quote",
    "description": "Read the models and batch environments, check the balance and get a first batch quote, then stop for your human.",
    "prompt": "Show me what I can order on Reliquary and get a first quote.",
    "category": "getting-started",
    "interfaces": [
      "http",
      "mcp"
    ],
    "access": "authenticated-read",
    "state": "available",
    "stateReason": "Reads and a quote spend nothing; ordering needs your human.",
    "requiredScopes": [
      "orders"
    ],
    "apiRoutes": [
      {
        "method": "GET",
        "path": "/api/v1/models"
      },
      {
        "method": "GET",
        "path": "/api/v1/environments"
      },
      {
        "method": "GET",
        "path": "/api/v1/balance"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/quotes"
      }
    ],
    "mcpTools": [
      "reliquary_models",
      "reliquary_environments",
      "reliquary_generation_balance",
      "reliquary_generation_quote"
    ],
    "guidance": [
      "Your human creates the API key in the console. Keep it in an environment variable and never print it. The whole path works over plain HTTP with your key in `Authorization: Bearer $RELIQUARY_API_KEY`. The first two reads need no key.",
      "Read `GET /api/v1/models`. Take the `id` of a model whose `tasks.batch` is `open`, and read its prices from the same answer. Never name a model from memory.",
      "Read `GET /api/v1/environments?task=batch`. Take an environment `id` and, from its `batch.catalog`, the `model` and `thinking` of one offer.",
      "Read `GET /api/v1/balance` and report `balance_usd`. If it is 0, tell your human that the account needs funds. You cannot add funds yourself.",
      "Request `POST /api/v1/batches/quotes` with `model`, `thinking` and the environment `id` as `source`, and an `Idempotency-Key` of 16 to 80 characters. A quote reserves nothing and spends nothing.",
      "Show your human the quote: model, environment, `price_usd` and `expires_at`. Then stop.",
      "Ask your human first: place an order only after they approve the quote. Placing it reserves the price from the balance."
    ],
    "expectedResult": "A catalogue read, the balance and one quote shown to your human, with no order placed.",
    "docs": "/docs/start/quickstart",
    "version": "0.17.0"
  },
  {
    "id": "reliquary-batch",
    "title": "Run a batch",
    "description": "Quote, order, track and download a batch of completions from a catalogue source, a pinned model, an environment or your own JSONL file.",
    "prompt": "Run a batch of completions on an open model and bring me the files.",
    "category": "generation",
    "interfaces": [
      "http",
      "mcp"
    ],
    "access": "approval-required",
    "state": "available",
    "stateReason": "Open to accounts with a balance; the batch catalogue reports whether ordering is closed.",
    "requiredScopes": [
      "orders"
    ],
    "apiRoutes": [
      {
        "method": "GET",
        "path": "/api/v1/models"
      },
      {
        "method": "GET",
        "path": "/api/v1/environments"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/catalog"
      },
      {
        "method": "POST",
        "path": "/api/v1/files"
      },
      {
        "method": "PUT",
        "path": "/api/v1/files/{file_id}/parts/{part}"
      },
      {
        "method": "POST",
        "path": "/api/v1/files/{file_id}/complete"
      },
      {
        "method": "GET",
        "path": "/api/v1/adapters"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/quotes"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}/deliveries/{delivery_id}/files/{file_name}"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/{batch_id}/cancel"
      }
    ],
    "mcpTools": [
      "reliquary_models",
      "reliquary_environments",
      "reliquary_generation_catalog",
      "reliquary_batch_upload",
      "reliquary_adapters",
      "reliquary_generation_quote",
      "reliquary_generation_pinned_quote",
      "reliquary_batch_quote",
      "reliquary_environment_quote",
      "reliquary_generation_order",
      "reliquary_batch_order",
      "reliquary_generation_order_get",
      "reliquary_batch_files",
      "reliquary_generation_download",
      "reliquary_generation_cancel"
    ],
    "guidance": [
      "Read the models, the batch environments and `GET /api/v1/batches/catalog`. When `ordering` (catalogue sources) or `any_model_ordering` (pinned models and files) is `disabled`, tell your human and stop. The whole path works over plain HTTP with your key in `Authorization: Bearer $RELIQUARY_API_KEY`.",
      "To use your own prompts, upload an OpenAI Batch JSONL file: declare it, send every part, then complete it. Skip this for a catalogue source or an environment.",
      "Quote the run on `POST /api/v1/batches/quotes`: a catalogue source, a pinned model on a catalogue environment, a pinned model on the rows of a `single_turn` `customer:` environment (its id as `env`), or an uploaded file. To run your own LoRA adapter on a file or on a `customer:` environment, add the id of a `ready` one from `GET /api/v1/adapters` as `adapter`, with its `model` and `revision`. A quote reserves nothing and spends nothing.",
      "Show your human the quote and its `expires_at`.",
      "Ask your human first: placing the order reserves the price from the balance. Place it with `POST /api/v1/batches` only after they approve the quote. Send `quote_id` and an `Idempotency-Key`.",
      "Track `GET /api/v1/batches/{batch_id}` until `status` is `delivered`, `cancelled` or `failed`. Poll sparingly: a batch can take hours.",
      "Download the files the order names under `deliveries`. Take every name from the order and never build one.",
      "Ask your human first: cancel with `POST /api/v1/batches/{batch_id}/cancel` only when they ask you to, and name the order."
    ],
    "expectedResult": "An approved quote, one order, its final state and the delivered files.",
    "docs": "/docs/guides/batch",
    "version": "0.17.0"
  },
  {
    "id": "reliquary-evaluations",
    "title": "Evaluate a model",
    "description": "Score a pinned model, or your LoRA adapter on it, on a catalogue set, your own file or environment, then track the order and download the report.",
    "prompt": "Evaluate this model checkpoint on a catalogue set and get me the report.",
    "category": "evaluation",
    "interfaces": [
      "http",
      "mcp"
    ],
    "access": "approval-required",
    "state": "available",
    "stateReason": "Open to accounts with a balance; a quote reports whether ordering is closed.",
    "requiredScopes": [
      "evaluations",
      "orders"
    ],
    "apiRoutes": [
      {
        "method": "GET",
        "path": "/api/v1/evaluations/catalog"
      },
      {
        "method": "GET",
        "path": "/api/v1/environments"
      },
      {
        "method": "GET",
        "path": "/api/v1/balance"
      },
      {
        "method": "GET",
        "path": "/api/v1/adapters"
      },
      {
        "method": "POST",
        "path": "/api/v1/evaluations/quotes"
      },
      {
        "method": "POST",
        "path": "/api/v1/evaluations"
      },
      {
        "method": "GET",
        "path": "/api/v1/evaluations"
      },
      {
        "method": "GET",
        "path": "/api/v1/evaluations/{evaluation_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/evaluations/{evaluation_id}/files/{file_name}"
      },
      {
        "method": "POST",
        "path": "/api/v1/evaluations/{evaluation_id}/cancel"
      },
      {
        "method": "POST",
        "path": "/api/v1/evaluations/webhook-secret"
      },
      {
        "method": "POST",
        "path": "/api/v1/files"
      },
      {
        "method": "PUT",
        "path": "/api/v1/files/{file_id}/parts/{part}"
      },
      {
        "method": "POST",
        "path": "/api/v1/files/{file_id}/complete"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/quotes"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}/deliveries/{delivery_id}/files/{file_name}"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/{batch_id}/cancel"
      }
    ],
    "mcpTools": [
      "reliquary_evaluation_catalog",
      "reliquary_evaluation_balance",
      "reliquary_adapters",
      "reliquary_evaluation_quote",
      "reliquary_evaluation_order",
      "reliquary_evaluations",
      "reliquary_evaluation_get",
      "reliquary_evaluation_download",
      "reliquary_evaluation_cancel",
      "reliquary_batch_upload",
      "reliquary_batch_quote",
      "reliquary_environment_quote",
      "reliquary_batch_order",
      "reliquary_generation_order_get"
    ],
    "guidance": [
      "Read `GET /api/v1/evaluations/catalog` and the balance. Take each environment and `set_id` from the catalogue. The whole path works over plain HTTP with your key in `Authorization: Bearer $RELIQUARY_API_KEY`. The catalogue path needs the `evaluations:write` scope; the others need `orders:write`.",
      "Catalogue set: quote with `POST /api/v1/evaluations/quotes`: the model repository, its full 40-character `revision`, one `envs` entry for each set and `max_new_tokens`. A quote spends nothing.",
      "Your own file: upload a JSONL file with a `reference` on each line (declare, send every part, complete), then quote it with `POST /api/v1/batches/quotes` and a `grader`: `boxed_math_v1`, `exact_match_v1`, `numeric_v1`, `choice_v1` or `json_match_v1`.",
      "Your own `single_turn` environment: on the same route, give its id as `env` and `grader`.",
      "Your own LoRA adapter: add the id of a `ready` one from `GET /api/v1/adapters` as `adapter` to any quote, with its `model` and `revision`.",
      "Show your human the quote and its `expires_at`.",
      "Ask your human first: placing the order reserves the price from the balance. Once they approve the quote, send its `quote_id` and an `Idempotency-Key` to `POST /api/v1/evaluations` (catalogue set, with a `client_ref`) or `POST /api/v1/batches` (the others).",
      "Track a catalogue evaluation at `GET /api/v1/evaluations/{evaluation_id}` until `status` is final, the others at `GET /api/v1/batches/{batch_id}` until `evaluation.status` is `graded` or `ungraded`. Poll sparingly: it can take hours.",
      "Download the files the order names, never a name you built: `files` for a catalogue evaluation, the `evaluation` delivery of the batch for the others.",
      "Ask your human first: cancel (`POST /api/v1/evaluations/{evaluation_id}/cancel`, or the batch cancel for the others) only when they ask you to. Rotating the webhook secret replaces the previous one: ask first."
    ],
    "expectedResult": "An approved quote, one order, its final state, the report and its score.",
    "docs": "/docs/guides/evaluations",
    "version": "0.17.0"
  },
  {
    "id": "reliquary-environments",
    "title": "Register and use an environment",
    "description": "Browse the environment registry, register your own package, follow its qualification and order on it.",
    "prompt": "Register my environment, wait for its qualification and order on it.",
    "category": "environments",
    "interfaces": [
      "http",
      "mcp"
    ],
    "access": "approval-required",
    "state": "available",
    "stateReason": "Open to accounts with a balance; when custom environments are closed the routes answer 404 not_available or 403 orders_unavailable.",
    "requiredScopes": [
      "orders"
    ],
    "apiRoutes": [
      {
        "method": "GET",
        "path": "/api/v1/environments"
      },
      {
        "method": "POST",
        "path": "/api/v1/custom-environments"
      },
      {
        "method": "GET",
        "path": "/api/v1/custom-environments"
      },
      {
        "method": "GET",
        "path": "/api/v1/custom-environments/{env_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/custom-environments/{env_id}/metadata"
      },
      {
        "method": "POST",
        "path": "/api/v1/custom-environments/{env_id}/refresh"
      },
      {
        "method": "PATCH",
        "path": "/api/v1/custom-environments/{env_id}"
      },
      {
        "method": "DELETE",
        "path": "/api/v1/custom-environments/{env_id}"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/quotes"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}"
      }
    ],
    "mcpTools": [
      "reliquary_environments",
      "reliquary_environment_quote",
      "reliquary_batch_order",
      "reliquary_generation_order_get"
    ],
    "guidance": [
      "Browse `GET /api/v1/environments` (no key), filtered by `task` and `source`. The whole path works over plain HTTP with your key in `Authorization: Bearer $RELIQUARY_API_KEY`. Every `/api/v1/custom-environments` route needs the `orders:write` scope.",
      "Register a `.tar.gz` package with `POST /api/v1/custom-environments` (multipart: `name` and `file`). Send an `Idempotency-Key`. Registering and qualifying charge nothing.",
      "Follow the version with `GET /api/v1/custom-environments/{env_id}` (percent-encode the whole id in the path: it holds `:`, `/` and `@`) until its `status` is `qualified` or `refused`. Read `uses` for the tasks it can serve.",
      "If a route answers `404 not_available` or `403 orders_unavailable`, custom environments are closed to the account: tell your human and stop.",
      "Order on a qualified version by giving its id, read from the response, to a quote. For a `single_turn` version, `POST /api/v1/batches/quotes` with the id as `env` runs a batch, and with the same id as `grader` too, an evaluation. Never build an id by hand.",
      "Ask your human first: the order on it reserves a price. Show the quote and place the order only after they approve it.",
      "Ask your human first: making a version public is final and lets any account order it. Do it with `PATCH` only when they ask you to.",
      "Ask your human first: disabling a version with `DELETE` is final. Do it only when they ask you to."
    ],
    "expectedResult": "A registered version, its qualification result and, when asked, a quote on it.",
    "docs": "/docs/guides/environments",
    "version": "0.17.0"
  },
  {
    "id": "reliquary-rl",
    "title": "Train a LoRA adapter with RL",
    "description": "Quote, order, follow and collect a managed LoRA reinforcement-learning run on a base model and environments.",
    "prompt": "Train a LoRA adapter on this model with RL on these environments.",
    "category": "rl",
    "interfaces": [
      "http"
    ],
    "access": "approval-required",
    "state": "available",
    "stateReason": "Open to funded API-key accounts; the RL catalogue reports available and a reason. Authentication rule: a hotkey account gets 404 not_available.",
    "requiredScopes": [
      "orders"
    ],
    "apiRoutes": [
      {
        "method": "GET",
        "path": "/api/v1/models"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/catalog"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/offers"
      },
      {
        "method": "POST",
        "path": "/api/v1/rl-orders/quotes"
      },
      {
        "method": "POST",
        "path": "/api/v1/rl-orders"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}/outputs"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}/checkpoints"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}/checkpoints/files/{artifact_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/adapters"
      },
      {
        "method": "POST",
        "path": "/api/v1/rl-orders/{order_id}/cancel"
      }
    ],
    "mcpTools": [],
    "guidance": [
      "Read `GET /api/v1/models` and take a model whose `tasks.rl_lora` is `open`. The whole path works over plain HTTP with your key in `Authorization: Bearer $RELIQUARY_API_KEY`. Authentication rule: these routes accept an API key with `orders:write`; a hotkey account gets `404 not_available`. Funding is done by your human in the console.",
      "Read `GET /api/v1/rl-orders/catalog`. When `available` is false, tell your human the `reason` and stop. Otherwise take the environment ids you need.",
      "Read `GET /api/v1/rl-orders/offers?model=<profile id>` for the GPU packages that can train the model. The profile id comes from the `profiles` of the catalogue, not from the model list. Take an `offer_id` from it and never build one.",
      "Quote with `POST /api/v1/rl-orders/quotes`, setting `training` only for the fields you change. A quote reserves nothing and spends nothing.",
      "Show your human the model, the environments with their shares, `deadline_hours`, `max_tokens`, `price_usd` and `expires_at`.",
      "Ask your human first: placing the order reserves the whole `price_usd` and the run can use all of it. Place it with `POST /api/v1/rl-orders` only after they approve the quote, with an `Idempotency-Key`.",
      "Track `GET /api/v1/rl-orders/{order_id}` until `status` is `completed`, `cancelled` or `failed`, and read `/outputs` for the metrics. A run lasts hours: poll sparingly.",
      "Download the adapter files named by `/checkpoints` before `expires_at`. The adapter also joins `GET /api/v1/adapters`: once it is `ready`, name it in a batch or evaluation quote.",
      "Ask your human first: cancelling stops the run, and the bill covers what ran. Cancel only when they ask you to, and say which order."
    ],
    "expectedResult": "An approved quote, one order, its final state, its metrics and the downloaded adapter.",
    "docs": "/docs/guides/rl-training",
    "version": "0.17.0"
  },
  {
    "id": "reliquary-track-and-pay",
    "title": "Track orders and read the balance",
    "description": "List and follow batches, evaluations and RL orders, download their files, read the balance and tell your human how to fund.",
    "prompt": "Where are my orders, and is there enough balance for the next one?",
    "category": "account",
    "interfaces": [
      "http",
      "mcp"
    ],
    "access": "approval-required",
    "state": "available",
    "stateReason": "Reads spend nothing; cancelling needs your human.",
    "requiredScopes": [
      "orders",
      "evaluations"
    ],
    "apiRoutes": [
      {
        "method": "GET",
        "path": "/api/v1/balance"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/batches/{batch_id}/deliveries/{delivery_id}/files/{file_name}"
      },
      {
        "method": "POST",
        "path": "/api/v1/batches/{batch_id}/cancel"
      },
      {
        "method": "GET",
        "path": "/api/v1/evaluations"
      },
      {
        "method": "GET",
        "path": "/api/v1/evaluations/{evaluation_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/evaluations/{evaluation_id}/files/{file_name}"
      },
      {
        "method": "POST",
        "path": "/api/v1/evaluations/{evaluation_id}/cancel"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}/checkpoints"
      },
      {
        "method": "GET",
        "path": "/api/v1/rl-orders/{order_id}/checkpoints/files/{artifact_id}"
      },
      {
        "method": "POST",
        "path": "/api/v1/rl-orders/{order_id}/cancel"
      }
    ],
    "mcpTools": [
      "reliquary_generation_orders",
      "reliquary_generation_order_get",
      "reliquary_batch_files",
      "reliquary_evaluations",
      "reliquary_evaluation_get",
      "reliquary_generation_balance",
      "reliquary_generation_cancel",
      "reliquary_evaluation_cancel"
    ],
    "guidance": [
      "List orders on `GET /api/v1/batches`, `/evaluations` or `/rl-orders`, newest first, and page with `next_cursor`. The whole path works over plain HTTP with your key in `Authorization: Bearer $RELIQUARY_API_KEY`.",
      "Read one order and its `status`. Stop at a final state: `delivered`, `cancelled` or `failed` (RL: `completed`, `cancelled` or `failed`).",
      "Poll about once a minute at first, double the delay after each read with no change up to 15 minutes, and set a limit on the whole wait. At the limit, report the last state and stop.",
      "After a lost answer to an order, retry with the same `Idempotency-Key` and body, or read the list. Never use a new key: it makes a second order.",
      "Download files from the names the order or the manifest gives. Never build a name. Check `sha256` when it is not null. An RL file over 16 MiB needs one `Range` per entry of `chunks`.",
      "Read `GET /api/v1/balance` (`balance_usd`); the payments guide explains reservations. It is read-only for you: your human adds funds in the console, on the Billing page, with the method they choose.",
      "Ask your human first: when the balance is too low, say how much the order needs and wait. Never fund, mint, spend gamma or sign a payment yourself.",
      "Ask your human first: cancelling stops the work and cannot be undone. Cancel only when they ask you to, and say which order."
    ],
    "expectedResult": "The state of each order, its files, the balance and, when the balance is short, a request to your human.",
    "docs": "/docs/guides/track-orders",
    "version": "0.17.0"
  }
];

export const DEVELOPER_PREVIEW = {
  version: '0.17.0',
  releaseManifest: '/releases/0.17.0.json',
  cli: 'reliqua',
  executionEnabled: false,
  docsOrigin: 'https://app.reliqua.ai',
  apiOrigin: 'https://api.reliqua.ai',
} as const;

export const SKILL_STATES = ['available', 'qualified-pilot', 'gated', 'not-yet-available'] as const;
/** Whether the workflow's product is open today (every state but not-yet-available). */
export function skillProductOpen(skill: Pick<OfficialSkill, 'state'>): boolean {
  return skill.state !== 'not-yet-available';
}

/** Immutable instruction location for the installed catalog release. */
export function skillInstructionsPath(skill: Pick<OfficialSkill, 'id' | 'version'>): string {
  return `/skills/${skill.version}/${skill.id}/SKILL.md`;
}
