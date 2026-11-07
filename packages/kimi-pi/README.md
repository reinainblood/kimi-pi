# Kimi-Pi

Kimi-Pi is a Kimi-focused Pi distribution with durable resource accounting.
It addresses a recurring Kimi failure mode: a long reasoning response consumes
the full output allowance before the model materializes a required artifact.

## Capabilities

- Tracks estimated or provider-reported output usage throughout every response.
- Persists `.kimi/output-budget.json` as the active response grows.
- Provides the `kimi_resources` tool for status, checkpoints, ledger reads, and
  artifact write planning.
- Persists task progress in `.kimi/resource-ledger.json` using atomic writes.
- Queues a tool-first continuation after a response crosses the configured
  warning threshold and finishes without a tool call.
- Automatically continues the same session after `stopReason: length` and
  asks the model to recover into bounded tool writes.
- Repeats budget and recovery behavior for the entire task.

The ledger stores established facts, decisions, artifact state, tests, remaining
work, and next actions. It explicitly excludes private chain-of-thought.

## Warning timing and reasoning preservation

This extension does **not** deliver a warning into a running generation. During
streaming it records usage and the threshold crossing only. The model receives
the warning after `message_end`. It cannot prevent a single uninterrupted
reasoning response from exhausting the provider's output limit. A clean `length`
stop triggers recovery; provider errors and user cancellations do not.

The extension leaves assistant reasoning blocks intact in the session and in the
context passed to the provider adapter. This does not guarantee wire-level replay:
the current OpenAI Chat Completions adapter drops assistant messages containing
only reasoning, without visible text or tool calls. Provider serialization and
the serving chat template must both preserve reasoning for continuation to work.
The ledger is a progress checkpoint, not a replacement for that reasoning.

For a warning before exhaustion on a self-hosted server, the serving layer needs
to participate. vLLM documents `thinking_token_budget` and a configured
`reasoning_end_str`, which can include a transition phrase before ending reasoning
inside the current generation. That preserves the generated prefix and reserves
remaining output for an answer or tools, but it is a forced transition, not a soft
warning that allows unrestricted further reasoning. A soft warning instead needs
a server-supported insertion or exact unfinished-prefix continuation mechanism.
Neither is implemented by this extension. Verify the deployed engine, parser,
token boundaries, and emitted tool calls before enabling either for Kimi K3.1 Pro.

Reference: [vLLM thinking budget control](https://docs.vllm.ai/en/latest/features/reasoning_outputs/#thinking-budget-control).

## Verification

From the repository root, hydrate dependencies and model metadata, then run:

```bash
npm install --ignore-scripts
npm run hydrate:model-data
npm --prefix packages/schema run build
npm run check
npm run test --workspace=@reinainblood/kimi-pi
```

The offline faux-provider tests cover checkpoints, write planning, clean length
recovery, repeated recovery, prompt injection, reasoning retention in session and
adapter-input context, warning timing, and cancellation/error handling. They do
not establish behavior of a live Kimi server or its chat template.

## Run

From this repository:

```bash
node packages/kimi-pi/bin/kimi-pi.js --provider <provider> --model <model>
```

As a Pi package:

```bash
pi -e git:github.com/reinainblood/kimi-pi@<commit>
```

The extension defaults to a 131,072-token response cap, a 90,000-token warning
threshold, and 32,768-token maximum artifact chunks. A provider wrapper can set
different values through `createKimiResourceLedger()` when required.

The defaults can also be overridden per process with
`KIMI_OUTPUT_CAP_TOKENS`, `KIMI_OUTPUT_WARNING_TOKENS`,
`KIMI_MAX_ARTIFACT_CHUNK_TOKENS`, and `KIMI_RESOURCE_LEDGER_DIR`. The warning
threshold must remain below the output cap.

The `kimi-pi` executable delegates to the installed `pi` binary and attaches
the resource-ledger extension before all user arguments. Set
`KIMI_PI_BASE_COMMAND` only when Pi has a nonstandard executable path.

## Resource tool

`kimi_resources` supports:

- `status`: response, context and ledger state.
- `checkpoint`: atomically record concise task progress and the next tool action.
- `plan_write`: estimate output cost and split a large artifact into bounded
  tool calls.
- `read`: retrieve the durable ledger.
