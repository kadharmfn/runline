import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { VERSION } from "../src/language.ts"

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
const version: string = JSON.parse(read("package.json")).version

test("--version prints the package and language versions", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  for (const flag of ["--version", "-v"]) {
    const out = spawnSync(process.execPath, [cli, flag], { encoding: "utf8" })
    assert.equal(out.status, 0)
    assert.equal(out.stdout, `runline ${version} (language ${VERSION})\n`)
  }
})

test("the plugin and lockfile versions match package.json", () => {
  assert.equal(JSON.parse(read(".claude-plugin/plugin.json")).version, version)
  assert.equal(JSON.parse(read("package-lock.json")).version, version)
})

test("the skill and README pin the current release", () => {
  for (const file of ["skills/runline/SKILL.md", "README.md"]) {
    const pins = [...read(file).matchAll(/kadharmfn\/runline#v([\d.]+)/g)].map((m) => m[1])
    assert.ok(pins.length > 0, `${file} has no pinned release`)
    for (const pin of pins) assert.equal(pin, version, `${file} pins v${pin}, package is ${version}`)
  }
})
