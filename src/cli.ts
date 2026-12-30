#!/usr/bin/env node
/**
 * runline: turn a .rl file into an SVG, or check it and print a summary.
 *
 *   runline run.rl                 writes run.svg next to it
 *   runline run.rl -o trace.svg    writes trace.svg
 *   runline run.rl --stdout        prints the SVG
 *   runline run.rl --summary       prints run time, cost and insights
 *   cat run.rl | runline - --stdout
 *   runline convert trace.json     turns an OpenTelemetry trace into trace.rl
 */
import { readFileSync, writeFileSync } from "node:fs"
import { RunlineError, VERSION, formatMs, formatTokens, parseRunline, summarize } from "./language.ts"
import { renderSvg } from "./svg.ts"
import { fromOtel } from "./otel.ts"

// The package version, read from package.json so it can't drift from the
// release. src/cli.ts and dist/cli.js both sit one folder below it.
// VERSION from the language is the version of the Runline language itself.
const PACKAGE_VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version

const HELP = `runline ${PACKAGE_VERSION}: draw AI agent runs from text

Usage: runline <file.rl | -> [options]
       runline convert <trace.json | -> [-o run.rl] [--min 5ms] [--gap 100ms]

Convert turns an OpenTelemetry trace (OTLP JSON) into Runline text.

Options:
  -o, --out <file>   where to write the SVG (default: <file>.svg)
  --stdout           print the SVG instead of writing a file
  --summary          print run time, tokens, cost and insights
  --dark             dark colours
  --width <px>       width of the SVG (default 960)
  -v, --version      print the package and language versions
  -h, --help         show this help
`

const args = process.argv.slice(2)
if (!args.length || args.includes("-h") || args.includes("--help")) {
  process.stdout.write(HELP)
  process.exit(args.length ? 0 : 1)
}
if (args.includes("-v") || args.includes("--version")) {
  process.stdout.write(`runline ${PACKAGE_VERSION} (language ${VERSION})\n`)
  process.exit(0)
}

const takesValue = ["-o", "--out", "--width", "--min", "--gap"]
const value = (...names: string[]) => {
  const i = args.findIndex((a) => names.includes(a))
  return i >= 0 ? args[i + 1] : undefined
}
const input = args.find((a, i) => (a === "-" || !a.startsWith("-")) && !takesValue.includes(args[i - 1]))
if (!input) {
  process.stderr.write("runline: give a .rl file, or - to read from stdin\n")
  process.exit(1)
}

if (args[0] === "convert") {
  const file = args.slice(1).find((a, i, rest) => (a === "-" || !a.startsWith("-")) && !takesValue.includes(rest[i - 1]))
  if (!file) {
    process.stderr.write("runline convert: give an OTLP JSON file, or - to read from stdin\n")
    process.exit(1)
  }
  const toMs = (v?: string) => (v === undefined ? undefined : /^\d+(\.\d+)?$/.test(v) ? Number(v) : parseDurationArg(v))
  try {
    const text = fromOtel(readFileSync(file === "-" ? 0 : file, "utf8"), { minDuration: toMs(value("--min")), minGap: toMs(value("--gap")) })
    const out = value("-o", "--out")
    if (out) {
      writeFileSync(out, text)
      process.stderr.write(`runline: wrote ${out}\n`)
    } else process.stdout.write(text)
  } catch (error) {
    process.stderr.write(`runline convert: ${(error as Error).message}\n`)
    process.exit(2)
  }
  process.exit(0)
}

function parseDurationArg(v: string) {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m)$/.exec(v)
  if (!m) {
    process.stderr.write(`runline: "${v}" isn't a time like 5ms or 1s\n`)
    process.exit(1)
  }
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000 }[m[2] as "ms" | "s" | "m"]
}

const source = readFileSync(input === "-" ? 0 : input, "utf8")
try {
  const run = parseRunline(source)
  const wantsSvg = args.includes("--stdout") || value("-o", "--out") !== undefined || !args.includes("--summary")
  if (args.includes("--summary")) {
    const s = summarize(run)
    const lines = [
      run.title,
      `  run time  ${formatMs(s.wall)} (${formatMs(s.work)} of work)`,
      `  steps     ${s.steps}`,
      `  tokens    ${formatTokens(s.tokensIn)} in, ${formatTokens(s.tokensOut)} out`,
      `  cost      ${s.cost ? `$${s.cost.toFixed(3)}` : "-"}${run.budget !== undefined ? ` of $${run.budget.toFixed(2)}` : ""}`,
      `  failures  ${s.failures}`,
      "",
      ...s.insights.map((i) => `  - ${i.text}`),
    ]
    process.stdout.write(lines.join("\n") + "\n")
  }
  if (wantsSvg) {
    const width = Number(value("--width")) || undefined
    const svg = renderSvg(run, { width, theme: args.includes("--dark") ? "dark" : "light" })
    if (args.includes("--stdout")) process.stdout.write(svg + "\n")
    else {
      const out = value("-o", "--out") ?? (input === "-" ? "trace.svg" : input.replace(/\.[^./]+$/, "") + ".svg")
      writeFileSync(out, svg)
      process.stderr.write(`runline: wrote ${out}\n`)
    }
  }
} catch (error) {
  if (error instanceof RunlineError) {
    const line = source.split("\n")[error.line - 1] ?? ""
    process.stderr.write(`${input}: ${error.message}\n  ${error.line} | ${line}\n`)
    process.exit(2)
  }
  throw error
}
