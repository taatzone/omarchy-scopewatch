// Run with: node tests/model.test.js
const fs = require("fs")
const os = require("os")
const path = require("path")
const assert = require("assert")
const cp = require("child_process")

const ROOT = path.join(__dirname, "..")
const source = fs.readFileSync(path.join(ROOT, "Model.js"), "utf8").replace(/^\.pragma library\s*/, "")
const M = new Function(source + "\nreturn { PLATFORMS, HOSTS, SECTION, MAX_ROWS, MAX_LINE, MAX_FOLLOW, clean, safeUrl, parseSettings, settingsJson, parseOutput, parseRow, groups, totals, targetsText, gotIt, dismiss, setFollow, setFlag }")()

let passed = 0
function test(name, fn) {
  try { fn(); passed++ } catch (e) { console.error("FAIL " + name + "\n  " + (e.stack || e.message)); process.exitCode = 1 }
}

// What check.sh printed on 19 December 2026, comparing that day's data with
// the day before's (Fiserv's 721 new targets cut to 40).
const REAL = fs.readFileSync(path.join(__dirname, "fixtures", "real-check.txt"), "utf8")
const defaults = () => M.parseSettings("")

function row(o) {
  const r = Object.assign({ when: 1797667212, platform: "hackerone", name: "Acme", url: "https://hackerone.com/acme", target: "*.acme.com", type: "WILDCARD", paid: 1, fresh: 0 }, o)
  return [r.when, r.platform, r.name, r.url, r.target, r.type, r.paid, r.fresh].join("\t")
}
function output(rows, head) { return (head || "LAST\t1797667212") + "\n" + M.SECTION + "\n" + rows.join("\n") + "\n" }

// ---- The real output

test("reads the real output", () => {
  const o = M.parseOutput(REAL)
  assert.deepStrictEqual(o.ok, ["hackerone", "bugcrowd", "intigriti", "yeswehack"])
  assert.strictEqual(o.fresh, 782)
  assert.strictEqual(o.known, 48193)
  assert.strictEqual(o.last, 1797667212)
  assert.strictEqual(o.rows.length, 101)
})

test("paid only (the default) hides programs that pay nothing, and puts brand-new programs first", () => {
  const o = M.parseOutput(REAL)
  const g = M.groups(o.rows, defaults())
  const names = g.map(x => x.name)
  assert.ok(names.indexOf("Fiserv") < 0)
  assert.ok(names.indexOf("John Deere") < 0)
  assert.strictEqual(names[0], "Axel Springer National Media & Tech")
  assert.deepStrictEqual(g.slice(0, 3).map(x => x.newProgram), [true, true, true])
  assert.deepStrictEqual(names.slice(3).sort(), ["Mattermost Public Bug Bounty Engagement", "Stripe", "Visa"])
  const t = M.totals(g)
  assert.strictEqual(t.programs, 6)
  assert.strictEqual(t.newPrograms, 3)
  assert.strictEqual(t.targets, 41 + 6 + 4 + 5 + 1 + 1)
})

test("with paid only off, every program shows", () => {
  const s = M.setFlag(defaults(), "paidOnly", false)
  const g = M.groups(M.parseOutput(REAL).rows, s)
  assert.strictEqual(g.length, 8)
  assert.strictEqual(g.find(x => x.name === "Fiserv").targets.length, 40)
})

test("copying gives one target a line", () => {
  const g = M.groups(M.parseOutput(REAL).rows, defaults()).find(x => x.name === "Stripe")
  const text = M.targetsText(g)
  assert.strictEqual(text.split("\n").length, 5)
  assert.ok(!/\t/.test(text))
})

// ---- Text from the network

test("control, bidi and markup-shaped text can't break out", () => {
  assert.strictEqual(M.clean("a‮gnp.exe‬ b", 100), "a gnp.exe b")
  assert.strictEqual(M.clean("x\u0000\u001b[31my", 100), "x [31my")
  assert.strictEqual(M.clean("  lots   of\n\nspace ", 100), "lots of space")
  assert.strictEqual(M.clean("abcdef", 3), "abc")
  assert.strictEqual(M.clean(null, 3), "")
  const r = M.parseRow(row({ name: "<img src=https://evil.example/t>​Acme", target: "<b>x</b>.acme.com" }))
  // Kept as text: the widget shows every field with Text.PlainText.
  assert.strictEqual(r.name, "<img src=https://evil.example/t> Acme")
  assert.strictEqual(r.target, "<b>x</b>.acme.com")
})

