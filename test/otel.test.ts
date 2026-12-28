import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fromOtel } from "../src/otel.ts"
import { flatten, parseRunline, summarize } from "../src/language.ts"

const trace = readFileSync(new URL("../examples/otel/travel-agent.otlp.json", import.meta.url), "utf8")

test("converts an OTLP trace to Runline that parses", () => {
  const text = fromOtel(trace)
  const run = parseRunline(text)
  assert.equal(run.title, "Travel planner")
  assert.equal(run.model, "claude-sonnet-5-5")
  // the converted run time stays within 2% of the recorded 9.42s
  assert.ok(Math.abs(summarize(run).wall - 9420) < 9420 * 0.02)
})

test("maps GenAI conventions to kinds, tokens and models", () => {
  const steps = flatten(parseRunline(fromOtel(trace)).steps)
  const kinds = steps.map((s) => s.kind)
  for (const k of ["llm", "parallel", "tool", "retry", "agent", "retrieve", "wait"]) assert.ok(kinds.includes(k as never), k)
  const agent = steps.find((s) => s.kind === "agent")!
  assert.equal(agent.title, "Budget checker")
  assert.equal(agent.model, "claude-haiku-5-5")
  assert.equal(steps.find((s) => s.kind === "llm")!.tokensIn, 2140)
})

test("overlapping siblings become a parallel block, and a failed call followed by the same call a retry", () => {
  const steps = flatten(parseRunline(fromOtel(trace)).steps)
  const weather = steps.find((s) => s.title === "get_weather()")!
  assert.equal(weather.status, "error")
  assert.equal(weather.parent?.kind, "parallel")
  assert.equal(steps.find((s) => s.kind === "retry")?.title, "retry get_weather()")
})

test("options: minimum duration and gaps", () => {
  const noGaps = fromOtel(trace, { minGap: Infinity })
  assert.ok(!noGaps.includes("wait"))
  const big = fromOtel(trace, { minDuration: 1500 })
  assert.ok(!big.includes("Embed the query"))
})

test("accepts a plain array of spans and rejects other JSON", () => {
  const spans = JSON.parse(trace).resourceSpans[0].scopeSpans[0].spans
  assert.ok(parseRunline(fromOtel(spans)))
  assert.throws(() => fromOtel({ hello: 1 }), /Not an OTLP trace/)
})
