.pragma library

// Pure logic for Scope Watch, kept free of QML so the tests in tests/ can run
// it under node. Everything here reads text that came from the network or
// from a file: it is bounded and checked, and nothing throws on bad input.
//
// check.sh does the downloading and the comparing. What it prints is:
//   OK|FAIL <tab> platform      for each download
//   BASELINE <tab> platform <tab> n, NEW <tab> n
//   LAST <tab> epoch, KNOWN <tab> n, SETTINGS <tab> json
//   --8<--
//   rows: when platform program url target type paid(1/0) newProgram(1/0)

var PLATFORMS = ["hackerone", "bugcrowd", "intigriti", "yeswehack"]
var NAMES = { hackerone: "HackerOne", bugcrowd: "Bugcrowd", intigriti: "Intigriti", yeswehack: "YesWeHack" }
var HOSTS = {
  hackerone: "https://hackerone.com/",
  bugcrowd: "https://bugcrowd.com/",
  intigriti: "https://www.intigriti.com/",
  yeswehack: "https://yeswehack.com/"
}

var INTERVAL = 180        // minutes between checks
var MIN_AGE = 30          // minutes: a check sooner than this reads what's saved
var SECTION = "--8<--"
var MAX_INPUT = 6500000   // characters of output accepted (check.sh cuts at 6 MB)
var MAX_LINE = 1500
var MAX_ROWS = 20000
var MAX_GROUPS = 300
var MAX_FOLLOW = 500
var MAX_DISMISSED = 500
var SHOW_TARGETS = 12     // targets listed in the card per program

var DEFAULTS = { paidOnly: true, followOnly: false, paused: false, seenUntil: 0, follow: [], dismissed: {} }

// Control and formatting characters (bidi overrides among them) become
// spaces, and the text is cut to max.
function clean(s, max) {
  if (typeof s !== "string") return ""
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, max)
}

