import type { Engine, Register } from 'claude-code'

// ─── Tunables ────────────────────────────────────────────────────────────────
const MAX_LINES = 120 // trim Bash output longer than this many lines…
const MAX_CHARS = 10_000 // …or this many characters
const HEAD_LINES = 40 // kept from the start
const TAIL_LINES = 60 // kept from the end (errors and summaries live here)
const KEEP_FILES = 20 // full outputs kept on disk, oldest overwritten
const RESCUE_LINES = 40 // lines rescued from the omitted middle: problem lines plus context
const CONTEXT = 2 // lines kept around each problem line (gcc carets, traceback frames)
const LINE_CAP = 500 // chars kept per line once output is trimmed

// Whole words only, so flags like -Werror / -Wno-error= / -fno-exceptions don't match.
const ERROR = /(?<![\w-])(?:errors?|fatal|fail(?:s|ed|ure)?|panic(?:ked)?|traceback|exception)(?![\w-])/i
const ERROR_TYPE = /[a-z](?:Error|Exception)\b|\bERR\b/ // TypeError, npm ERR! — case-sensitive on purpose
const WARN = /(?<![\w-])warn(?:ing)?(?![\w-])/i

// Never blocked, wherever they live: logs and test reports are debugging evidence; Grep and offset/limit can't read images or PDFs.
const EVIDENCE = /\.(log|txt|xml|png|jpe?g|gif|webp|bmp|pdf)$/i

// Never worth reading whole: lockfiles, minified/generated code, vendored deps, build output.
const BULKY =
  /(^|[\/\\])(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|poetry\.lock|uv\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|\.min\.(js|css)$|\.(map|lockb)$|(^|[\/\\])(node_modules|dist|build|out|\.next|\.nuxt|\.git|vendor|__pycache__|\.venv|coverage|target)[\/\\]/

// ─── System-prompt sections (kept tiny: they are sent every turn) ────────────
const BASE_TEXT =
  'Token budget: answer briefly; do not restate the request or repeat code you just wrote. ' +
  'Grep/Glob before Read; Read large files with offset/limit. Filter noisy commands (head, tail, grep, -q). '

const BASE = {
  id: 'token-saver:base',
  scope: 'session',
  text: BASE_TEXT + 'Trimmed Bash output says where the full copy is: Grep that file instead of re-running the command.',
} as const

// Code mode: Bash output is never trimmed, and only the script's own output reaches the model.
const BASE_CODE = {
  ...BASE,
  text: BASE_TEXT + 'Only what a script returns or logs costs tokens: filter inside the script, return just the lines you need, and keep long output in a variable.',
} as const

const ROUTE = {
  id: 'token-saver:route',
  scope: 'session',
  text:
    'Delegate to save tokens, but only when the material is large (roughly >150 lines in total, many files, or web pages); a short file is cheaper to Read yourself. ' +
    'Large reading → `token-saver:reader` (Haiku): give it the material AND the exact question; ' +
    'its brief cites path:line and quotes key items verbatim. When a detail matters, Read only the cited lines (offset/limit) or ask that same reader a follow-up via SendMessage; never re-read whole sources. ' +
    'Logs (build, test, runtime, serial) over ~150 lines that need understanding → `token-saver:reader` with `effort: "high"`: ask for a detailed summary (every error and warning quoted verbatim with path:line, the order of events, the likely cause marked as a guess); you review that summary before acting. ' +
    'Writing code + running tests → `token-saver:coder` (Sonnet) with goal, files, constraints, test command. You plan, then review its work before accepting it: re-run its test command yourself (print only pass/fail counts), and check test-file changes with `git diff` (no git → read the test files it listed). ' +
    'If it stopped stuck, diagnose and send that same coder one hint via SendMessage; if it fails again, fix it yourself. Do trivial tasks yourself.',
} as const

// ─── Output cleanup ──────────────────────────────────────────────────────────
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07/g

// Lossless-ish: drop colour codes, keep only the final state of \r progress
// bars, strip trailing spaces, collapse runs of identical lines.
function clean(text: string): string {
  const lines = text
    .replace(ANSI, '')
    .split('\n')
    .map(l => (l.includes('\r') ? l.slice(l.lastIndexOf('\r', l.length - 2) + 1) : l).trimEnd())
  const out: string[] = []
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!
    let j = i + 1
    while (j < lines.length && lines[j] === line) j++
    out.push(line)
    if (j - i > 2) out.push(`[↑ repeated ${j - i - 1} more times]`)
    else if (j - i === 2) out.push(line)
    i = j
  }
  return out.join('\n')
}

function isLong(text: string) {
  return text.length > MAX_CHARS || text.split('\n').length > MAX_LINES
}

const GAP = '[…]'
const size = (ls: string[]) => ls.reduce((n, l) => n + l.length + 1, 0)

