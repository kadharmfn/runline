/**
 * Runline: a small text language for AI agent runs.
 * Spec and source: https://github.com/kadharmfn/runline
 *
 *   run "Title"  model=opus budget=$0.50
 *   llm    "Plan the answer"   1.1s  in=2k out=300  ttft=280ms
 *   parallel
 *     tool search("query")      1.2s
 *     tool fetch(page)          3.0s  !timeout "took too long"
 *       retry                   0.8s
 *   agent  "Sub-agent"          model=haiku
 *     retrieve docs("refunds")  0.3s  hits=6
 *   answer "Done"               0.2s
 *
 * You write what happened, in order, with indentation for nesting. Start
 * times are never written: they're worked out from the structure (and from
 * after= when a step waits for specific earlier steps), so the text stays
 * easy to write by hand or to emit from an agent framework.
 */

/** The version of the Runline language. The package has its own version. */
export const VERSION = "0.2.0"

/** Steps that do work of their own and take time. */
export const WORK = ["llm", "think", "tool", "retrieve", "guard", "human", "wait", "answer", "retry"] as const
/** Steps that hold other steps. */
export const BLOCKS = ["agent", "group", "parallel", "race"] as const
/** Moments on the timeline. */
export const MARKERS = ["handoff", "note"] as const
export const KINDS = [...WORK, ...BLOCKS, ...MARKERS] as const

export type Kind = (typeof KINDS)[number]
export type StepStatus = "ok" | "error" | "timeout" | "cancelled"

export interface Step {
  kind: Kind
  title: string
  line: number
  depth: number
  id?: string
  after: string[]
  /** The step's own time in ms, for one repeat. */
  duration?: number
  repeat: number
  tokensIn?: number
  tokensOut?: number
  cost?: number
  model?: string
  ttft?: number
  hits?: number
  cached: boolean
  status: StepStatus
  message?: string
  children: Step[]
  parent?: Step
  // Worked out by layout().
  start: number
  /** End of the step's own work. */
  ownEnd: number
  /** End of the step including its children (retries, sub-steps). */
  end: number
  critical: boolean
  /** For a race: the child that finished first. */
  winner?: Step
  /** The step whose end this step waited for. */
  startCause?: Step
}

export interface Run {
  title: string
  model?: string
  budget?: number
  steps: Step[]
}

export class RunlineError extends Error {
  /** The line the problem is on, counted from 1. */
  line: number
  constructor(line: number, message: string) {
    super(`Line ${line}: ${message}`)
    this.name = "RunlineError"
    this.line = line
  }
}

export const isBlock = (kind: Kind) => (BLOCKS as readonly string[]).includes(kind)
export const isMarker = (kind: Kind) => (MARKERS as readonly string[]).includes(kind)
export const together = (kind: Kind) => kind === "parallel" || kind === "race"

function parseNumber(text: string) {
  const match = text.match(/^(\d+(?:\.\d+)?)([kKmM]?)$/)
  if (!match) return undefined
  const scale = { "": 1, k: 1e3, K: 1e3, m: 1e6, M: 1e6 }[match[2]]!
  return Number(match[1]) * scale
}

