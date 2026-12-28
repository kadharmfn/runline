/**
 * Draws a parsed Runline run as a standalone SVG string: one row per step,
 * a time axis across the top and a bar for when each step ran. The critical
 * path is solid and the rest faded. No DOM and no dependencies, so it runs in
 * Node, Deno, Bun, a worker or a browser.
 */

import { flatten, formatMs, formatTokens, isBlock, ownTime, together, type Kind, type Run, type Step } from "./language.ts"

export const KIND_COLOR: Record<Kind, string> = {
  llm: "#3b82f6",
  think: "#8b5cf6",
  tool: "#14b8a6",
  retrieve: "#06b6d4",
  guard: "#64748b",
  human: "#f97316",
  wait: "#a8a29e",
  answer: "#10b981",
  retry: "#f59e0b",
  agent: "#6366f1",
  group: "#94a3b8",
  parallel: "#94a3b8",
  race: "#eab308",
  handoff: "#d946ef",
  note: "#94a3b8",
}
const FAIL = "#f43f5e"
const CANCEL = "#94a3b8"
const ROW = 32
const AXIS = 30
const PAD = 12
const TAG = 58

export interface SvgOptions {
  /** Width in pixels. Default 960. */
  width?: number
  /** Colour scheme. Default "light". */
  theme?: "light" | "dark"
  /** Draw the run's title above the chart. Default true. */
  title?: boolean
  /** Fill the background (otherwise transparent). Default true. */
  background?: boolean
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const trunc = (s: string, max: number) => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + "…" : s)
const n = (v: number) => Math.round(v * 10) / 10