// A program's link, only if it points at its own platform's site and has
// nothing in it a URL shouldn't.
function safeUrl(platform, url) {
  if (typeof url !== "string" || url.length > 300 || !HOSTS.hasOwnProperty(platform)) return ""
  if (url.indexOf(HOSTS[platform]) !== 0) return ""
  if (!/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._~:\/?#@!$&'()*+,;=%-]*$/.test(url)) return ""
  return url
}

function isPlatform(p) { return PLATFORMS.indexOf(p) >= 0 }

function parseSettings(text) {
  var s = { paidOnly: DEFAULTS.paidOnly, followOnly: DEFAULTS.followOnly, paused: DEFAULTS.paused, seenUntil: 0, follow: [], dismissed: {} }
  var data = null
  try { data = JSON.parse(String(text || "").slice(0, 65536)) } catch (e) { return s }
  if (!data || typeof data !== "object" || Array.isArray(data)) return s
  if (typeof data.paidOnly === "boolean") s.paidOnly = data.paidOnly
  if (typeof data.followOnly === "boolean") s.followOnly = data.followOnly
  if (typeof data.paused === "boolean") s.paused = data.paused
  if (typeof data.seenUntil === "number" && isFinite(data.seenUntil) && data.seenUntil > 0) s.seenUntil = Math.floor(data.seenUntil)
  if (Array.isArray(data.follow)) {
    for (var i = 0; i < data.follow.length && s.follow.length < MAX_FOLLOW; i++) {
      var k = data.follow[i]
      if (typeof k === "string" && k.length <= 320 && validKey(k) && s.follow.indexOf(k) < 0) s.follow.push(k)
    }
  }
  if (data.dismissed && typeof data.dismissed === "object" && !Array.isArray(data.dismissed)) {
    var n = 0
    for (var key in data.dismissed) {
      if (!data.dismissed.hasOwnProperty(key) || n >= MAX_DISMISSED) continue
      var v = data.dismissed[key]
      if (validKey(key) && typeof v === "number" && isFinite(v) && v > 0) { s.dismissed[key] = Math.floor(v); n++ }
    }
  }
  return s
}

// A program is known by "platform url".
function validKey(k) {
  var sp = k.indexOf(" ")
  return sp > 0 && safeUrl(k.slice(0, sp), k.slice(sp + 1)) !== ""
}

function settingsJson(s) {
  var dismissed = {}
  for (var k in s.dismissed) if (s.dismissed.hasOwnProperty(k) && s.dismissed[k] > s.seenUntil) dismissed[k] = s.dismissed[k]
  return JSON.stringify({ paidOnly: !!s.paidOnly, followOnly: !!s.followOnly, paused: !!s.paused, seenUntil: s.seenUntil || 0, follow: s.follow.slice(0, MAX_FOLLOW), dismissed: dismissed })
}

function copySettings(s) { return parseSettings(settingsJson(s)) }

function parseOutput(text) {
  var out = { ok: [], failed: [], baseline: 0, fresh: -1, last: 0, known: 0, settings: parseSettings(""), rows: [] }
  if (typeof text !== "string") return out
  var lines = text.slice(0, MAX_INPUT).split("\n")
  var i = 0
  for (; i < lines.length; i++) {
    var line = lines[i]
    if (line === SECTION) { i++; break }
    var tab = line.indexOf("\t")
    var tag = tab < 0 ? line : line.slice(0, tab)
    var rest = tab < 0 ? "" : line.slice(tab + 1)
    if (tag === "OK" && isPlatform(rest)) out.ok.push(rest)
    else if (tag === "FAIL" && isPlatform(rest)) out.failed.push(rest)
    else if (tag === "BASELINE") {
      var b = rest.split("\t")
      if (b.length === 2 && isPlatform(b[0]) && /^\d{1,7}$/.test(b[1])) out.baseline += parseInt(b[1], 10)
    }
    else if (tag === "NEW" && /^\d{1,7}$/.test(rest)) out.fresh = parseInt(rest, 10)
    else if (tag === "LAST" && /^\d{1,12}$/.test(rest)) out.last = parseInt(rest, 10)
    else if (tag === "KNOWN" && /^\d{1,8}$/.test(rest)) out.known = parseInt(rest, 10)
    else if (tag === "SETTINGS") out.settings = parseSettings(rest)
  }
  for (; i < lines.length && out.rows.length < MAX_ROWS; i++) {
    var r = parseRow(lines[i])
    if (r) out.rows.push(r)
  }
  return out
}

function parseRow(line) {
  if (typeof line !== "string" || line.length === 0 || line.length > MAX_LINE) return null
  var f = line.split("\t")
  if (f.length !== 8 || !/^\d{9,12}$/.test(f[0]) || !isPlatform(f[1])) return null
  if (!/^[01]$/.test(f[6]) || !/^[01]$/.test(f[7])) return null
  var target = clean(f[4], 400)
  var name = clean(f[2], 200)
  var url = safeUrl(f[1], f[3])
  if (target === "" || (name === "" && url === "")) return null
  return {
    when: parseInt(f[0], 10),
    platform: f[1],
    name: name || url,
    url: url,
    key: url !== "" ? f[1] + " " + url : f[1] + "  " + name,
    target: target,
    type: clean(f[5], 40).toLowerCase(),
    paid: f[6] === "1",
    newProgram: f[7] === "1"
  }
}

// What the card shows: new targets since "Got it", filtered, by program,
// followed programs first, then brand-new programs, then the newest.
function groups(rows, s) {
  var byKey = {}
  var list = []
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r.when <= s.seenUntil) continue
    if (s.dismissed.hasOwnProperty(r.key) && r.when <= s.dismissed[r.key]) continue
    if (s.paidOnly && !r.paid) continue
    var followed = s.follow.indexOf(r.key) >= 0
    if (s.followOnly && !followed && !r.newProgram) continue
    var g = byKey[r.key]
    if (!g) {
      if (list.length >= MAX_GROUPS) continue
      g = byKey[r.key] = { key: r.key, platform: r.platform, name: r.name, url: r.url, followed: followed, newProgram: false, paid: false, when: 0, targets: [], seen: {} }
      list.push(g)
    }
    if (g.seen.hasOwnProperty(r.target)) continue
    g.seen[r.target] = true
    g.targets.push({ target: r.target, type: r.type, paid: r.paid })
    if (r.newProgram) g.newProgram = true
    if (r.paid) g.paid = true
    if (r.when > g.when) g.when = r.when
  }
  for (var j = 0; j < list.length; j++) delete list[j].seen
  list.sort(function(a, b) {
    if (a.followed !== b.followed) return a.followed ? -1 : 1
    if (a.newProgram !== b.newProgram) return a.newProgram ? -1 : 1
    if (a.when !== b.when) return b.when - a.when
    if (a.targets.length !== b.targets.length) return b.targets.length - a.targets.length
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
  return list
}

function totals(list) {
  var t = { programs: list.length, targets: 0, newPrograms: 0, followed: 0 }
  for (var i = 0; i < list.length; i++) {
    t.targets += list[i].targets.length
    if (list[i].newProgram) t.newPrograms++
    if (list[i].followed) t.followed++
  }
  return t
}

// One target a line, ready for httpx or a scope file.
function targetsText(g) {
  return g.targets.map(function(t) { return t.target }).join("\n")
}

function newest(rows) {
  var m = 0
  for (var i = 0; i < rows.length; i++) if (rows[i].when > m) m = rows[i].when
  return m
}

function gotIt(s, rows) {
  var n = copySettings(s)
  n.seenUntil = Math.max(s.seenUntil, newest(rows))
  n.dismissed = {}
  return n
}

function dismiss(s, g) {
  var n = copySettings(s)
  if (validKey(g.key)) n.dismissed[g.key] = Math.max(g.when, n.dismissed[g.key] || 0)
  return n
}

function setFollow(s, key, on) {
  var n = copySettings(s)
  var at = n.follow.indexOf(key)
  if (on && at < 0 && validKey(key) && n.follow.length < MAX_FOLLOW) n.follow.push(key)
  if (!on && at >= 0) n.follow.splice(at, 1)
  return n
}

function setFlag(s, name, value) {
  var n = copySettings(s)
  if (name === "paidOnly" || name === "followOnly" || name === "paused") n[name] = !!value
  return n
}