test("a program link must point at its own platform", () => {
  assert.strictEqual(M.safeUrl("hackerone", "https://hackerone.com/acme"), "https://hackerone.com/acme")
  assert.strictEqual(M.safeUrl("yeswehack", "https://yeswehack.com/programs/acme"), "https://yeswehack.com/programs/acme")
  for (const bad of ["javascript:alert(1)", "http://hackerone.com/acme", "https://hackerone.com.evil.com/acme",
    "https://evil.com/https://hackerone.com/", "https://hackerone.com/a b", "https://hackerone.com/a\nb", "https://hackerone.com/\"x",
    "https://hackerone.com/" + "a".repeat(400), 7]) {
    assert.strictEqual(M.safeUrl("hackerone", bad), "", String(bad))
  }
  assert.strictEqual(M.safeUrl("bugcrowd", "https://hackerone.com/acme"), "")
  assert.strictEqual(M.safeUrl("nope", "https://hackerone.com/acme"), "")
  const r = M.parseRow(row({ url: "javascript:alert(1)" }))
  assert.strictEqual(r.url, "")
  assert.strictEqual(r.name, "Acme")
})

test("bad rows are dropped", () => {
  const bad = [
    "", "nonsense", row({ when: "soon" }), row({ platform: "evilcorp" }), row({ paid: 2 }), row({ fresh: "x" }),
    row({ target: "" }), row({ name: "", url: "nope" }), row({ target: "a".repeat(M.MAX_LINE) }),
    row({}) + "\textra"
  ]
  for (const b of bad) assert.strictEqual(M.parseRow(b), null, JSON.stringify(b).slice(0, 80))
  const o = M.parseOutput(output(bad.concat([row({})])))
  assert.strictEqual(o.rows.length, 1)
})

test("too much output is cut, never crashes", () => {
  const many = []
  for (let i = 0; i < M.MAX_ROWS + 500; i++) many.push(row({ target: "h" + i + ".acme.com" }))
  const o = M.parseOutput(output(many))
  assert.strictEqual(o.rows.length, M.MAX_ROWS)
  assert.deepStrictEqual(M.parseOutput(null).rows, [])
  assert.deepStrictEqual(M.parseOutput("\u0000".repeat(100)).rows, [])
})

test("the same target listed twice counts once", () => {
  const g = M.groups(M.parseOutput(output([row({}), row({ when: 1797667300 })])).rows, defaults())
  assert.strictEqual(g[0].targets.length, 1)
})

// ---- Settings

test("settings survive a round trip, and junk falls back to the defaults", () => {
  let s = defaults()
  assert.deepStrictEqual([s.paidOnly, s.followOnly, s.paused, s.seenUntil], [true, false, false, 0])
  s = M.setFlag(M.setFollow(s, "hackerone https://hackerone.com/acme", true), "paused", true)
  const back = M.parseSettings(M.settingsJson(s))
  assert.deepStrictEqual(back.follow, ["hackerone https://hackerone.com/acme"])
  assert.strictEqual(back.paused, true)
  for (const junk of ["", "{", "[]", "null", "42", "{\"paidOnly\":\"yes\",\"seenUntil\":-5,\"follow\":{}}"]) {
    const j = M.parseSettings(junk)
    assert.strictEqual(j.paidOnly, true)
    assert.strictEqual(j.seenUntil, 0)
    assert.deepStrictEqual(j.follow, [])
  }
})

