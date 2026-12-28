# Runline

**A small text language for AI agent runs.** Write down what an agent did, one step per line. Runline works out when each step ran and draws the run as a timeline, with the critical path, tokens, cost and the moments that went wrong.

![A Runline diagram of a support agent](examples/support-agent.svg)

```
run "Customer asks for a refund"  model=sonnet  budget=$0.05

guard    "Check the message for PII"        120ms
llm      "Work out what they want"           0.9s  in=1.8k out=120  ttft=310ms  cost=$0.006
parallel
  retrieve docs("refund policy")            0.3s  hits=6  id=policy
  tool     lookup_order(48213)               0.6s  id=order
llm      "Draft the reply"                   1.8s  in=4.2k out=380  cost=$0.016  after=policy,order
guard    "Reply mentions a card number"      90ms  !error "blocked: card digits"
llm      "Redraft without card details"      1.2s  in=4.6k out=360  cost=$0.015
handoff  "to Billing agent"
agent    "Billing agent"  model=haiku
  tool   issue_refund(48213)                 1.4s
  wait   "Payment provider rate limit"       2s
  tool   issue_refund(48213)                 0.9s
answer   "Refund of $42 is on its way"       0.2s
```

**Try it in your browser:** [kadhar.dev/tools/agent-trace](https://kadhar.dev/tools/agent-trace), with examples, a live editor and a one-minute guide.

## Why

An agent run is mostly about three things: how long each step took, what ran at the same time, and what it cost. Sequence diagrams show who talks to whom but none of those. Tracing tools show all three, but only for runs they recorded from your code.

Runline is the missing middle: something you can **write**. Sketch a run before you build it, explain one in a design doc or a pull request, or boil a recorded trace down to something short enough to read and share. You never write start times; Runline works them out from the order and the nesting, so a run is as quick to write as a list.

## Install

```sh
npm install github:kadharmfn/runline
```

Needs Node 22.18 or later. No runtime dependencies.

## Use it

### From the command line

```sh
npx runline run.rl                 # writes run.svg
npx runline run.rl -o trace.svg    # pick the file name
npx runline run.rl --summary       # run time, tokens, cost and what to look at
npx runline run.rl --dark --width 1200
cat run.rl | npx runline - --stdout > trace.svg
```

A mistake stops with the line it is on:

```
run.rl: Line 6: after=polcy: no step above this line has id=polcy
  6 | llm "Draft the reply" 1.8s after=polcy,order
```

### From code

```ts
import { parseRunline, summarize, renderSvg } from "@kadhar/runline"

const run = parseRunline(source)      // throws RunlineError with .line on mistakes
const svg = renderSvg(run, { width: 1000, theme: "dark" })
const { wall, cost, insights } = summarize(run)
```

`parseRunline` gives you every step with its worked-out `start`, `end` and whether it is on the critical path, so you can draw it your own way. `renderSvg` returns a standalone SVG string and needs no DOM.

## The language in one minute

Each line is a step: **what kind it was, a name, then how long it took.** Indent a step to put it inside the one above. Steps run one after another unless a block or `after=` says otherwise.

| Steps that do work | |
| --- | --- |
| `llm` | A model call |
| `think` | Planning before acting |
| `tool` | A tool call, like `search("query")` |
| `retrieve` | A search index or vector store lookup |
| `guard` | A safety or quality check (`!error` = it blocked something) |
| `human` | Waiting for a person |
| `wait` | Waiting for a queue, rate limit or timer |
| `answer` | The final reply |
| `retry` | Indented under a failed step; runs right after it |

| Steps that hold steps | |
| --- | --- |
| `parallel` | Everything inside starts together; ends with the slowest |
| `race` | Everything inside starts together; the first to finish wins and the rest are cancelled |
| `agent` | A sub-agent; its steps run inside it and use its `model=` |
| `group` | A named phase or turn |

| Moments | |
| --- | --- |
| `handoff` | Control passes to another agent or a person |
| `note` | A label pinned to the timeline |

| After a step | |
| --- | --- |
| `1.2s` `350ms` `2m` | How long it took |
| `x5` | It ran 5 times in a row |
| `in=1.2k out=300` | Tokens in and out |
| `cost=$0.004` | What it cost |
| `model=haiku` | Which model ran it |
| `ttft=280ms` | Time to first token |
| `hits=6` | Results from a lookup |
| `cached` | A cache hit |
| `id=a` `after=a,b` | Start when steps `a` and `b` have ended |
| `!error "why"` `!timeout` `!cancelled` | It didn't go to plan |

The first line can name the run: `run "Title" model=sonnet budget=$0.25`. Lines starting with `#` are comments.

The full rules, including exactly how start times and the critical path are worked out, are in **[SPEC.md](SPEC.md)**.

## Reading the diagram

- **Solid bars are the critical path**: the steps that decided how long the run took. Faded bars ran alongside and didn't slow it down, so making them faster wouldn't help.
- **Red hatching** is a failure. **Grey hatching** is a step cancelled because another one won a race.
- A **tick inside a model call** is when the first token arrived. **Dividers inside a bar** are repeats.
- **Arrows** are `after=` dependencies. A solid arrow held the step back; a faint one didn't.

## Examples

| | |
| --- | --- |
| [research.rl](examples/research.rl) | Parallel fetches with a timeout and a retry |
| [coding-agent.rl](examples/coding-agent.rl) | A coding agent fixes a failing test, with a human approval |
| [sub-agents.rl](examples/sub-agents.rl) | A planner with two sub-agents working in parallel |
| [support-agent.rl](examples/support-agent.rl) | Guardrails, retrieval, a handoff and a rate limit |
| [hedged-calls.rl](examples/hedged-calls.rl) | A race between two models, polling and dependencies |

![Hedged calls example](examples/hedged-calls.svg)

## Developing

```sh
npm install
npm test          # node's built-in test runner, no build step
npm run typecheck
npm run examples  # redraws examples/*.svg
npm run build     # compiles to dist/
```

Issues and pull requests are welcome. If you want to change the language itself, please open an issue first so we can talk about it; every change needs a line in SPEC.md and a test.

## Licence

MIT. See [LICENSE](LICENSE).