// Lines from the start (or end) until the char budget runs out.
function take(ls: string[], budget: number, fromEnd: boolean): string[] {
  const out: string[] = []
  for (const l of fromEnd ? [...ls].reverse() : ls) {
    if ((budget -= l.length + 1) < 0) break
    out.push(l)
  }
  return fromEnd ? out.reverse() : out
}

// Build logs bury the real error mid-output: keep error lines (then warnings, if room) with context.
function rescue(lines: string[], from: number, to: number): string[] {
  const keep = new Set<number>()
  const isError = (l: string) => ERROR.test(l) || ERROR_TYPE.test(l)
  for (const hit of [isError, (l: string) => WARN.test(l)])
    for (let i = from; i < to && keep.size < RESCUE_LINES; i++)
      if (hit(lines[i]!)) for (let k = Math.max(from, i - CONTEXT); k <= Math.min(to - 1, i + CONTEXT); k++) keep.add(k)
  const out: string[] = []
  let prev = from - 1
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== prev + 1) out.push(GAP)
    out.push(lines[i]!)
    prev = i
  }
  if (out.length && prev !== to - 1) out.push(GAP)
  return out
}

function trim(text: string, savedTo: string): string {
  const footer = `[token-saver: output trimmed; full output in ${savedTo} — Grep or Read it with offset/limit]`
  const lines = text.split('\n')
  if (lines.length <= HEAD_LINES + TAIL_LINES) {
    // Few but very long lines (e.g. one-line JSON): keep both ends by chars.
    const half = Math.floor(MAX_CHARS / 2)
    return `${text.slice(0, half)}\n[… ${text.length - MAX_CHARS} chars omitted …]\n${text.slice(-half)}\n${footer}`
  }
  const capped = lines.map(l => (l.length > LINE_CAP ? `${l.slice(0, LINE_CAP)} [… ${l.length - LINE_CAP} chars]` : l))
  const tailFrom = capped.length - TAIL_LINES
  // Char budget by priority: rescued problems, then the tail (summaries, final errors), then the head.
  const mid = take(rescue(capped, HEAD_LINES, tailFrom), MAX_CHARS * 0.4, false)
  const tail = take(capped.slice(tailFrom), MAX_CHARS * 0.8 - size(mid), true)
  const head = take(capped.slice(0, HEAD_LINES), MAX_CHARS - size(mid) - size(tail), false)
  const rescued = mid.filter(l => l !== GAP).length
  const omitted = capped.length - head.length - tail.length - rescued
  const note = `[… ${omitted} lines omitted${rescued ? `; ${rescued} error/warning line(s) and context kept below` : ''} …]`
  return [...head, note, ...mid, ...tail, footer].join('\n')
}

// ─── State ───────────────────────────────────────────────────────────────────
type Mode = 'normal' | 'safe' // safe = clean only, never trim
let mode: Mode = 'normal'
let route = true
let session = { chars: 0, trimmed: 0, blocked: 0 }
let lifetime = 0
let slot = 0
let graphFirst = true // ask for one graphify query before the first Grep/Glob of a session
let located = false // a graphify query/path/explain ran (or was asked for) this session
let bigGraph: Promise<boolean> | undefined

const tok = (chars: number) => Math.round(chars / 4).toLocaleString()

async function isCodeMode($: Engine): Promise<boolean> {
  return /^(1|true|yes|on)$/i.test((await $.env.get('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE')) ?? '')
}

// Bulky directory names count only below the project root: the project itself may live under build/.
async function belowRoot($: Engine, path: string): Promise<string> {
  const slashed = (p: string) => p.replace(/\\/g, '/')
  const root = slashed(await $.session.root().catch(() => '')).replace(/\/+$/, '')
  const inside = root !== '' && slashed(path).toLowerCase().startsWith(`${root.toLowerCase()}/`)
  return inside ? slashed(path).slice(root.length) : path
}

const GRAPH_MIN_NODES = 200 // smaller repos: Grep is as cheap as the graph
const GRAPH_QUERY = /\bgraphify(?:\.exe)?\s+(?:query|path|explain)\b/i