test("followed programs must be real program links, and are capped", () => {
  const follow = ["hackerone https://hackerone.com/ok", "hackerone javascript:x", "evil https://evil.com/", 5, "x".repeat(400)]
  for (let i = 0; i < M.MAX_FOLLOW + 50; i++) follow.push("bugcrowd https://bugcrowd.com/p" + i)
  const s = M.parseSettings(JSON.stringify({ follow: follow, dismissed: { "hackerone javascript:x": 5, "hackerone https://hackerone.com/ok": 1797667212 } }))
  assert.strictEqual(s.follow[0], "hackerone https://hackerone.com/ok")
  assert.strictEqual(s.follow.length, M.MAX_FOLLOW)
  assert.ok(s.follow.every(k => /^(hackerone|bugcrowd) https:\/\//.test(k)))
  assert.deepStrictEqual(Object.keys(s.dismissed), ["hackerone https://hackerone.com/ok"])
})

test("Got it hides what's there, and what comes later still shows", () => {
  const rows = M.parseOutput(output([row({})])).rows
  const s = M.gotIt(defaults(), rows)
  assert.strictEqual(M.groups(rows, s).length, 0)
  const later = M.parseOutput(output([row({}), row({ when: 1797680000, target: "new.acme.com" })])).rows
  const g = M.groups(later, s)
  assert.strictEqual(g.length, 1)
  assert.deepStrictEqual(g[0].targets.map(t => t.target), ["new.acme.com"])
})

test("dismissing one program leaves the others", () => {
  const rows = M.parseOutput(output([row({}), row({ name: "Other", url: "https://hackerone.com/other", target: "other.com" })])).rows
  const g = M.groups(rows, defaults())
  const s = M.dismiss(defaults(), g.find(x => x.name === "Acme"))
  assert.deepStrictEqual(M.groups(rows, s).map(x => x.name), ["Other"])
})

test("followed programs come first, and 'only followed' still shows brand-new programs", () => {
  const rows = M.parseOutput(output([
    row({}),
    row({ name: "Fav", url: "https://hackerone.com/fav", target: "fav.com", when: 1797600000 }),
    row({ name: "Brand new", url: "https://hackerone.com/brandnew", target: "bn.com", fresh: 1 })
  ])).rows
  let s = M.setFollow(defaults(), "hackerone https://hackerone.com/fav", true)
  assert.deepStrictEqual(M.groups(rows, s).map(x => x.name), ["Fav", "Brand new", "Acme"])
  s = M.setFlag(s, "followOnly", true)
  assert.deepStrictEqual(M.groups(rows, s).map(x => x.name), ["Fav", "Brand new"])
  s = M.setFollow(s, "hackerone https://hackerone.com/fav", false)
  assert.deepStrictEqual(M.groups(rows, s).map(x => x.name), ["Brand new"])
})

// ---- check.sh and extract.jq, with a stand-in curl

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scopewatch-"))
  fs.mkdirSync(path.join(dir, "bin"))
  fs.mkdirSync(path.join(dir, "web"))
  // Serves $dir/web/<file>, logs each call, and fails for a missing file.
  fs.writeFileSync(path.join(dir, "bin", "curl"),
    "#!/bin/bash\nurl=${!#}\necho \"$url\" >> \"$SW_DIR/calls\"\nf=\"$SW_DIR/web/${url##*/}\"\n[[ -f $f ]] && cat \"$f\" || exit 22\n", { mode: 0o755 })
  return dir
}
function serve(dir, platform, programs) {
  fs.writeFileSync(path.join(dir, "web", platform + "_data.json"), JSON.stringify(programs))
}
function unserve(dir, platform) { fs.rmSync(path.join(dir, "web", platform + "_data.json"), { force: true }) }
function check(dir, mode, env) {
  return cp.execFileSync(path.join(ROOT, "check.sh"), mode === "auto" ? ["auto", "1800"] : [mode], {
    encoding: "utf8",
    env: Object.assign({ PATH: path.join(dir, "bin") + ":" + process.env.PATH, XDG_STATE_HOME: path.join(dir, "state"), SW_DIR: dir, HOME: dir }, env || {})
  })
}
const h1 = (handle, targets, extra) => Object.assign({
  handle, name: handle.toUpperCase(), url: "https://hackerone.com/" + handle, offers_bounties: true, submission_state: "open",
  targets: { in_scope: targets.map(t => ({ asset_identifier: t, asset_type: "URL", eligible_for_bounty: true })), out_of_scope: [{ asset_identifier: "out.example.com" }] }
}, extra || {})
const bc = (slug, targets) => ({ name: slug, url: "https://bugcrowd.com/engagements/" + slug, max_payout: 500,
  targets: { in_scope: targets.map(t => ({ target: t, uri: "", type: "website" })), out_of_scope: [] } })
const ig = (handle, targets) => ({ name: handle, url: "https://www.intigriti.com/programs/x/" + handle, status: "open", max_bounty: { value: 100, currency: "EUR" },
  targets: { in_scope: targets.map(t => ({ endpoint: t, type: "url" })), out_of_scope: [] } })
const ywh = (id, targets) => ({ id, name: id, disabled: false, max_bounty: 0,
  targets: { in_scope: targets.map(t => ({ target: t, type: "web-application" })), out_of_scope: [] } })
function serveAll(dir, extra) {
  const e = extra || {}
  serve(dir, "hackerone", [h1("acme", ["acme.com", "*.acme.com"])].concat(e.hackerone || []))
  serve(dir, "bugcrowd", [bc("bolt", ["bolt.io"])].concat(e.bugcrowd || []))
  serve(dir, "intigriti", [ig("ink", ["ink.eu"])].concat(e.intigriti || []))
  serve(dir, "yeswehack", [ywh("yak", ["yak.fr"])].concat(e.yeswehack || []))
}

test("the first check only saves what's there; the next one finds what's new", () => {
  const dir = sandbox()
  serveAll(dir)
  let o = M.parseOutput(check(dir, "force"))
  assert.deepStrictEqual(o.ok.length, 4)
  assert.strictEqual(o.baseline, 5)
  assert.strictEqual(o.fresh, 0)
  assert.strictEqual(o.rows.length, 0)
  assert.strictEqual(o.known, 5)

  serveAll(dir, { hackerone: [h1("newco", ["newco.com"])], bugcrowd: [] })
  serve(dir, "hackerone", [h1("acme", ["acme.com", "*.acme.com", "api.acme.com"]), h1("newco", ["newco.com"])])
  o = M.parseOutput(check(dir, "force"))
  assert.strictEqual(o.fresh, 2)
  const byTarget = {}
  o.rows.forEach(r => { byTarget[r.target] = r })
  assert.strictEqual(byTarget["api.acme.com"].newProgram, false)
  assert.strictEqual(byTarget["newco.com"].newProgram, true)
  assert.strictEqual(byTarget["newco.com"].url, "https://hackerone.com/newco")
  assert.strictEqual(byTarget["newco.com"].paid, true)
})

test("a check sooner than 30 minutes, or in read mode, doesn't download", () => {
  const dir = sandbox()
  serveAll(dir)
  check(dir, "force")
  const calls = () => fs.readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length
  assert.strictEqual(calls(), 4)
  check(dir, "auto")
  check(dir, "read")
  assert.strictEqual(calls(), 4)
  assert.ok(fs.readFileSync(path.join(dir, "calls"), "utf8").split("\n").filter(Boolean).every(u =>
    /^https:\/\/raw\.githubusercontent\.com\/arkadiyt\/bounty-targets-data\/main\/data\/(hackerone|bugcrowd|intigriti|yeswehack)_data\.json$/.test(u)))
})

test("a platform that fails keeps what was seen, so it doesn't flood back as new", () => {
  const dir = sandbox()
  serveAll(dir)
  check(dir, "force")
  unserve(dir, "hackerone")
  let o = M.parseOutput(check(dir, "force"))
  assert.deepStrictEqual(o.failed, ["hackerone"])
  assert.strictEqual(o.fresh, 0)
  serveAll(dir)
  o = M.parseOutput(check(dir, "force"))
  assert.strictEqual(o.fresh, 0)
  assert.strictEqual(o.rows.length, 0)
})

test("a target that comes back within 90 days isn't new again", () => {
  const dir = sandbox()
  serveAll(dir)
  check(dir, "force")
  serve(dir, "hackerone", [h1("acme", ["acme.com"])])
  check(dir, "force")
  serveAll(dir)
  assert.strictEqual(M.parseOutput(check(dir, "force")).fresh, 0)
})

test("a platform added later is saved, not called new", () => {
  const dir = sandbox()
  serveAll(dir)
  unserve(dir, "intigriti")
  check(dir, "force")
  serveAll(dir)
  const o = M.parseOutput(check(dir, "force"))
  assert.strictEqual(o.fresh, 0)
  assert.strictEqual(o.baseline, 1)
})

test("hostile fields can't split a row, closed programs and redacted targets are left out", () => {
  const dir = sandbox()
  serveAll(dir)
  check(dir, "force")
  serveAll(dir, {
    hackerone: [
      h1("evil", ["tab\there.com", "line\nbreak.com", "bidi‮exe.com", "█████", ""], { name: "Evil\tCorp\n<script>" }),
      h1("closed", ["closed.com"], { submission_state: "paused" }),
      { name: 5, url: null, targets: { in_scope: [{ asset_identifier: { x: 1 } }, null, 7] } },
      { name: "Odd", url: "https://hackerone.com/odd", submission_state: "open", targets: "not a list" },
      "not an object"
    ]
  })
  const out = check(dir, "force")
  const rows = out.split(M.SECTION + "\n")[1].split("\n").filter(Boolean)
  assert.ok(rows.every(l => l.split("\t").length === 8), rows.join("\n"))
  const o = M.parseOutput(out)
  const targets = o.rows.map(r => r.target).sort()
  assert.deepStrictEqual(targets.filter(t => /here|break|exe/.test(t)), ["bidi exe.com", "line break.com", "tab here.com"])
  assert.ok(!targets.includes("closed.com"))
  assert.ok(!targets.some(t => /█/.test(t)))
  assert.ok(o.rows.filter(r => r.target === "tab here.com")[0].name === "Evil Corp <script>")
})

test("a download that isn't JSON, or is far too big, fails instead of being read short", () => {
  const dir = sandbox()
  serveAll(dir)
  check(dir, "force")
  fs.writeFileSync(path.join(dir, "web", "bugcrowd_data.json"), "<html>rate limited</html>")
  let o = M.parseOutput(check(dir, "force"))
  assert.deepStrictEqual(o.failed, ["bugcrowd"])
  // A bigger stand-in limit keeps the test quick: the real one is 80 MB.
  const big = "[" + Array(30000).fill(JSON.stringify(bc("big", ["x".repeat(30)]))).join(",") + "]"
  fs.writeFileSync(path.join(dir, "web", "bugcrowd_data.json"), big)
  const script = fs.readFileSync(path.join(ROOT, "check.sh"), "utf8").replace("max_json=80000000", "max_json=1000000")
  const small = path.join(dir, "check.sh")
  fs.writeFileSync(small, script, { mode: 0o755 })
  fs.copyFileSync(path.join(ROOT, "extract.jq"), path.join(dir, "extract.jq"))
  const out = cp.execFileSync(small, ["force"], { encoding: "utf8",
    env: { PATH: path.join(dir, "bin") + ":" + process.env.PATH, XDG_STATE_HOME: path.join(dir, "state"), SW_DIR: dir, HOME: dir } })
  o = M.parseOutput(out)
  assert.deepStrictEqual(o.failed, ["bugcrowd"])
  assert.strictEqual(o.rows.length, 0)
})

test("the inbox forgets targets older than 30 days", () => {
  const dir = sandbox()
  serveAll(dir)
  check(dir, "force")
  const inbox = path.join(dir, "state", "io.github.taatzone.scopewatch", "inbox.tsv")
  const old = Math.floor(Date.now() / 1000) - 31 * 86400
  fs.writeFileSync(inbox, row({ when: old, target: "old.acme.com" }) + "\n" + row({ when: old + 2 * 86400, target: "recent.acme.com" }) + "\n")
  serve(dir, "hackerone", [h1("acme", ["acme.com", "*.acme.com", "fresh.acme.com"])])
  const o = M.parseOutput(check(dir, "force"))
  assert.deepStrictEqual(o.rows.map(r => r.target).sort(), ["fresh.acme.com", "recent.acme.com"])
})

test("settings written by the widget come back with the output", () => {
  const dir = sandbox()
  const d = path.join(dir, "state", "io.github.taatzone.scopewatch")
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, "settings.json"), M.settingsJson(M.setFlag(M.parseSettings(""), "paidOnly", false)) + "\n")
  const o = M.parseOutput(check(dir, "read"))
  assert.strictEqual(o.settings.paidOnly, false)
  assert.ok(!fs.existsSync(path.join(dir, "calls")))
})

