---
name: runline
description: Write, draw and explain AI agent runs with Runline, a small text language that turns one-step-per-line text into a timeline with the critical path, tokens, cost and failures. Use when someone wants to diagram, sketch, explain, compare or estimate an agent or LLM pipeline run (where time went, what ran in parallel, why it was slow or expensive), turn an OpenTelemetry or GenAI trace into something readable, or put an agent run in a PR, design doc or postmortem. Also use for any .rl file.
---

# Runline

Runline describes one run of an AI agent as text. You write the steps in order with how long each took; Runline works out every start time, draws the timeline and finds the **critical path**: the steps that decided the run time. Spec: https://github.com/kadharmfn/runline/blob/main/SPEC.md. Online editor: https://kadhar.dev/tools/agent-trace

## Workflow

1. **Get the facts.** Use real data when there is any: a trace export, logs, timings in the code or what the user said. Convert OpenTelemetry traces instead of retyping them (see below). When sketching a run that doesn't exist yet, say the numbers are estimates and pick plausible ones (a model call is usually 0.5 to 5s, a tool call 50ms to 3s).
2. **Write the `.rl` file** using the language below. Keep it short: 5 to 20 steps. Merge spans nobody needs to see, and name steps for what they did ("Search flights"), not how ("POST /v2/search").
3. **Check and draw it** with the command line tool:
   ```sh
   npx -y github:kadharmfn/runline#v0.2.1 run.rl --summary   # errors name the line; prints run time, cost, insights
   npx -y github:kadharmfn/runline#v0.2.1 run.rl             # writes run.svg
   ```
   If it reports an error, fix that line and run it again. Without a shell, check the text against the rules below and give the user the editor link.
4. **Explain the run**, leading with the critical path: what decided the run time, what would make it faster, and what wouldn't (steps off the path). Use the insights from `--summary`. Don't claim savings the diagram doesn't show.

## The language

One step per line: **kind, name, then settings.** Indent two spaces to put a step inside the one above. `#` starts a comment.

```
run "Answer a research question"  model=sonnet  budget=$0.10

think    "Plan the searches"        0.8s
parallel
  tool   search("papers")           1.2s
  tool   search("news")             2.6s  !timeout "no reply"
    retry                           1.1s
  retrieve docs("notes")            0.4s  hits=6
llm      "Write the answer"         2.1s  in=4k out=600  ttft=300ms  cost=$0.02
answer   "Reply"                    0.2s
```

**Kinds that do work:** `llm` model call · `think` planning · `tool` tool call · `retrieve` index or vector lookup · `guard` safety or quality check (`!error` on a guard means it blocked something) · `human` waiting for a person · `wait` queue, rate limit or timer · `answer` final reply · `retry` must be indented under the step it retries.

**Kinds that hold steps:** `parallel` children start together, ends with the slowest · `race` children start together, the first to finish without failing wins and the rest are cancelled · `agent` sub-agent, children run in order and use its `model=` · `group` a named phase or turn.

**Moments:** `handoff` control passes to another agent or person · `note` a label on the timeline (no time, no children).

**Names:** `"quoted text"` or a call like `search("query")`. Optional: blocks get a default.

**Settings, in any order:**

| Setting | Meaning |
| --- | --- |
| `350ms` `1.2s` `2m` | how long the step's own work took |
| `x6` | repeated 6 times in a row (polling); multiplies time, tokens, cost |
| `in=1.2k` `out=300` | tokens in and out (`k`, `m` allowed) |
| `cost=$0.004` | dollars |
| `model=haiku` | model; inherited from the run line or the agent above |
| `ttft=280ms` | time to first token |
| `hits=6` | results from a lookup |
| `cached` | cache hit |
| `id=a` then `after=a,b` | start when steps a and b have ended, instead of after the step above |
| `!error "why"` `!timeout` `!cancelled` | it didn't go to plan |

## Rules that trip people up

- **Never write start times.** Order, nesting and `after=` decide them. Siblings run one after another.
- `retry`, and any step indented under a work step, starts when that step's own work ends.
- An `agent` or `group` given a time lasts at least that long; otherwise it lasts as long as its children.
- `after=` names must be `id=`s on earlier lines, and ids must be unique.
- `x6` isn't allowed on blocks. `note` takes no time and holds no steps.
- `run` can only be the first line.

## From a recorded trace

OpenTelemetry traces (OTLP JSON, including GenAI semantic conventions from most agent frameworks, Langfuse, Phoenix and Logfire exports) convert directly:

```sh
npx -y github:kadharmfn/runline#v0.2.1 convert trace.json -o run.rl --min 5ms
```

Overlapping spans become `parallel`, spans with children become `agent` or `group`, a failed call followed by the same call becomes a `retry`, and untraced time becomes `wait "untraced"`. Then tidy the result: rename steps, drop noise, add `cost=` if you know prices.

## Reading a diagram for the user

- Solid bars are the critical path; faded bars ran alongside and didn't slow the run.
- Red hatching failed; grey hatching was cancelled by a race.
- A tick inside a model call is the first token; dividers inside a bar are repeats.
- Arrows are `after=` dependencies; the solid one is the one that held the step back.

See `examples.md` in this folder for complete runs: a coding agent, sub-agents, a support agent with guardrails and a handoff, and hedged calls with dependencies.
