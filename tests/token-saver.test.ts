import { test, expect, mock } from 'claude-code/testing'

import type { On } from 'claude-code'

// The engine's world beneath the plugin: store in memory, files captured, status ignored.
function world(on: On, env: Record<string, string> = {}) {
  mock.store(on)
  mock.env(on, env)
  const files = new Map<string, string>()
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  return files
}

const bash = (stdout: string) => () => ({ result: { stdout, stderr: '', interrupted: false } })

test('trims long Bash output and keeps a full copy on disk', async ($, on) => {
  const files = world(on)
  const big = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n')
  on('tool.call', { tool: 'Bash' }, bash(big))
  const out = ((await $.tool.call({ tool: 'Bash', command: 'seq 500' })) as any).result.stdout as string
  expect(out).toContain('line 0')
  expect(out).toContain('line 499')
  expect(out).toContain('lines omitted')
  const path = /full output in (\S+)/.exec(out)![1]!
  const norm = (p: string) => p.replace(/\\/g, '/') // engine may write with OS separators
  expect([...files].find(([k]) => norm(k) === norm(path))?.[1]).toContain('line 250')
})

test('cleans colours, progress bars and repeats without trimming short output', async ($, on) => {
  world(on)
  const raw = '\x1b[32mok\x1b[0m\n10%\r50%\r100%\n' + 'same\n'.repeat(50) + 'end'
  on('tool.call', { tool: 'Bash' }, bash(raw))
  const out = ((await $.tool.call({ tool: 'Bash', command: 'x' })) as any).result.stdout as string
  expect(out).toBe('ok\n100%\nsame\n[↑ repeated 49 more times]\nend')
})

