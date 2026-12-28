# Runline language spec

Version 0.2. This document is the reference for what a Runline file means. The parser in `src/language.ts` follows it, and the tests in `test/` check it.

## 1. Files

A Runline file is UTF-8 text, usually saved with the `.rl` extension. It describes one run of an AI agent: the steps it took, in order, and what each one cost in time, tokens and money.

## 2. Lines

Each non-empty line is one of:

- a **comment**: its first non-space character is `#`. Comments are ignored.
- the **run line**: starts with `run`. Optional, and only allowed before the first step.
- a **step**: starts with a step kind such as `llm` or `tool`.

Blank lines are ignored. A tab counts as two spaces.

## 3. Words

A line is split into words at spaces, except that:

- `"quoted text"` is one word, and may contain spaces.
- `name(arguments)` is one word: brackets keep everything inside them together, including spaces and quoted text, as in `search("cheap flights to Rome")`.
- a quote inside a word runs to the next quote, as in `model="my model"`.

An unclosed quote or bracket is an error.

## 4. The run line

```
run "Title"  model=NAME  budget=$AMOUNT
```

All parts are optional.

| Part | Meaning |
| --- | --- |
| `"Title"` | The name of the run. Default: `Agent run`. |
| `model=NAME` | The model steps use when neither they nor an agent above them set one. |
| `budget=$AMOUNT` | The most the run should cost. The summary says whether the run stayed within it. |

## 5. Steps

```
KIND  [TITLE]  [SETTINGS...]
```

### 5.1 Kinds

**Work.** These do something and take time.

| Kind | Use it for |
| --- | --- |
| `llm` | A model call. |
| `think` | Planning or reasoning before acting. |
| `tool` | A tool or function call. |
| `retrieve` | A lookup in a search index or vector store. |
| `guard` | A safety, policy or quality check. With `!error` it blocked something. |
| `human` | Waiting for a person, such as an approval. |
| `wait` | Waiting for something that isn't a person: a queue, a rate limit, a timer. |
| `answer` | The final reply. |
| `retry` | A new attempt at the step it is indented under. Must be indented under a step. |

**Blocks.** These hold the steps indented under them.

| Kind | Meaning |
| --- | --- |
| `agent` | A sub-agent. Its steps run inside it, one after another, and use its `model=`. |
| `group` | A named phase or turn. Its steps run inside it, one after another. |
| `parallel` | Its steps all start when it starts. It ends when the last of them ends. |
| `race` | Its steps all start when it starts. It ends when the first of them finishes without failing; the others are cancelled at that moment. |

**Markers.** Moments, not work.

| Kind | Meaning |
| --- | --- |
| `handoff` | Control passes to another agent or a person. Takes no time unless given one. |
| `note` | A label pinned to a moment. Can't have a time or hold steps. |

### 5.2 Titles

The first word after the kind is the title if it is quoted text or a call (`name(...)`). Otherwise the title defaults to:

- `retry` → `retry <title of the step it retries>`
- `parallel` → `in parallel`
- `race` → `race: first to finish wins`
- anything else → the kind's name

### 5.3 Settings

Settings come after the title, in any order.

| Setting | Meaning |
| --- | --- |
| `350ms`, `1.2s`, `2m`, `1h` | How long the step's own work took. |
| `x5` | The step ran 5 times in a row. Time, tokens and cost are multiplied. Not allowed on blocks. |
| `in=1.2k` `out=300` | Tokens in and out. `k` means thousand, `m` means million. |
| `cost=$0.004` | What the step cost, in dollars. |
| `model=NAME` | Which model ran the step (and, on an agent, the steps inside it). |
| `ttft=280ms` | Time to first token, for a streamed model call. |
| `hits=6` | How many results a lookup returned. |
| `cached` | The step was a cache hit. |
| `id=NAME` | A name other steps can wait for with `after=`. Must be unique. |
| `after=NAME,NAME` | Start when these steps have ended, instead of when the step above ends. Each name must be an `id=` on an earlier line. |
| `!error ["why"]` | The step failed. |
| `!timeout ["why"]` | The step ran out of time. |
| `!cancelled ["why"]` | The step was stopped before it finished. |
| `ok` | The step succeeded (the default). |

Anything else is an error.

## 6. Nesting

A step indented further than the step above it belongs to that step. Indentation only needs to be deeper than the parent's, not a fixed amount, but two spaces per level is the convention. A step that is indented less closes every deeper step above it.

Markers can't hold steps.

## 7. When steps run

Runline never asks for start times. It works them out:

1. **Siblings run one after another.** A step starts when the step above it at the same level ends (including that step's children).
2. **Inside `parallel` and `race`,** every child starts when the block starts.
3. **Inside `agent` and `group`,** children run one after another from the block's start. The block ends when its last child ends, or when its own time ends if it was given one and that is later.
4. **Under any other step** (most often a `retry` under a failed step), children run one after another, starting when that step's own work ends.
5. **`after=`** replaces rule 1 or 2: the step starts at the latest end of the steps it names, or at the start of its block if that is later.
6. **A race** ends when its first successful child ends. Children still running at that moment are cancelled and stop there. If every child fails, the race ends with the last of them and counts as failed.

## 8. The critical path

The critical path is the chain of steps that decided how long the run took. Making any step on it faster makes the run faster; making a step off it faster does not.

It is found by walking back from the step that ended last:

- what decided a step's **end**: for a race, its winner; for any other step with children, the child that ended last, if that was after the step's own work.
- what decided a step's **start**: the step it waited for (the one above it, or the `after=` step that ended last), or failing that, the block it sits in.

Every step reached this way is on the critical path.

## 9. Summary

Tools built on Runline should report:

| Figure | Meaning |
| --- | --- |
| Run time | When the last step ended. |
| Work | The sum of every step's own time, leaving out blocks and cancelled steps. When work is more than run time, steps overlapped. |
| Tokens and cost | Sums over all steps, times their repeats. |
| Failures | Steps with `!error` or `!timeout`, not counting guards (a guard that says no did its job) or blocks. |

## 10. Errors

Every error names the line it is on, and says what was expected. A tool should keep showing the last version that parsed while the text has an error.

## 11. Changes

- **0.2**: added `retrieve`, `guard`, `wait`, `group`, `race`, `handoff`, `note`, and the settings `x5`, `ttft=`, `hits=`, `id=`, `after=` and `!cancelled`. The critical path now follows `after=` and climbs out of blocks.
- **0.1**: `llm`, `think`, `tool`, `agent`, `parallel`, `retry`, `human`, `answer`.
