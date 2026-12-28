/**
 * Turns an OpenTelemetry trace (OTLP JSON, as exported by a collector, Jaeger,
 * Langfuse, Phoenix, Logfire and most agent frameworks) into Runline text.
 *
 * Spans become steps, using the GenAI semantic conventions where they exist:
 * gen_ai.operation.name picks the kind, gen_ai.usage.* gives tokens and
 * gen_ai.request.model the model. Spans with children become agents or groups.
 * Siblings that overlap in time go in a parallel block; untraced time between
 * steps becomes a wait, so the run time stays close to the real one.
 */

export interface OtelOptions {
  /** Leave out spans shorter than this many milliseconds. Default 0. */
  minDuration?: number
  /** Show gaps of at least this many milliseconds as a wait. Default 100. Infinity turns it off. */
  minGap?: number
  /** Title for the run line. Default: the root span's name. */
  title?: string
}

interface Span {
  id: string
  parent?: string
  name: string
  start: number
  end: number
  attrs: Record<string, string | number | boolean>
  error?: string
  children: Span[]
  /** Later spans that retried this one after it failed. */
  retries: Span[]
}

type AnyValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean }
type RawSpan = {
  spanId: string
  parentSpanId?: string
  name: string
  startTimeUnixNano: string | number
  endTimeUnixNano: string | number
  attributes?: { key: string; value: AnyValue }[]
  status?: { code?: number | string; message?: string }
}

const value = (v: AnyValue) => v.stringValue ?? (v.intValue !== undefined ? Number(v.intValue) : undefined) ?? v.doubleValue ?? v.boolValue ?? ""
const ms = (nanos: string | number) => Number(BigInt(String(nanos)) / 1000n) / 1000

/** Reads the spans out of OTLP JSON: { resourceSpans: [{ scopeSpans: [{ spans }] }] }, or a plain array of spans. */
function readSpans(input: unknown): RawSpan[] {
  const data = typeof input === "string" ? JSON.parse(input) : input
  if (Array.isArray(data)) return data as RawSpan[]
  const resourceSpans = (data as { resourceSpans?: { scopeSpans?: { spans?: RawSpan[] }[]; instrumentationLibrarySpans?: { spans?: RawSpan[] }[] }[] }).resourceSpans
  if (!resourceSpans) throw new Error("Not an OTLP trace: expected resourceSpans or an array of spans")
  return resourceSpans.flatMap((r) => [...(r.scopeSpans ?? []), ...(r.instrumentationLibrarySpans ?? [])].flatMap((s) => s.spans ?? []))
}