function niceStep(total: number, target: number) {
  const raw = total / target
  const power = 10 ** Math.floor(Math.log10(raw || 1))
  return [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw
}

/** The short text shown after a bar: time, repeats, tokens, hits. */
export function valueText(step: Step) {
  if (step.kind === "note") return ""
  if (isBlock(step.kind)) return formatMs(step.end - step.start)
  return [
    step.kind === "handoff" && !ownTime(step) ? "" : formatMs(ownTime(step)),
    step.repeat > 1 ? `×${step.repeat}` : "",
    step.tokensIn || step.tokensOut ? `${formatTokens((step.tokensIn ?? 0) * step.repeat)}→${formatTokens((step.tokensOut ?? 0) * step.repeat)}` : "",
    step.hits !== undefined ? `${step.hits} hits` : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

export function renderSvg(run: Run, options: SvgOptions = {}): string {
  const width = Math.max(360, options.width ?? 960)
  const dark = options.theme === "dark"
  const showTitle = options.title ?? true
  const rows = flatten(run.steps)
  const rowOf = new Map(rows.map((s, i) => [s, i]))
  const byId = new Map(rows.filter((s) => s.id).map((s) => [s.id!, s]))
  const wall = Math.max(1, ...run.steps.map((s) => s.end))
  const narrow = width < 600
  const labelWidth = Math.min(320, Math.max(150, width * 0.34))
  const valueWidth = narrow ? 60 : 110
  const chartLeft = labelWidth + PAD
  const chartWidth = Math.max(80, width - chartLeft - valueWidth - PAD)
  const top = showTitle ? 34 : 0
  const x = (ms: number) => n(chartLeft + (ms / wall) * chartWidth)
  const mid = (i: number) => top + AXIS + i * ROW + ROW / 2
  const height = top + AXIS + rows.length * ROW + PAD
  const ink = dark ? "#e5e7eb" : "#111827"
  const muted = dark ? "#9ca3af" : "#6b7280"
  const grid = dark ? "#1f2937" : "#eef0f3"
  const bg = dark ? "#0b1220" : "#ffffff"
  const charsFit = Math.floor((labelWidth - TAG - 14) / 6.8)
  const out: string[] = []
  const push = (s: string) => out.push(s)

  push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" role="img" aria-label="Agent trace: ${esc(run.title)}">`)
  push(
    `<defs><pattern id="rl-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="${FAIL}" opacity="0.85"/><line x1="0" y1="0" x2="0" y2="6" stroke="#fff" stroke-width="2" opacity="0.5"/></pattern>` +
      `<pattern id="rl-cancel" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="${CANCEL}" opacity="0.35"/><line x1="0" y1="0" x2="0" y2="6" stroke="${CANCEL}" stroke-width="2" opacity="0.7"/></pattern>` +
      `<marker id="rl-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="${muted}"/></marker></defs>`,
  )
  if (options.background ?? true) push(`<rect width="${width}" height="${height}" fill="${bg}"/>`)
  if (showTitle) push(`<text x="8" y="22" font-size="15" font-weight="600" fill="${ink}">${esc(run.title)}</text>`)

  const tick = niceStep(wall, narrow ? 3 : 6)
  for (let t = 0; t <= wall + 1e-6; t += tick) {
    push(`<line x1="${x(t)}" x2="${x(t)}" y1="${top + AXIS - 6}" y2="${height - PAD}" stroke="${grid}"/>`)
    push(`<text x="${x(t)}" y="${top + AXIS - 13}" font-size="11" fill="${muted}" text-anchor="middle">${formatMs(t)}</text>`)
  }
  for (const s of rows.filter((r) => r.kind === "note")) {
    push(`<line x1="${x(s.start)}" x2="${x(s.start)}" y1="${top + AXIS - 4}" y2="${height - PAD}" stroke="${KIND_COLOR.note}" stroke-dasharray="3 4"/>`)
  }

  rows.forEach((step, i) => {
    const m = mid(i)
    const failed = step.status === "error" || step.status === "timeout"
    const cancelled = step.status === "cancelled"
    const color = failed ? FAIL : cancelled ? CANCEL : KIND_COLOR[step.kind]
    const op = step.critical ? 1 : cancelled ? 0.8 : 0.42
    const x0 = x(step.start)
    const x1 = x(step.ownEnd)
    const xe = x(step.end)
    push(`<g><title>${esc(`${step.kind}: ${step.title}`)}</title>`)

    // label
    const lx = 6 + step.depth * 14
    if (step.depth > 0) push(`<line x1="${lx - 9}" x2="${lx - 3}" y1="${m}" y2="${m}" stroke="${muted}" opacity="0.5"/>`)
    push(`<rect x="${lx}" y="${m - 9.5}" width="${TAG}" height="19" rx="5" fill="${KIND_COLOR[step.kind]}" opacity="${dark ? 0.25 : 0.14}"/>`)
    push(`<text x="${lx + TAG / 2}" y="${m + 4}" font-size="10.5" font-weight="600" fill="${KIND_COLOR[step.kind]}" text-anchor="middle">${step.kind}</text>`)
    push(
      `<text x="${lx + TAG + 8}" y="${m + 4.5}" font-size="12.5" fill="${failed ? FAIL : cancelled ? muted : ink}"${cancelled ? ' text-decoration="line-through"' : ""}${step.critical && !isBlock(step.kind) ? ' font-weight="500"' : ""}>${esc(trunc(step.title, charsFit - step.depth * 2))}</text>`,
    )

    // bar
    if (together(step.kind)) {
      const stroke = step.kind === "race" ? KIND_COLOR.race : muted
      push(`<path d="M${x0},${m + 7} v-9 H${xe} v9" fill="none" stroke="${stroke}" stroke-width="1.6" opacity="${step.critical ? 1 : 0.45}"/>`)
      if (step.kind === "race") push(`<path d="M${x0 + 6},${m - 9} l-4,7 h4 l-3,7 l8,-9 h-4 l3,-5 z" fill="${KIND_COLOR.race}"/>`)
    } else if (step.kind === "agent" || step.kind === "group") {
      const w = Math.max(2, xe - x0)
      const o = step.critical ? 1 : 0.45
      push(`<rect x="${x0}" y="${m - 8}" width="${n(w)}" height="16" rx="4" fill="${color}" opacity="${(step.kind === "group" ? 0.12 : 0.18) * o}"/>`)
      push(`<rect x="${x0}" y="${m - 8}" width="${n(w)}" height="16" rx="4" fill="none" stroke="${color}" stroke-width="1.2" opacity="${o}"${step.kind === "group" ? ' stroke-dasharray="4 3"' : ""}/>`)
    } else if (step.kind === "note") {
      push(`<path d="M${x0},${m + 8} V${m - 9} l11,4 l-11,4" fill="${KIND_COLOR.note}" stroke="${KIND_COLOR.note}" stroke-width="1.5" stroke-linejoin="round"/>`)
    } else if (step.kind === "handoff" && x1 - x0 < 2) {
      push(`<g opacity="${step.critical ? 1 : 0.5}"><circle cx="${x0}" cy="${m}" r="8" fill="${KIND_COLOR.handoff}"/><path d="M${x0 - 4},${m} h7 m-3,-3 l3,3 l-3,3" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></g>`)
    } else {
      const fill = failed ? "url(#rl-hatch)" : cancelled ? "url(#rl-cancel)" : step.kind === "wait" ? "none" : color
      const stroke = step.cached ? ink : step.kind === "wait" ? color : cancelled ? CANCEL : "none"
      const dash = step.cached || step.kind === "wait" ? ' stroke-dasharray="3 2"' : ""
      push(`<g opacity="${op}">`)
      push(`<rect x="${x0}" y="${m - 8}" width="${n(Math.max(3, x1 - x0))}" height="16" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${step.kind === "wait" ? 1.5 : 1}"${dash}${step.cached ? ' fill-opacity="0.55"' : ""}/>`)
      for (let k = 1; k < step.repeat; k++) {
        const xs = n(x0 + ((x1 - x0) * k) / step.repeat)
        push(`<line x1="${xs}" x2="${xs}" y1="${m - 8}" y2="${m + 8}" stroke="${bg}" stroke-width="1.5"/>`)
      }
      if (step.ttft !== undefined && step.ttft < ownTime(step)) {
        const xt = x(step.start + step.ttft)
        push(`<line x1="${xt}" x2="${xt}" y1="${m - 11}" y2="${m + 11}" stroke="${ink}" stroke-width="1.5" opacity="0.6"/>`)
      }
      if (step.kind === "retry") push(`<path d="M${x0 - 6},${m - ROW + 3} v${ROW - 6} h4" fill="none" stroke="${KIND_COLOR.retry}" stroke-width="1.4"/>`)
      if (cancelled) push(`<path d="M${x1 - 3},${m - 4} l6,8 m0,-8 l-6,8" stroke="${muted}" stroke-width="1.5"/>`)
      if (step.parent?.kind === "race" && step.parent.winner === step && step.status === "ok") push(`<text x="${x1 - 4}" y="${m + 4}" font-size="10" text-anchor="end" fill="#fff" font-weight="700">★</text>`)
      push(`</g>`)
    }

    const flag = step.status === "timeout" ? "TIMEOUT" : step.status === "error" ? (step.kind === "guard" ? "BLOCKED" : "ERROR") : cancelled ? "CANCELLED" : ""
    if (flag) push(`<text x="${x0}" y="${m - 11}" font-size="9.5" font-weight="700" fill="${cancelled ? muted : FAIL}">${flag}</text>`)
    const value = valueText(step)
    if (value) {
      const at = Math.min((isBlock(step.kind) ? xe : step.kind === "note" ? x0 : x1) + 7, width - valueWidth + 4)
      push(`<text x="${n(at)}" y="${m + 4}" font-size="11" fill="${muted}">${esc(trunc(value, narrow ? 9 : 24))}</text>`)
    }
    push(`</g>`)
  })

  for (const step of rows) {
    for (const name of step.after) {
      const dep = byId.get(name)
      if (!dep) continue
      const ya = mid(rowOf.get(dep)!) + 8
      const yb = mid(rowOf.get(step)!) - 8
      const xa = x(dep.end)
      const xb = x(step.start)
      const binding = dep === step.startCause
      push(
        `<path d="M${xa},${ya} C${xa},${n((ya + yb) / 2)} ${xb},${n((ya + yb) / 2)} ${xb},${yb}" fill="none" stroke="${muted}" stroke-width="1.2"${binding ? "" : ' stroke-dasharray="3 3"'} opacity="${binding ? 0.85 : 0.35}" marker-end="url(#rl-arrow)"/>`,
      )
    }
  }
  push(`</svg>`)
  return out.join("\n")
}
