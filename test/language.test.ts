import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { flatten, parseRunline, RunlineError, summarize, type Step } from "../src/language.ts"
import { renderSvg } from "../src/svg.ts"

const step = (src: string, title: string) => flatten(parseRunline(src).steps).find((s) => s.title === title) as Step
const times = (s: Step) => [s.start, s.ownEnd, s.end]

test("siblings run one after another", () => {
  const src = 'llm "a" 1s\ntool b() 500ms\nanswer "c" 200ms'
  assert.deepEqual(times(step(src, "a")), [0, 1000, 1000])
  assert.deepEqual(times(step(src, "b()")), [1000, 1500, 1500])
  assert.deepEqual(times(step(src, "c")), [1500, 1700, 1700])
})

test("parallel children start together and the block ends with the slowest", () => {
  const src = 'llm "plan" 1s\nparallel\n  tool a() 1s\n  tool b() 3s\nanswer "done" 1s'
  assert.equal(step(src, "a()").start, 1000)
  assert.equal(step(src, "b()").start, 1000)
  assert.equal(step(src, "in parallel").end, 4000)
  assert.equal(step(src, "done").start, 4000)
  assert.equal(step(src, "a()").critical, false)
  assert.equal(step(src, "b()").critical, true)
})

test("a retry follows the failed step's own work", () => {
  const src = 'tool fetch(x) 3s !timeout "slow"\n  retry 1s\nanswer "ok" 1s'
  const failed = step(src, "fetch(x)")
  assert.equal(failed.status, "timeout")
  assert.equal(failed.message, "slow")
  assert.deepEqual(times(step(src, "retry fetch(x)")), [3000, 4000, 4000])
  assert.equal(step(src, "ok").start, 4000)
})

test("agent and group children run inside them", () => {
  const src = 'agent "helper" model=haiku\n  tool a() 1s\n  tool b() 2s\ngroup "check"\n  guard "g" 500ms'
  assert.deepEqual(times(step(src, "helper")), [0, 0, 3000])
  assert.equal(step(src, "b()").start, 1000)
  assert.equal(step(src, "check").start, 3000)
  assert.equal(step(src, "g").end, 3500)
})

test("race: the first to finish wins and the rest are cancelled", () => {
  const src = 'race\n  llm "slow" 5s\n  llm "fast" 2s\nanswer "a" 1s'
  const race = step(src, "race: first to finish wins")
  assert.equal(race.end, 2000)
  assert.equal(race.winner?.title, "fast")
  assert.equal(step(src, "slow").status, "cancelled")
  assert.equal(step(src, "slow").ownEnd, 2000)
  assert.equal(step(src, "a").start, 2000)
})

test("race: a failed finisher can't win", () => {
  const src = 'race\n  llm "broken" 1s !error\n  llm "ok" 3s'
  assert.equal(step(src, "race: first to finish wins").winner?.title, "ok")
  assert.equal(step(src, "race: first to finish wins").end, 3000)
})

test("after= waits for named steps and drives the critical path", () => {
  const src = [
    'tool user() 1s id=user',
    'tool cart() 3s id=cart after=user',
    'tool promo() 1s id=promo after=user',
    'llm "price" 1s after=cart,promo',
  ].join("\n")
  assert.equal(step(src, "promo()").start, 1000)
  assert.equal(step(src, "price").start, 4000)
  assert.equal(step(src, "cart()").critical, true)
  assert.equal(step(src, "promo()").critical, false)
  assert.equal(step(src, "user()").critical, true)
})

test("critical path climbs out of a block to what came before it", () => {
  const src = 'llm "first" 1s\nparallel\n  tool a() 1s id=a\n  tool b() 2s\nllm "uses a" 1s after=a'
  assert.equal(step(src, "uses a").start, 3000 - 1000)
  assert.equal(step(src, "first").critical, true)
})