export function parseDuration(text: string) {
  const match = text.match(/^(\d+(?:\.\d+)?)(ms|s|m|h)$/)
  if (!match) return undefined
  return Number(match[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[match[2] as "ms" | "s" | "m" | "h"]
}

/** Splits a line into words, keeping "quoted text" and name(arguments) together. */
export function tokenize(text: string, line: number) {
  const tokens: string[] = []
  let i = 0
  while (i < text.length) {
    if (text[i] === " " || text[i] === "\t") {
      i++
      continue
    }
    let j = i
    if (text[i] === '"') {
      j = text.indexOf('"', i + 1)
      if (j < 0) throw new RunlineError(line, "a quote is never closed")
      tokens.push(text.slice(i, j + 1))
      i = j + 1
      continue
    }
    let depth = 0
    while (j < text.length && (depth > 0 || (text[j] !== " " && text[j] !== "\t"))) {
      if (text[j] === "(") depth++
      if (text[j] === ")") depth--
      if (text[j] === '"') {
        // quotes inside a word: search("a b") or model="name with spaces"
        const close = text.indexOf('"', j + 1)
        if (close < 0) throw new RunlineError(line, "a quote is never closed")
        j = close
      }
      j++
    }
    if (depth > 0) throw new RunlineError(line, "a bracket is never closed")
    tokens.push(text.slice(i, j))
    i = j
  }
  return tokens
}

const unquote = (token: string) => (token.startsWith('"') && token.endsWith('"') ? token.slice(1, -1) : token)
const STATUS: Record<string, StepStatus> = { "!error": "error", "!timeout": "timeout", "!cancelled": "cancelled" }

export function parseRunline(source: string): Run {
  const run: Run = { title: "Agent run", steps: [] }
  const stack: { indent: number; step: Step }[] = []
  const ids = new Map<string, Step>()
  let sawStep = false

  source.split("\n").forEach((raw, index) => {
    const line = index + 1
    const expanded = raw.replace(/\t/g, "  ")
    const text = expanded.trim()
    if (!text || text.startsWith("#")) return
    const indent = expanded.length - expanded.trimStart().length
    const tokens = tokenize(text, line)
    const word = tokens.shift()!

    if (word === "run") {
      if (sawStep) throw new RunlineError(line, "run goes on the first line, before any step")
      if (tokens[0]?.startsWith('"')) run.title = unquote(tokens.shift()!)
      for (const token of tokens) {
        const [key, value] = token.split("=")
        if (key === "model" && value) run.model = unquote(value)
        else if (key === "budget" && value?.startsWith("$") && !Number.isNaN(Number(value.slice(1)))) run.budget = Number(value.slice(1))
        else throw new RunlineError(line, `run doesn't understand "${token}". Use model=… or budget=$…`)
      }
      return
    }

    if (!(KINDS as readonly string[]).includes(word)) {
      throw new RunlineError(line, `"${word}" isn't a step. Use one of: ${KINDS.join(", ")}`)
    }
    const kind = word as Kind
    sawStep = true

    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop()
    const parent = stack.at(-1)?.step
    if (parent && isMarker(parent.kind)) throw new RunlineError(line, `a ${parent.kind} can't hold steps; indent less`)
    if (kind === "retry" && !parent) throw new RunlineError(line, "retry goes indented under the step it retries")

    let title = ""
    if (tokens[0] && (tokens[0].startsWith('"') || /^[A-Za-z_][\w.:-]*\(/.test(tokens[0]))) title = unquote(tokens.shift()!)
    if (kind === "retry" && !title) title = `retry ${parent!.title}`
    if (kind === "parallel" && !title) title = "in parallel"
    if (kind === "race" && !title) title = "race: first to finish wins"

    const step: Step = {
      kind,
      title,
      line,
      depth: stack.length,
      after: [],
      repeat: 1,
      cached: false,
      status: "ok",
      children: [],
      parent,
      start: 0,
      ownEnd: 0,
      end: 0,
      critical: false,
    }

    for (let t = 0; t < tokens.length; t++) {
      const token = tokens[t]
      const duration = parseDuration(token)
      if (duration !== undefined) {
        if (kind === "note") throw new RunlineError(line, "a note marks a moment, so it has no time")
        step.duration = duration
      } else if (/^x\d+$/.test(token)) {
        step.repeat = Number(token.slice(1))
        if (step.repeat < 1) throw new RunlineError(line, "repeat at least once, like x2")
        if (isBlock(kind)) throw new RunlineError(line, `x${step.repeat} repeats one step; write the steps of a ${kind} out instead`)
      } else if (token === "cached") step.cached = true
      else if (token === "ok") step.status = "ok"
      else if (token in STATUS) {
        step.status = STATUS[token]
        if (tokens[t + 1]?.startsWith('"')) step.message = unquote(tokens[++t])
      } else if (token.includes("=")) {
        const eq = token.indexOf("=")
        const key = token.slice(0, eq)
        const value = token.slice(eq + 1)
        if (key === "in" || key === "out" || key === "hits") {
          const n = parseNumber(value)
          if (n === undefined) throw new RunlineError(line, `${key}= needs a number, like ${key}=${key === "hits" ? "5" : "1.2k"}`)
          if (key === "in") step.tokensIn = n
          else if (key === "out") step.tokensOut = n
          else step.hits = n
        } else if (key === "cost") {
          if (!value.startsWith("$") || Number.isNaN(Number(value.slice(1)))) throw new RunlineError(line, "cost= needs dollars, like cost=$0.004")
          step.cost = Number(value.slice(1))
        } else if (key === "model") step.model = unquote(value)
        else if (key === "ttft") {
          const d = parseDuration(value)
          if (d === undefined) throw new RunlineError(line, "ttft= needs a time, like ttft=300ms")
          step.ttft = d
        } else if (key === "id") {
          if (!/^[A-Za-z_][\w-]*$/.test(value)) throw new RunlineError(line, "id= needs a simple name, like id=search")
          if (ids.has(value)) throw new RunlineError(line, `id=${value} is already used on line ${ids.get(value)!.line}`)
          step.id = value
        } else if (key === "after") {
          step.after = value.split(",").filter(Boolean)
          for (const name of step.after) {
            if (!ids.has(name)) throw new RunlineError(line, `after=${name}: no step above this line has id=${name}`)
          }
        } else throw new RunlineError(line, `unknown setting "${key}". Use in=, out=, cost=$, model=, ttft=, hits=, id= or after=`)
      } else if (token.startsWith('"') && !title) step.title = unquote(token)
      else throw new RunlineError(line, `didn't understand "${token}"`)
    }
    if (!step.title) step.title = kind
    if (step.id) ids.set(step.id, step)

    if (parent) parent.children.push(step)
    else run.steps.push(step)
    stack.push({ indent, step })
  })

  if (!run.steps.length) throw new RunlineError(1, 'add at least one step, like: llm "Plan" 1s')
  layout(run, ids)
  return run
}

/**
 * Works out when every step ran.
 *  - Siblings run one after another.
 *  - Children of parallel and race start together.
 *  - Children of agent and group run inside them, one after another.
 *  - Other children (like a retry) follow the step's own work.
 *  - after=a,b makes a step start when steps a and b have ended instead.
 */
function place(steps: Step[], from: number, inTogether: boolean, byId: Map<string, Step>) {
  let cursor = from
  let previous: Step | undefined
  let last = from
  for (const step of steps) {
    step.start = inTogether ? from : cursor
    step.startCause = inTogether ? undefined : previous
    if (step.after.length) {
      step.start = from
      step.startCause = undefined
      for (const name of step.after) {
        const dep = byId.get(name)!
        if (dep.end >= step.start) {
          step.start = dep.end
          step.startCause = dep
        }
      }
    }
    const own = (step.duration ?? 0) * step.repeat
    if (together(step.kind)) {
      step.ownEnd = step.start
      step.end = step.children.length ? place(step.children, step.start, true, byId) : step.start
      if (step.kind === "race" && step.children.length) settleRace(step)
    } else if (step.kind === "agent" || step.kind === "group") {
      const inner = step.children.length ? place(step.children, step.start, false, byId) : step.start
      step.ownEnd = step.start + own
      step.end = Math.max(step.ownEnd, inner)
    } else {
      step.ownEnd = step.start + own
      step.end = step.children.length ? place(step.children, step.ownEnd, false, byId) : step.ownEnd
    }
    cursor = step.end
    previous = step
    last = Math.max(last, step.end)
  }
  return last
}

/** The first child to finish well wins the race; the rest are cancelled when it does. */
function settleRace(race: Step) {
  const finished = race.children.filter((c) => c.status === "ok")
  const pool = finished.length ? finished : race.children
  const winner = pool.reduce((a, b) => (b.end < a.end ? b : a))
  race.winner = winner
  race.end = finished.length ? winner.end : Math.max(...race.children.map((c) => c.end))
  if (!finished.length) race.status = "error"
  for (const child of race.children) {
    if (child === winner || child.end <= race.end) continue
    if (child.status === "ok") child.status = "cancelled"
    clip(child, race.end)
  }
}

function clip(step: Step, at: number) {
  step.ownEnd = Math.min(step.ownEnd, at)
  step.end = Math.min(step.end, at)
  for (const child of step.children) {
    if (child.start >= at) {
      child.start = child.ownEnd = child.end = at
      if (child.status === "ok") child.status = "cancelled"
    } else clip(child, at)
  }
}

/**
 * The critical path: the chain of steps that decided how long the run took.
 * markEnd follows what decided a step's end (its slowest child, or a race's
 * winner); markStart follows what decided its start (the step it waited for,
 * or the block it sits in).
 */
function markCritical(last: Step) {
  const ended = new Set<Step>()
  const started = new Set<Step>()
  const markStart = (step: Step) => {
    if (started.has(step)) return
    started.add(step)
    step.critical = true
    if (step.startCause) markEnd(step.startCause)
    else if (step.parent) markStart(step.parent)
  }
  const markEnd = (step: Step) => {
    if (ended.has(step)) return
    ended.add(step)
    markStart(step)
    if (!step.children.length) return
    if (step.kind === "race" && step.winner) return markEnd(step.winner)
    const lastChild = step.children.reduce((a, b) => (b.end >= a.end ? b : a))
    if (lastChild.end >= step.ownEnd && lastChild.end > step.start) markEnd(lastChild)
  }
  markEnd(last)
}

function layout(run: Run, byId: Map<string, Step>) {
  place(run.steps, 0, false, byId)
  const finish = Math.max(...run.steps.map((s) => s.end))
  markCritical([...run.steps].reverse().find((s) => s.end === finish)!)
}

export function flatten(steps: Step[]): Step[] {
  return steps.flatMap((step) => [step, ...flatten(step.children)])
}

/** A step's own work, in ms (block spans aren't work of their own). */
export const ownTime = (step: Step) => (together(step.kind) ? 0 : step.ownEnd - step.start)

/** The model that ran a step: its own, its nearest agent's, or the run's. */
export function modelOf(step: Step, run: Run) {
  for (let s: Step | undefined = step; s; s = s.parent) if (s.model) return s.model
  return run.model
}

export interface Summary {
  wall: number
  work: number
  tokensIn: number
  tokensOut: number
  cost: number
  steps: number
  failures: number
  insights: { tone: "good" | "warn" | "bad" | "info"; text: string }[]
}

export function formatMs(ms: number) {
  if (ms >= 3600000) return `${Math.floor(ms / 3600000)}h ${Math.round((ms % 3600000) / 60000)}m`
  if (ms >= 60000) return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)}s`
  return `${Math.round(ms)}ms`
}

export function formatTokens(n: number) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n)
}

export function summarize(run: Run): Summary {
  const all = flatten(run.steps)
  const wall = Math.max(...run.steps.map((step) => step.end))
  const work = all.reduce((sum, step) => sum + (isBlock(step.kind) || step.status === "cancelled" ? 0 : ownTime(step)), 0)
  const sum = (pick: (s: Step) => number | undefined) => all.reduce((total, s) => total + (pick(s) ?? 0) * s.repeat, 0)
  const tokensIn = sum((s) => s.tokensIn)
  const tokensOut = sum((s) => s.tokensOut)
  const cost = sum((s) => s.cost)
  // A guard that says no did its job, so it is reported on its own, not as a failure.
  const failed = all.filter((step) => (step.status === "error" || step.status === "timeout") && step.kind !== "guard" && !isBlock(step.kind))
  const cancelled = all.filter((step) => step.status === "cancelled")
  const insights: Summary["insights"] = []
  const pct = (part: number) => Math.round((part / wall) * 100)

  const critical = all.filter((step) => step.critical && !isBlock(step.kind) && !isMarker(step.kind))
  const slowest = critical.reduce<Step | undefined>((a, b) => (!a || ownTime(b) > ownTime(a) ? b : a), undefined)
  if (slowest && wall > 0) {
    insights.push({ tone: "info", text: `Slowest step on the critical path: ${slowest.title}, ${formatMs(ownTime(slowest))} (${pct(ownTime(slowest))}% of the run).` })
  }
  if (work - wall > 50) {
    insights.push({ tone: "good", text: `Running steps at the same time saved ${formatMs(work - wall)}: the steps add up to ${formatMs(work)}, the run took ${formatMs(wall)}.` })
  }
  const lost = failed.filter((step) => step.critical).reduce((total, step) => total + ownTime(step), 0)
  if (failed.length) {
    const retries = all.filter((step) => step.kind === "retry").length
    insights.push({
      tone: "bad",
      text: `${failed.length} ${failed.length === 1 ? "step" : "steps"} failed${retries ? ` and ${retries} ${retries === 1 ? "retry" : "retries"} ran` : ""}${lost ? `; failures on the critical path cost ${formatMs(lost)}` : ""}.`,
    })
  }
  for (const race of all.filter((s) => s.kind === "race" && s.winner && s.status === "ok")) {
    const losers = race.children.filter((c) => c.status === "cancelled").length
    insights.push({ tone: "good", text: `${race.winner!.title} won the race${losers ? `; ${losers} slower ${losers === 1 ? "try was" : "tries were"} cancelled` : ""}.` })
  }
  if (cancelled.length && !all.some((s) => s.kind === "race")) insights.push({ tone: "warn", text: `${cancelled.length} ${cancelled.length === 1 ? "step was" : "steps were"} cancelled.` })
  const blocked = all.filter((s) => s.kind === "guard" && s.status === "error")
  if (blocked.length) insights.push({ tone: "warn", text: `A guard stopped ${blocked.length === 1 ? "something" : `${blocked.length} things`}: ${blocked.map((s) => s.message ?? s.title).join(", ")}.` })
  const waits = all.filter((step) => (step.kind === "human" || step.kind === "wait") && step.critical).reduce((total, step) => total + ownTime(step), 0)
  if (waits && wall) insights.push({ tone: "info", text: `Waiting (for people, queues or rate limits) took ${formatMs(waits)}, ${pct(waits)}% of the run.` })
  const ttfts = all.filter((s) => s.ttft !== undefined)
  if (ttfts.length) {
    const avg = ttfts.reduce((total, s) => total + s.ttft!, 0) / ttfts.length
    insights.push({ tone: "info", text: `Time to first token: ${formatMs(avg)} on average over ${ttfts.length} model ${ttfts.length === 1 ? "call" : "calls"}.` })
  }
  const handoffs = all.filter((s) => s.kind === "handoff")
  if (handoffs.length) insights.push({ tone: "info", text: `Handed off ${handoffs.length} ${handoffs.length === 1 ? "time" : "times"}: ${handoffs.map((s) => s.title).join(", then ")}.` })
  const cached = all.filter((step) => step.cached).length
  if (cached) insights.push({ tone: "good", text: `${cached} ${cached === 1 ? "step was a cache hit" : "steps were cache hits"}.` })
  if (cost > 0) {
    const byModel = new Map<string, number>()
    for (const s of all) {
      if (!s.cost) continue
      const name = modelOf(s, run) ?? "unnamed model"
      byModel.set(name, (byModel.get(name) ?? 0) + s.cost * s.repeat)
    }
    if (byModel.size > 1) {
      const [top, spent] = [...byModel].sort((a, b) => b[1] - a[1])[0]
      insights.push({ tone: "info", text: `${top} cost the most: $${spent.toFixed(3)}, ${Math.round((spent / cost) * 100)}% of the total.` })
    }
  }
  if (run.budget !== undefined && cost > 0) {
    insights.push(
      cost > run.budget
        ? { tone: "bad", text: `Over budget: $${cost.toFixed(3)} against $${run.budget.toFixed(2)}.` }
        : { tone: "good", text: `Within budget: $${cost.toFixed(3)} of $${run.budget.toFixed(2)}.` },
    )
  }

  return { wall, work, tokensIn, tokensOut, cost, steps: all.length, failures: failed.length, insights }
}