test("the extractor reads the real platform files", () => {
  // One program from each platform as bounty-targets-data had it.
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "real-programs.json"), "utf8"))
  for (const p of M.PLATFORMS) {
    const out = cp.execFileSync("jq", ["-r", "--arg", "p", p, "-f", path.join(ROOT, "extract.jq")], { input: JSON.stringify(real[p]), encoding: "utf8" })
    const rows = out.trim().split("\n")
    assert.ok(rows.length > 0, p)
    for (const r of rows) {
      const f = r.split("\t")
      assert.strictEqual(f.length, 6, r)
      assert.strictEqual(f[0], p)
      assert.ok(M.safeUrl(p, f[2]) !== "", p + " url " + f[2])
    }
  }
})

test("paused: no download at all, whatever mode is asked for", () => {
  const dir = sandbox()
  serveAll(dir)
  const sd = path.join(dir, "state", "io.github.taatzone.scopewatch")
  fs.mkdirSync(sd, { recursive: true })
  fs.writeFileSync(path.join(sd, "settings.json"), M.settingsJson(Object.assign(M.parseSettings(""), { paused: true })) + "\n")
  for (const mode of ["auto", "force"]) {
    const o = M.parseOutput(check(dir, mode))
    assert.strictEqual(o.ok.length + o.failed.length, 0, mode)
  }
  assert.ok(!fs.existsSync(path.join(dir, "calls")), "curl was never run")
  // unpaused, it downloads again
  fs.writeFileSync(path.join(sd, "settings.json"), M.settingsJson(M.parseSettings("")) + "\n")
  assert.strictEqual(M.parseOutput(check(dir, "force")).ok.length, 4)
})