test("repeats multiply time, tokens and cost", () => {
  const run = parseRunline("tool poll(job) 500ms x4 cost=$0.01 in=100")
  const s = summarize(run)
  assert.equal(s.wall, 2000)
  assert.equal(s.tokensIn, 400)
  assert.ok(Math.abs(s.cost - 0.04) < 1e-9)
})

test("markers take no time", () => {
  const src = 'llm "a" 1s\nhandoff "to billing"\nnote "here"\nanswer "b" 1s'
  assert.equal(step(src, "to billing").end, 1000)
  assert.equal(step(src, "here").start, 1000)
  assert.equal(step(src, "b").start, 1000)
})

test("run line sets title, model and budget; models are inherited", () => {
  const run = parseRunline('run "Trip" model=sonnet budget=$0.25\nagent "x" model=haiku\n  llm "inner" 1s cost=$0.1\nllm "outer" 1s cost=$0.3')
  assert.equal(run.title, "Trip")
  assert.equal(run.budget, 0.25)
  const insights = summarize(run).insights.map((i) => i.text).join(" ")
  assert.match(insights, /Over budget/)
  assert.match(insights, /sonnet cost the most/)
})

test("titles can be quoted text or a call with spaces inside", () => {
  assert.ok(step('tool search("two words") 1s', 'search("two words")'))
  assert.ok(step('llm "Plan the trip" 1s', "Plan the trip"))
})

test("comments and blank lines are ignored", () => {
  assert.equal(flatten(parseRunline('# a comment\n\nllm "a" 1s\n   # indented comment').steps).length, 1)
})

const errors: [string, RegExp][] = [
  ['llm "a" 1s\nrun "late"', /run goes on the first line/],
  ["fly 1s", /isn't a step/],
  ["retry 1s", /indented under the step/],
  ['note "x" 1s', /no time/],
  ['note "x"\n  llm "y" 1s', /can't hold steps/],
  ['llm "a" 1s after=nope', /no step above this line has id=nope/],
  ["tool a() 1s id=a\ntool b() 1s id=a", /already used on line 1/],
  ["llm cost=4", /needs dollars/],
  ["llm in=lots", /needs a number/],
  ['group "g" x2', /repeats one step/],
  ['llm "a 1s', /quote is never closed/],
  ["tool a( 1s", /bracket is never closed/],
  ["llm speed=9", /unknown setting/],
  ["", /add at least one step/],
]
for (const [src, message] of errors) {
  test(`error: ${message.source}`, () => {
    assert.throws(() => parseRunline(src), (e: unknown) => e instanceof RunlineError && message.test(e.message))
  })
}

test("errors name the line", () => {
  assert.throws(() => parseRunline('llm "a" 1s\n\ntool b() 1s zoom'), /^RunlineError: Line 3:|Line 3:/)
})

test("every example parses and renders", () => {
  const dir = new URL("../examples/", import.meta.url)
  const files = readdirSync(dir).filter((f) => f.endsWith(".rl"))
  assert.ok(files.length >= 5)
  for (const f of files) {
    const run = parseRunline(readFileSync(new URL(f, dir), "utf8"))
    const svg = renderSvg(run)
    assert.match(svg, /^<svg /)
    assert.match(svg, /<\/svg>$/)
    assert.equal(svg.match(/<g><title>/g)?.length, flatten(run.steps).length)
  }
})

test("svg escapes text", () => {
  const svg = renderSvg(parseRunline('run "A <b> & c"\nllm "x < y" 1s'))
  assert.ok(!svg.includes("<b>"))
  assert.match(svg, /x &lt; y/)
})

test("the skill's Runline snippets parse", () => {
  for (const file of ["SKILL.md", "examples.md"]) {
    const text = readFileSync(new URL(`../skills/runline/${file}`, import.meta.url), "utf8")
    const blocks = [...text.matchAll(/^```(\w*)\n([\s\S]*?)^```/gm)].filter((m) => !m[1]).map((m) => m[2]).filter((b) => /^run "/m.test(b))
    assert.ok(blocks.length > 0, file)
    for (const block of blocks) parseRunline(block)
  }
})