test('code mode: a script gets Bash output untouched', async ($, on) => {
  const files = world(on, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' })
  const raw = '\x1b[32mok\x1b[0m\n' + 'same\n'.repeat(500) + 'end'
  on('tool.call', { tool: 'Bash' }, bash(raw))
  const out = ((await $.tool.call({ tool: 'Bash', command: 'x' })) as any).result.stdout as string
  expect(out).toBe(raw)
  expect(files.size).toBe(0)
})

test('code mode set to 0 still trims', async ($, on) => {
  world(on, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0' })
  on('tool.call', { tool: 'Bash' }, bash(Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n')))
  const out = ((await $.tool.call({ tool: 'Bash', command: 'x' })) as any).result.stdout as string
  expect(out).toContain('lines omitted')
})

test('shows the lifetime savings when a session starts', async ($, on) => {
  mock.store(on, { lifetime: 4000 })
  const shown: unknown[] = []
  on('ui.status', (_, e) => {
    shown.push(e.text)
    return { value: undefined }
  })
  on('command.register', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(shown).toEqual(['🪙 ~1,000 tokens saved in all sessions'])
})

test('blocks reading a lockfile whole but allows a ranged read', async ($, on) => {
  world(on)
  on('tool.call', { tool: 'Read' }, () => ({
    result: { type: 'text', file: { filePath: 'x', content: 'a', numLines: 1, startLine: 1, totalLines: 1 } },
  }))
  const r = (await $.tool.call({ tool: 'Read', file_path: '/repo/package-lock.json' })) as any
  expect(String(r.deny ?? r.text)).toContain('token-saver')
  const ok = (await $.tool.call({ tool: 'Read', file_path: '/repo/package-lock.json', offset: 1, limit: 10 })) as any
  expect(ok.deny).toBeUndefined()
  expect(ok.isError).toBeUndefined()
})

test('keeps error lines from the omitted middle of a trimmed output', async ($, on) => {
  world(on)
  const lines = Array.from({ length: 500 }, (_, i) => `line ${i}`)
  lines[250] = 'src/main.c:42: error: boom'
  on('tool.call', { tool: 'Bash' }, bash(lines.join('\n')))
  const out = ((await $.tool.call({ tool: 'Bash', command: 'make' })) as any).result.stdout as string
  expect(out).toContain('src/main.c:42: error: boom')
  expect(out).toContain('line 251') // context around the error
  expect(out).not.toContain('line 260')
})

const run = async ($: any, on: any, text: string) => {
  world(on)
  on('tool.call', { tool: 'Bash' }, bash(text))
  return ((await $.tool.call({ tool: 'Bash', command: 'make' })) as any).result.stdout as string
}

test('compiler flags like -Werror do not crowd out the real error, which keeps its context', async ($, on) => {
  const lines = Array.from({ length: 500 }, (_, i) => `gcc -Wall -Werror -Wno-error=unused -c f${i}.c`)
  lines[299] = 'f299.c: In function main:'
  lines[300] = 'f299.c:7:5: error: expected ; before return'
  lines[301] = '    7 |     return 0'
  const out = await run($, on, lines.join('\n'))
  expect(out).toContain('f299.c: In function main:')
  expect(out).toContain('error: expected ; before return')
  expect(out).toContain('    7 |     return 0')
  expect(out).not.toContain('f100.c')
})

test('errors win over a flood of warnings in the omitted middle', async ($, on) => {
  const lines = Array.from({ length: 500 }, (_, i) => (i > 40 && i < 400 ? `npm WARN deprecated pkg${i}` : `line ${i}`))
  lines[420 - 100] = 'npm ERR! code ERESOLVE'
  lines[200] = 'TypeError: cannot read x'
  const out = await run($, on, lines.join('\n'))
  expect(out).toContain('npm ERR! code ERESOLVE')
  expect(out).toContain('TypeError: cannot read x')
})

test('wide lines still keep the rescued error and the last line within budget', async ($, on) => {
  const lines = Array.from({ length: 500 }, (_, i) => `step ${i} ` + 'x'.repeat(300))
  lines[250] = 'fatal: boom'
  const out = await run($, on, lines.join('\n'))
  expect(out).toContain('fatal: boom')
  expect(out).toContain('step 499 ')
  expect(out.length).toBeLessThan(11_000)
})

test('never blocks logs and test reports, even inside build/out/target', async ($, on) => {
  world(on)
  on('tool.call', { tool: 'Read' }, () => ({
    result: { type: 'text', file: { filePath: 'x', content: 'a', numLines: 1, startLine: 1, totalLines: 1 } },
  }))
  for (const file_path of ['/repo/build/test.log', '/repo/out/crash.LOG', '/repo/target/surefire-reports/FooTest.txt', '/repo/build/test-results/TEST-x.xml']) {
    const r = (await $.tool.call({ tool: 'Read', file_path })) as any
    expect(r.deny).toBeUndefined()
  }
  const map = (await $.tool.call({ tool: 'Read', file_path: '/repo/build/firmware.map' })) as any
  expect(String(map.deny)).toContain('Grep')
})

// A project root holding a graphify graph of `nodes` nodes (0 = no graph).
function graph(on: any, nodes: number) {
  on('session.root', () => ({ value: '/repo' }))
  on('fs.exists', () => ({ value: nodes > 0 }))
  const text = JSON.stringify({ nodes: Array.from({ length: nodes }, (_, i) => ({ id: i })), links: [] })
  on('fs.stat', () => ({ value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false } }))
  on('fs.read', () => ({ value: text }))
  on('tool.call', { tool: 'Grep' }, () => ({ result: { numFiles: 0, filenames: [] } }))
}

test('asks for a graphify query before the first Grep of a session with a large graph, once', async ($, on) => {
  world(on)
  graph(on, 300)
  const first = (await $.tool.call({ tool: 'Grep', pattern: 'trim' })) as any
  expect(String(first.deny)).toContain('graphify query')
  const second = (await $.tool.call({ tool: 'Grep', pattern: 'trim' })) as any
  expect(second.deny).toBeUndefined()
})

test('a graphify query run through Bash satisfies the graph-first rule', async ($, on) => {
  world(on)
  graph(on, 300)
  on('tool.call', { tool: 'Bash' }, bash('NODE trim()'))
  await $.tool.call({ tool: 'Bash', command: 'graphify query "trim rescue"' })
  const r = (await $.tool.call({ tool: 'Grep', pattern: 'trim' })) as any
  expect(r.deny).toBeUndefined()
})

test('small graphs and projects without a graph never gate Grep', async ($, on) => {
  world(on)
  graph(on, 39)
  const r = (await $.tool.call({ tool: 'Grep', pattern: 'trim' })) as any
  expect(r.deny).toBeUndefined()
})

const TRIMMED = 'Trimmed Bash output says where the full copy is: Grep that file instead of re-running the command.'
const SCRIPTED = 'Only what a script returns or logs costs tokens: filter inside the script, return just the lines you need, and keep long output in a variable.'
const HEAD =
  'Token budget: answer briefly; do not restate the request or repeat code you just wrote. ' +
  'Grep/Glob before Read; Read large files with offset/limit. Filter noisy commands (head, tail, grep, -q). '

const PROMPT = { model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] }

async function sections($: any, on: any, env: Record<string, string>) {
  world(on, env)
  on('prompt.compose', () => ({ sections: [{ id: 'core', scope: 'shared', text: 'core' }] }))
  const r = (await $.prompt.compose(PROMPT)) as { sections: { id: string; text: string }[] }
  return Object.fromEntries(r.sections.map(s => [s.id, s.text]))
}

test('outside code mode the prompt says where trimmed output went', async ($, on) => {
  const s = await sections($, on, {})
  expect(s['token-saver:base']).toBe(HEAD + TRIMMED)
})

test('code mode: the prompt says to filter inside the script', async ($, on) => {
  const s = await sections($, on, { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' })
  expect(s['token-saver:base']).toBe(HEAD + SCRIPTED)
  expect(s['core']).toBe('core')
})

test('a failing env read still composes every section', async ($, on) => {
  on('env.get', () => {
    throw new Error('no env')
  })
  on('prompt.compose', () => ({ sections: [{ id: 'core', scope: 'shared', text: 'core' }] }))
  const r = (await $.prompt.compose(PROMPT)) as { sections: { id: string; text: string }[] }
  expect(r.sections.map(s => s.id)).toEqual(['core', 'token-saver:base', 'token-saver:route'])
})

// Which of these paths the plugin refuses to Read whole, with the project rooted at `root`.
async function denied($: any, on: any, paths: string[], root?: string) {
  world(on)
  if (root) on('session.root', () => ({ value: root }))
  on('tool.call', { tool: 'Read' }, () => ({
    result: { type: 'text', file: { filePath: 'x', content: 'a', numLines: 1, startLine: 1, totalLines: 1 } },
  }))
  const out: string[] = []
  for (const file_path of paths) if (((await $.tool.call({ tool: 'Read', file_path })) as any).deny !== undefined) out.push(file_path)
  return out
}

test('images and PDFs are never blocked; svg and lockfiles in build output still are', async ($, on) => {
  const media = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'pdf', 'PNG'].map(x => `/repo/tools/out/preview/a.${x}`)
  const others = ['/repo/tools/out/preview/a.svg', '/repo/tools/out/preview/yarn.lock']
  expect(await denied($, on, [...media, ...others])).toEqual(others)
})

test('directory names above the project root do not count', async ($, on) => {
  const inside = 'D:\\build\\app\\build\\x.js'
  const sibling = 'D:/build/app2/src/main.c'
  const outside = 'D:/other/node_modules/p/index.js'
  const paths = ['D:/build/app/src/main.c', 'd:\\BUILD\\App\\src\\main.c', inside, sibling, outside]
  expect(await denied($, on, paths, 'D:\\build\\app')).toEqual([inside, sibling, outside])
})

test('without a project root the whole path is tested', async ($, on) => {
  on('session.root', () => {
    throw new Error('no root')
  })
  expect(await denied($, on, ['/build/app/src/main.c'])).toEqual(['/build/app/src/main.c'])
})