test("links planted at the paths it writes are replaced, never written through", () => {
  const dir = sandbox()
  serveAll(dir)
  const sd = path.join(dir, "state", "io.github.taatzone.scopewatch")
  fs.mkdirSync(sd, { recursive: true })
  const victim = path.join(dir, "victim")
  fs.writeFileSync(victim, "precious\n")
  for (const name of ["lock", "last", "seen.tsv", "inbox.tsv", "settings.json.tmp"]) fs.symlinkSync(victim, path.join(sd, name))
  const o = M.parseOutput(check(dir, "force"))
  assert.strictEqual(o.ok.length, 4)
  assert.strictEqual(fs.readFileSync(victim, "utf8"), "precious\n")
  for (const name of ["last", "seen.tsv", "inbox.tsv"]) assert.ok(!fs.lstatSync(path.join(sd, name)).isSymbolicLink(), name)
  assert.throws(() => fs.lstatSync(path.join(sd, "lock")), "old lock link removed")
  assert.deepStrictEqual(fs.readdirSync(sd).filter(n => n.startsWith(".tmp.")), [], "no temp folder left")
  // a state folder that is itself a link is refused
  const dir2 = sandbox()
  serveAll(dir2)
  fs.mkdirSync(path.join(dir2, "state"))
  fs.mkdirSync(path.join(dir2, "elsewhere"))
  fs.symlinkSync(path.join(dir2, "elsewhere"), path.join(dir2, "state", "io.github.taatzone.scopewatch"))
  assert.strictEqual(check(dir2, "force"), "")
  assert.deepStrictEqual(fs.readdirSync(path.join(dir2, "elsewhere")), [])
})