async function hasBigGraph($: Engine): Promise<boolean> {
  const path = `${await $.session.root()}/graphify-out/graph.json`
  if (!(await $.fs.exists(path))) return false
  if ((await $.fs.stat(path)).size >= 4 * 1024 * 1024) return true // past $.fs.read's limit: certainly big
  return (JSON.parse(await $.fs.read(path)).nodes?.length ?? 0) >= GRAPH_MIN_NODES
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    mode = (await $.store.get('mode')) === 'safe' ? 'safe' : 'normal'
    route = (await $.store.get('route')) !== false
    lifetime = Number((await $.store.get('lifetime')) ?? 0)
    slot = Number((await $.store.get('slot')) ?? 0)
    graphFirst = (await $.store.get('graph')) !== false
    located = false
    bigGraph = undefined
    await $.command.register({
      name: 'token-saver',
      description: 'Stats, or: safe | normal | route on|off | graph on|off',
    })
    // Code mode never trims, so without this the line would stay hidden all session.
    $.ui.status(`🪙 ~${tok(lifetime)} tokens saved in all sessions`)
    return next(e)
  })

  on('command.run', { command: 'token-saver' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'safe' || arg === 'normal') {
      mode = arg
      await $.store.set('mode', mode)
      return { text: mode === 'safe' ? 'token-saver: safe mode — output is cleaned, never trimmed.' : 'token-saver: normal mode — long output trimmed, full copy kept on disk.' }
    }
    if (arg === 'route on' || arg === 'route off') {
      route = arg === 'route on'
      await $.store.set('route', route)
      return { text: `token-saver: Haiku/Sonnet routing ${route ? 'on' : 'off'} (applies from the next turn).` }
    }
    if (arg === 'graph on' || arg === 'graph off') {
      graphFirst = arg === 'graph on'
      await $.store.set('graph', graphFirst)
      return { text: `token-saver: graphify-first ${graphFirst ? `on — one graphify query before the first Grep/Glob (graphs of ${GRAPH_MIN_NODES}+ nodes)` : 'off'}.` }
    }
    return {
      text: [
        `token-saver — mode: ${mode}, routing: ${route ? 'on' : 'off'}, graphify-first: ${graphFirst ? 'on' : 'off'}`,
        `This session: ~${tok(session.chars)} tokens saved · ${session.trimmed} outputs trimmed · ${session.blocked} bulky reads blocked`,
        `All sessions: ~${tok(lifetime)} tokens saved`,
        `Commands: /token-saver safe | normal | route on|off | graph on|off`,
      ].join('\n'),
    }
  })

  // 1. Short standing guidance, plus routing when on.
  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    const base = (await isCodeMode($).catch(() => false)) ? BASE_CODE : BASE
    const ours = route ? [base, ROUTE] : [base]
    return { sections: [...sections.filter(s => !s.id.startsWith('token-saver:')), ...ours] }
  })

  // 2. Clean every Bash output; trim long ones after saving the full copy.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    // Code mode: a script, not the model, reads this output; trimming would silently corrupt its data.
    if (await isCodeMode($)) return next(e)
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran
    const r = ran.result
    if (r.isImage || r.backgroundTaskId || r.persistedOutputPath) return ran

    let stdout = clean(r.stdout)
    let stderr = clean(r.stderr)
    if (mode === 'normal' && (isLong(stdout) || isLong(stderr))) {
      const path = `${$.plugin.root}/.out/bash-${slot}.log`
      slot = (slot + 1) % KEEP_FILES
      await $.store.set('slot', slot)
      await $.fs.write(path, `$ ${e.command}\n\n--- stdout ---\n${r.stdout}\n\n--- stderr ---\n${r.stderr}\n`)
      if (isLong(stdout)) stdout = trim(stdout, path)
      if (isLong(stderr)) stderr = trim(stderr, path)
      session.trimmed++
    }

    const saved = r.stdout.length + r.stderr.length - stdout.length - stderr.length
    if (saved < 100) return ran // not worth replacing core's result
    session.chars += saved
    lifetime += saved
    await $.store.set('lifetime', lifetime)
    $.ui.status(`🪙 ~${tok(session.chars)} tokens saved`)
    return { result: { ...r, stdout, stderr }, context: ran.context }
  }).catch(($, e, next) => next(e)) // any failure: the untouched result

  // 3. Refuse whole-file reads of bulky generated files.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    if (e.offset !== undefined || e.limit !== undefined || !BULKY.test(e.file_path) || EVIDENCE.test(e.file_path)) return next(e)
    if (!BULKY.test(await belowRoot($, e.file_path))) return next(e)
    session.blocked++
    $.ui.status(`🪙 ~${tok(session.chars)} tokens saved · blocked ${session.blocked} bulky read(s)`)
    return { deny: `token-saver: ${e.file_path} is generated/bulky. Grep it for what you need (an error, symbol, section or key), or Read with offset+limit.` }
  })

  // 4. Graph first: one graphify query before the first Grep/Glob of a session.
  on('tool.call', async ($, e, next) => {
    if (e.tool.startsWith('mcp__graphify__') || (e.tool === 'Bash' && GRAPH_QUERY.test(e.command))) located = true
    return next(e)
  })

  for (const tool of ['Grep', 'Glob'] as const) {
    on('tool.call', { tool }, async ($, e, next) => {
      if (!graphFirst || located) return next(e)
      bigGraph ??= hasBigGraph($).catch(() => false) // unreadable graph: never gate
      if (!(await bigGraph)) return next(e)
      located = true // ask once; after that the model picks the tool
      return {
        deny:
          'token-saver: this project has a graphify graph. Locate code first with `graphify query "<function, file or error text>"` ' +
          '(code names from the task, stack trace or log, not descriptions), then Grep/Read only what it points to. Asked once per session.',
      }
    })
  }
}