export function fromOtel(input: unknown, options: OtelOptions = {}): string {
  const minDuration = options.minDuration ?? 0
  const minGap = options.minGap ?? 100
  const spans = new Map<string, Span>()
  for (const raw of readSpans(input)) {
    const code = raw.status?.code
    spans.set(raw.spanId, {
      id: raw.spanId,
      parent: raw.parentSpanId || undefined,
      name: raw.name,
      start: ms(raw.startTimeUnixNano),
      end: ms(raw.endTimeUnixNano),
      attrs: Object.fromEntries((raw.attributes ?? []).map((a) => [a.key, value(a.value)])),
      error: code === 2 || code === "STATUS_CODE_ERROR" ? raw.status?.message || "error" : undefined,
      children: [],
      retries: [],
    })
  }
  if (!spans.size) throw new Error("The trace has no spans")
  const roots: Span[] = []
  for (const span of spans.values()) {
    const parent = span.parent && spans.get(span.parent)
    if (parent) parent.children.push(span)
    else roots.push(span)
  }

  const lines: string[] = []
  const root = roots.length === 1 ? roots[0] : undefined
  const title = options.title ?? (root ? (str(root.attrs["gen_ai.agent.name"]) ?? root.name) : "Agent run")
  const model = root ? str(root.attrs["gen_ai.request.model"]) : undefined
  lines.push(`run ${quote(title)}${model ? `  model=${word(model)}` : ""}`)
  lines.push("")
  // A single root that only holds other spans is the run itself, not a step.
  if (root && root.children.length) writeChildren(root.children, root.start, 0, model)
  else writeChildren(roots, Math.min(...roots.map((r) => r.start)), 0, model)
  return lines.join("\n") + "\n"

  /** Writes siblings in time order and returns when Runline will think they end. */
  function writeChildren(children: Span[], from: number, depth: number, inherited?: string) {
    const kept = children.filter((c) => c.end - c.start >= minDuration).sort((a, b) => a.start - b.start)
    let cursor = from
    let i = 0
    while (i < kept.length) {
      // a cluster: spans that overlap the first one, or each other
      const cluster = [kept[i]]
      let clusterEnd = kept[i].end
      const tolerance = (s: Span) => Math.min(5, (s.end - s.start) * 0.05)
      while (i + cluster.length < kept.length && kept[i + cluster.length].start < clusterEnd - tolerance(kept[i + cluster.length])) {
        clusterEnd = Math.max(clusterEnd, kept[i + cluster.length].end)
        cluster.push(kept[i + cluster.length])
      }
      i += cluster.length
      // a failed span followed by the same call is a retry, drawn under it
      for (const failed of cluster.filter((c) => c.error)) {
        let last = failed
        while (i < kept.length && kept[i].name === failed.name && !kept[i].children.length && kept[i].start >= last.end - 5 && kept[i].start - last.end < Math.max(minGap, 1000)) {
          failed.retries.push(kept[i])
          last = kept[i]
          i++
          if (!last.error) break
        }
        clusterEnd = Math.max(clusterEnd, last.end)
      }
      const start = cluster[0].start
      if (start - cursor >= minGap) lines.push(`${pad(depth)}wait  "untraced"  ${dur(start - cursor)}`)
      else if (start < cursor) {
        /* drift from rounding: nothing to add */
      }
      if (cluster.length === 1) cursor = Math.max(cursor, start) + writeSpan(cluster[0], depth, inherited)
      else {
        lines.push(`${pad(depth)}parallel`)
        cursor = Math.max(cursor, start) + Math.max(...cluster.map((s) => writeSpan(s, depth + 1, inherited)))
      }
    }
    return cursor
  }

  /** Writes one span (and its children) and returns how long Runline will draw it. */
  function writeSpan(span: Span, depth: number, inherited?: string): number {
    const own = span.end - span.start
    const a = span.attrs
    const op = str(a["gen_ai.operation.name"]) ?? ""
    const settings: string[] = []
    const model = str(a["gen_ai.request.model"] ?? a["gen_ai.response.model"])
    const tokensIn = num(a["gen_ai.usage.input_tokens"] ?? a["gen_ai.usage.prompt_tokens"] ?? a["llm.token_count.prompt"])
    const tokensOut = num(a["gen_ai.usage.output_tokens"] ?? a["gen_ai.usage.completion_tokens"] ?? a["llm.token_count.completion"])
    const cost = num(a["gen_ai.usage.cost"] ?? a["llm.cost.total"])
    const error = span.error ? `!error ${quote(span.error)}` : ""
    const kids = span.children.filter((c) => c.end - c.start >= minDuration)

    if (kids.length) {
      const kind = op === "invoke_agent" || op === "create_agent" || /agent/i.test(span.name) ? "agent" : "group"
      const name = str(a["gen_ai.agent.name"]) ?? span.name
      const showModel = model && model !== inherited
      lines.push([`${pad(depth)}${kind}`, quote(name), dur(own), showModel ? `model=${word(model)}` : "", error].filter(Boolean).join("  "))
      const childEnd = writeChildren(kids, span.start, depth + 1, model ?? inherited)
      return Math.max(own, childEnd - span.start)
    }

    let kind = "tool"
    let title = quote(span.name)
    if (["chat", "text_completion", "generate_content", "completion"].includes(op) || tokensIn !== undefined || /\b(llm|chat|completion|generate)\b/i.test(span.name)) kind = "llm"
    else if (op === "embeddings" || op === "retrieval" || /retriev|vector|search_index|embed/i.test(span.name)) kind = "retrieve"
    else if (op === "execute_tool" || a["gen_ai.tool.name"]) {
      kind = "tool"
      const tool = str(a["gen_ai.tool.name"]) ?? span.name
      title = /^[\w.-]+$/.test(tool) ? `${tool}()` : quote(tool)
    } else if (/guard|moderat|safety|policy/i.test(span.name)) kind = "guard"
    if (kind === "llm") {
      // "chat claude-sonnet" says nothing the settings don't
      const generic = new RegExp(`^(${op || "chat"}|chat|completion|generate_content|text_completion)( ${escapeRe(model ?? "")})?$`, "i")
      if (generic.test(span.name)) title = quote("Model call")
      if (model && model !== inherited) settings.push(`model=${word(model)}`)
    } else if (kind === "retrieve" && /^(embeddings?|retrieval)( \S+)?$/i.test(span.name)) title = quote(op === "embeddings" || /embed/i.test(span.name) ? "Embed the query" : "Look up")
    if (tokensIn !== undefined) settings.push(`in=${tokensIn}`)
    if (tokensOut !== undefined) settings.push(`out=${tokensOut}`)
    if (cost !== undefined) settings.push(`cost=$${cost}`)
    lines.push([`${pad(depth)}${kind}`, title, dur(own), ...settings, error].filter(Boolean).join("  "))
    let end = own
    for (const retry of span.retries) {
      const d = retry.end - retry.start
      const fail = retry.error ? `  !error ${quote(retry.error)}` : ""
      lines.push(`${pad(depth + 1)}retry  ${dur(d)}${fail}`)
      end += d
    }
    return end
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const pad = (depth: number) => "  ".repeat(depth)
const str = (v: unknown) => (v === undefined || v === "" ? undefined : String(v))
const num = (v: unknown) => (v === undefined || v === "" || Number.isNaN(Number(v)) ? undefined : Number(v))
const quote = (s: string) => `"${s.replace(/"/g, "'").replace(/\s+/g, " ").trim() || "step"}"`
const word = (s: string) => (/^[^\s"()]+$/.test(s) ? s : quote(s))
function dur(milliseconds: number) {
  const m = Math.max(0, milliseconds)
  if (m < 1000) return `${Math.max(0, Math.round(m))}ms`
  return `${Number((m / 1000).toFixed(m < 10000 ? 2 : 1))}s`
}