test("settings are saved by check.sh, never through a planted link", () => {
  const save = (dir, json) => cp.spawnSync(path.join(ROOT, "check.sh"), ["save", json], {
    encoding: "utf8", env: { PATH: process.env.PATH, XDG_STATE_HOME: path.join(dir, "state"), HOME: dir } })
  const name = "io.github.taatzone.scopewatch"
  const json = M.settingsJson(Object.assign(M.parseSettings(""), { paused: true }))
  // a fresh start: the folder is made, and nothing is printed or left behind
  const dir = sandbox()
  let r = save(dir, json)
  assert.deepStrictEqual([r.status, r.stdout], [0, ""])
  const sd = path.join(dir, "state", name)
  assert.deepStrictEqual(fs.readdirSync(sd), ["settings.json"])
  assert.strictEqual(M.parseOutput(check(dir, "read")).settings.paused, true)
  // settings.json itself a link: replaced, not followed
  const victim = path.join(dir, "victim")
  fs.writeFileSync(victim, "precious\n")
  fs.rmSync(path.join(sd, "settings.json"))
  fs.symlinkSync(victim, path.join(sd, "settings.json"))
  assert.strictEqual(save(dir, json).status, 0)
  assert.strictEqual(fs.readFileSync(victim, "utf8"), "precious\n")
  assert.ok(!fs.lstatSync(path.join(sd, "settings.json")).isSymbolicLink())
  // the state folder a link: refused, and the settings.json it leads to is safe
  const dir2 = sandbox()
  const other = path.join(dir2, "other-app")
  fs.mkdirSync(path.join(dir2, "state"))
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, "settings.json"), "precious\n")
  fs.symlinkSync(other, path.join(dir2, "state", name))
  assert.strictEqual(save(dir2, json).status, 1)
  assert.strictEqual(fs.readFileSync(path.join(other, "settings.json"), "utf8"), "precious\n")
  assert.deepStrictEqual(fs.readdirSync(other), ["settings.json"])
})

console.log(passed + " tests passed")
