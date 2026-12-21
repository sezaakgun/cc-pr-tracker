import { expect, mock, test } from 'claude-code/testing'

// The hooks against the engine: everything beneath the plugin is answered here, gh included.

const PR = 'https://github.com/org/repo/pull/7'
const TOOL = 'mcp__cc-pr-tracker__pr_status'

const run = (name: string, conclusion: string | null, isRequired = true) => ({
  __typename: 'CheckRun', name, isRequired,
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion,
  detailsUrl: `https://ci.example.com/${name}`, startedAt: '2026-10-05T10:00:00Z',
  checkSuite: { app: { slug: 'github-actions' }, workflowRun: { event: 'pull_request', workflow: { name: 'ci' } } },
})
const gql = (pr: Record<string, unknown> = {}, checks = [run('lint', null)]) => JSON.stringify({
  data: { repository: { pullRequest: {
    number: 7, title: 'Fix it', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED',
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
    ...pr,
  } } },
})

// the engine beneath the plugin; `w` records what the plugin did and `w.response` is what gh prints
// `old`: a build before 2.1.289, where $.session.root and $.ui.copy answer nothing
// `env`: the session's environment; `accounts`: the github.com accounts gh is logged in to, the active one first
function world(on: any, store: Record<string, unknown> = {}, { old = false, env = {} as Record<string, string>, accounts = [] as string[] } = {}) {
  const w = { gh: 0, glab: 0, toasts: [] as string[], response: gql(), logs: [] as string[], opened: [] as Record<string, unknown>[], closed: [] as string[], copied: [] as { text: string; surface?: string }[], copyResult: { isCopied: true } as Record<string, unknown>, ghError: '', glabError: '', bashStdout: '', runs: [] as string[][], notes: [] as string[], surfaces: ['terminal'] as string[], status: [] as (string | undefined)[], hold: undefined as Promise<void> | undefined, surfacesHold: undefined as Promise<void> | undefined, state: undefined as unknown, sessionId: 's1', respond: (argv: string[]) => w.response, glabRespond: (_argv: string[]) => '{}', refuse: (_argv: string[], _token?: string) => '', accounts, active: accounts[0], tokenReads: 0, tokens: [] as (string | undefined)[], authRuns: [] as string[][], glabRefuse: (_argv: string[]) => '' }
  const clock = mock.clock(on)
  // $.store over `store` itself, so a test reads what the plugin wrote
  on('store.get', async (_$: unknown, e: any) => ({ value: store[e.key] }))
  on('store.set', async (_$: unknown, e: any) => { store[e.key] = e.value; return { value: undefined } })
  on('store.delete', async (_$: unknown, e: any) => { delete store[e.key]; return { value: undefined } })
  on('store.keys', async () => ({ value: Object.keys(store) }))
  mock.env(on, env)
  const ok = (value?: unknown) => async () => ({ value })
  for (const ev of ['session.start', 'session.end']) on(ev, async (_$: unknown, e: any) => e)
  on('turn.complete', async (_$: unknown, e: any) => ({ text: e.answer }))
  on('prompt.submit', async (_$: unknown, e: any) => ({ text: e.text }))
  on('config.set', async (_$: unknown, e: any) => ({ value: e.value }))
  on('fs.exists', ok(false))
  on('config.list', ok([]))
  on('config.describe', async (_$: unknown, e: any) => ({ label: e.label, description: e.description, isHidden: e.isHidden }))
  for (const tool of ['Bash', 'PowerShell']) on('tool.call', { tool }, async () => ({ result: { stdout: w.bashStdout, stderr: '', interrupted: false } }))
  if (!old) {
    on('session.root', ok('/repo'))
    on('session.id', async () => ({ value: w.sessionId }))
    on('state.get', async () => ({ value: { value: w.state, version: 0 } }))
    on('state.set', async (_$: unknown, e: any) => { w.state = e.value; return { value: { isSet: true, version: 1 } } })
    on('session.surfaces', async () => { if (w.surfacesHold) await w.surfacesHold; return { value: w.surfaces } })
    on('ui.status', async (_$: unknown, e: any) => { w.status.push(e.text); return { value: undefined } })
    on('command.register', async (_$: unknown, e: any) => ({ value: { command: e.name } }))
  }
  // a build that hands $.session.append to the test records the note here; 2.1.289 does not, and
  // the call fails beneath the plugin and is logged
  if (!old) on('session.append', async (_$: unknown, e: any, next: any) => { w.notes.push(e.message.content[0].text); return next(e) })
  on('tool.register', ok({ tool: TOOL }))
  on('process.run', async (_$: unknown, e: any) => {
    // gh auth answers from `accounts`, a token being the login and the read's number
    if (e.argv[0] === 'gh' && e.argv[1] === 'auth') {
      w.authRuns.push([...e.argv])
      if (e.argv[2] === 'token') {
        const login = e.argv[e.argv.indexOf('--user') + 1]
        if (!w.accounts.includes(login)) return { value: { stdout: '', stderr: `no oauth token found for github.com account ${login}`, exitCode: 1 } }
        return { value: { stdout: `tok-${login}-${++w.tokenReads}\n`, stderr: '', exitCode: 0 } }
      }
      const hosts = { 'github.com': w.accounts.map(login => ({ host: 'github.com', login, active: login === w.active, state: 'success' })) }
      return { value: { stdout: JSON.stringify({ hosts }), stderr: '', exitCode: 0 } }
    }
    w.runs.push([...e.argv])
    if (e.argv[0] === 'glab') {
      if (w.hold) await w.hold
      w.glab++
      const error = w.glabError || w.glabRefuse(e.argv)
      return { value: error ? { stdout: '', stderr: error, exitCode: 1 } : { stdout: w.glabRespond(e.argv), stderr: '', exitCode: 0 } }
    }
    if (e.argv[0] !== 'gh') return { value: { stdout: '', stderr: '', exitCode: 0 } }
    if (w.hold) await w.hold
    w.gh++
    const token = (e.init ?? e).env?.GH_TOKEN
    w.tokens.push(token)
    const error = w.ghError || w.refuse(e.argv, token)
    return { value: error ? { stdout: '', stderr: error, exitCode: 1 } : { stdout: w.respond(e.argv), stderr: '', exitCode: 0 } }
  })
  on('ui.close', async (_$: unknown, e: any) => { w.closed.push(e.id); return { value: undefined } })
  on('ui.open', async (_$: unknown, e: any) => { w.opened.push({ ...e }); return { value: undefined } })
  if (!old) on('ui.copy', async (_$: unknown, e: any) => { w.copied.push({ text: e.text, surface: e.surface }); return { value: w.copyResult } })
  // the engine's own drawing beneath the plugin's: nothing
  on('ui.render', async () => ({ type: 'Box', props: {}, children: [] }))
  on('ui.log', async (_$: unknown, e: any) => { w.logs.push(e.text); return { value: undefined } })
  on('ui.toast', async (_$: unknown, e: any) => { w.toasts.push(e.text); return { value: undefined } })
  return { w, clock }
}
const start = ($: any) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
const status = async ($: any, pr?: string) => ((await $.tool.call({ tool: TOOL, ...(pr ? { pr } : {}) })) as any).result as string

test('a prompt that is only a PR URL toggles the watch without a turn', async ($, on) => {
  const { w } = world(on)
  await start($)
  expect(await $.prompt.submit({ text: PR, wait: false })).toEqual({ drop: 'watching org/repo#7' })
  expect(w.gh).toBe(1)
  expect(await status($)).toContain('org/repo#7')
  expect(await $.prompt.submit({ text: ` ${PR} `, wait: false })).toEqual({ drop: 'stopped watching org/repo#7' })
  expect(await status($)).toContain('No PRs are watched')
})

test('a required check failing alerts and tells Claude, with the log link', async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(w.toasts).toEqual([]) // the first load never alerts
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.toasts).toEqual(['repo#7 lint: pending → fail'])
  // the note itself: claude plugin test on 2.1.289 never hands $.session.append to a test's hook, so
  // there the call fails beneath the plugin and is logged; its text is changeNote's, tested in register.test.ts
  expect(w.notes.some(n => n.includes('"lint" https://ci.example.com/lint')) || w.logs.some(l => l.includes('$.session.append'))).toBe(true)
  // a terminal draws the band, so the transcript and the status line stay clear
  expect(w.logs.filter(l => l.includes('repo#7'))).toEqual([])
  expect(w.status.filter(Boolean)).toEqual([])
})

test('Tell Claude about changes off: the toast stays, the note goes', { options: { notifyClaude: false } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.toasts.length).toBe(1)
  expect(w.notes).toEqual([])
  expect(w.logs.some(l => l.includes('$.session.append'))).toBe(false)
  expect(w.notes).toEqual([])
})

test('Alert on "failures only": a check passing does not alert', { options: { alertOn: 'failures only' } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({}, [run('lint', 'SUCCESS')])
  await clock.advance(60_000)
  expect(w.toasts).toEqual([])
  expect(await status($)).toContain('pass lint')
})

test('Poll every: the timer follows the setting', { options: { pollSeconds: 300 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await clock.advance(60_000)
  expect(w.gh).toBe(1)
  await clock.advance(240_000)
  expect(w.gh).toBe(2)
})

test('Poll every below 30 seconds polls every 30', { options: { pollSeconds: 5 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await clock.advance(29_000)
  expect(w.gh).toBe(1)
  await clock.advance(1_000)
  expect(w.gh).toBe(2)
})

test('pr_status polls GitHub when called', async ($, on) => {
  const { w } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' }, [run('lint', 'SUCCESS')])
  const text = await status($, 'org/repo#7')
  expect(w.gh).toBe(2)
  expect(text).toContain('merge clean')
  expect(text).toContain('pass lint https://ci.example.com/lint')
  expect(await status($, 'org/other#1')).toBe('org/other#1 is not watched. Watched: org/repo#7.')
})

test('a resumed session watches its stored PRs, minus merged ones', async ($, on) => {
  const merged = 'https://github.com/org/repo/pull/8'
  const { w } = world(on, { 'session:s1': { at: 0, prs: [{ url: PR, auto: false }, { url: merged, auto: false }] } })
  w.respond = argv => argv.includes('n=8') ? gql({ number: 8, state: 'MERGED' }) : w.response
  await start($)
  const text = await status($)
  expect(text).toContain('org/repo#7')
  expect(text).not.toContain('org/repo#8')
})

test('a new session in the same project starts empty, and stale sessions are pruned', async ($, on) => {
  const store: Record<string, unknown> = { 'session:old': { at: 0, prs: [{ url: PR }] }, 'session:recent': { at: 30 * 24 * 3600_000, prs: [{ url: PR }] }, 'watched:/repo': [{ url: PR }] }
  const { w, clock } = world(on, store)
  w.sessionId = 's2'
  await clock.advance(31 * 24 * 3600_000)
  await start($)
  expect(await status($)).toContain('No PRs are watched')
  expect(store['session:old']).toBeUndefined()
  expect(store['session:recent']).toBeDefined()
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect((store['session:s2'] as any).prs).toEqual([{ url: PR, auto: false }])
})

test('Remember "this project": a new session watches the project\'s PRs, stored before 0.4 too', { options: { remember: 'this project' } }, async ($, on) => {
  const { w } = world(on, { 'watched:/repo': [{ url: PR, auto: false }] })
  w.sessionId = 's2'
  await start($)
  expect(await status($)).toContain('org/repo#7')
})

test('switching Remember to "this project" in /config stores the list for the project at once', async ($, on) => {
  const store: Record<string, unknown> = {}
  world(on, store)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  await $.config.set({ key: 'cc-pr-tracker.remember', value: 'this project' } as any)
  expect((store['watched:/repo'] as any).prs.map((p: any) => p.url)).toEqual([PR])
})

test('/clear moves the list to the new session id, leaving the old one for a resume', async ($, on) => {
  const store: Record<string, unknown> = {}
  const { w } = world(on, store)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await $.turn.complete({ answer: 'Opened https://github.com/org/repo/pull/9 for you.' } as any)
  w.sessionId = 's2'
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as any)
  expect((store['session:s1'] as any).prs.length).toBe(2)
  expect((store['session:s2'] as any).prs.map((p: any) => p.url)).toEqual([PR])
})

test('/clear drops the PRs Claude brought in and keeps the pasted ones', async ($, on) => {
  world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await $.turn.complete({ answer: 'Opened https://github.com/org/repo/pull/9 for you.' } as any)
  expect(await status($)).toContain('org/repo#9')
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as any)
  const text = await status($)
  expect(text).toContain('org/repo#7')
  expect(text).not.toContain('org/repo#9')
})

test('Auto-watch off: a PR in Claude\'s answer is not watched', { options: { autoWatch: 'off' } }, async ($, on) => {
  world(on)
  await start($)
  await $.turn.complete({ answer: 'See https://github.com/org/repo/pull/9' } as any)
  expect(await status($)).toContain('No PRs are watched')
})

test('gh failing keeps the last values, marks the line and never alerts', async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.ghError = 'HTTP 502: Bad Gateway'
  await clock.advance(60_000)
  expect(w.toasts).toEqual([])
  const ui = await band($, 'terminal')
  expect(await texts(ui)).toContain('refresh failed')
  expect(await texts(ui)).toContain('blocked')
  // back with nothing changed since the last good poll: still no alert
  w.ghError = ''
  await clock.advance(60_000)
  expect(w.toasts).toEqual([])
  expect(await texts(ui)).not.toContain('refresh failed')
})

const ghPrCreate = ($: any) => $.tool.call({ tool: 'Bash', command: 'gh pr create --fill' })

test('the PR `gh pr create` prints is watched', async ($, on) => {
  const { w } = world(on)
  await start($)
  w.bashStdout = 'https://github.com/org/repo/pull/9\n'
  await ghPrCreate($)
  expect(await status($)).toContain('org/repo#9')
})

test('Auto-watch "gh pr create only": the created PR is watched, one in an answer is not', { options: { autoWatch: 'gh pr create only' } }, async ($, on) => {
  const { w } = world(on)
  await start($)
  await $.turn.complete({ answer: 'See https://github.com/org/repo/pull/8' } as any)
  w.bashStdout = 'https://github.com/org/repo/pull/9\n'
  await ghPrCreate($)
  const text = await status($)
  expect(text).toContain('org/repo#9')
  expect(text).not.toContain('org/repo#8')
})

test('Auto-watch off: not even the created PR is watched', { options: { autoWatch: 'off' } }, async ($, on) => {
  const { w } = world(on)
  await start($)
  w.bashStdout = 'https://github.com/org/repo/pull/9\n'
  await ghPrCreate($)
  expect(await status($)).toContain('No PRs are watched')
})

test('gh pr create through PowerShell is watched too', async ($, on) => {
  const { w } = world(on)
  await start($)
  w.bashStdout = 'https://github.com/org/repo/pull/9\r\n'
  await $.tool.call({ tool: 'PowerShell', command: 'gh pr create --fill' })
  expect(await status($)).toContain('org/repo#9')
})

// `gh pr view <n> --json url` answers with the URL; every other gh call is the poll
const lookups = (w: any) => w.runs.filter((a: string[]) => a[0] === 'gh' && a[1] === 'pr')
const answerUrl = (w: any, url = 'https://github.com/org/repo/pull/90') => { w.respond = (argv: string[]) => argv[1] === 'pr' ? JSON.stringify({ url }) : gql() }

test('a PR the session reads by number with gh pr view is watched', async ($, on) => {
  const { w } = world(on)
  answerUrl(w)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh pr view 90 --json title,body' })
  expect(await status($)).toContain('org/repo#90')
  expect(lookups(w)).toEqual([['gh', 'pr', 'view', '90', '--json', 'url']])
})

test('gh pr diff and checks through PowerShell watch the PR, looked up once', async ($, on) => {
  const { w } = world(on)
  answerUrl(w)
  await start($)
  await $.tool.call({ tool: 'PowerShell', command: 'gh pr diff 90; gh pr checks 90' })
  await $.tool.call({ tool: 'PowerShell', command: 'gh pr checks 90 --watch' })
  expect(await status($)).toContain('org/repo#90')
  expect(lookups(w).length).toBe(1)
})

test('gh pr review with --repo and a quoted body looks up that repo\'s PR', async ($, on) => {
  const { w } = world(on)
  answerUrl(w, 'https://github.com/other/lib/pull/5')
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'cd /x && gh pr review --comment -b "looks good | ship it" 5 -R other/lib' })
  expect(await status($)).toContain('other/lib#5')
  expect(lookups(w)).toEqual([['gh', 'pr', 'view', '5', '-R', 'other/lib', '--json', 'url']])
})

test('gh pr checks with a PR URL watches it without a lookup', async ($, on) => {
  const { w } = world(on)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh pr checks https://github.com/org/repo/pull/8' })
  expect(await status($)).toContain('org/repo#8')
  expect(lookups(w)).toEqual([])
})

test('Auto-watch "gh pr create only": a PR read with gh pr view is not watched', { options: { autoWatch: 'gh pr create only' } }, async ($, on) => {
  const { w } = world(on)
  answerUrl(w)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh pr view 90' })
  expect(await status($)).toContain('No PRs are watched')
  expect(lookups(w)).toEqual([])
})

test('a redirect is not read as the PR', async ($, on) => {
  const { w } = world(on)
  answerUrl(w)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh pr checks > checks.txt' })
  expect(await status($)).toContain('org/repo#90')
  expect(lookups(w)).toEqual([['gh', 'pr', 'view', '--json', 'url']])
})

test('a stderr redirect is not read as the PR', async ($, on) => {
  const { w } = world(on)
  answerUrl(w)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh pr checks 2>&1' })
  await $.tool.call({ tool: 'Bash', command: 'gh pr view 2>/dev/null' })
  expect(await status($)).toContain('org/repo#90')
  expect(lookups(w)).toEqual([['gh', 'pr', 'view', '--json', 'url'], ['gh', 'pr', 'view', '--json', 'url']])
})

test('a gh pr command quoted in another command is not looked up', async ($, on) => {
  const { w } = world(on)
  answerUrl(w)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "gh pr view 90"' })
  await $.tool.call({ tool: 'Bash', command: 'echo gh pr view 91; rg "gh pr checks 92" .' })
  await $.tool.call({ tool: 'Bash', command: 'GH_PAGER=cat gh pr view 93' })
  expect(await status($)).toContain('org/repo#90')
  expect(lookups(w)).toEqual([['gh', 'pr', 'view', '93', '--json', 'url']])
})

test('a command that changes directory looks up only a PR named with its repo', async ($, on) => {
  const { w } = world(on)
  answerUrl(w, 'https://github.com/other/lib/pull/5')
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'cd ../lib && gh pr view 5' })
  await $.tool.call({ tool: 'PowerShell', command: 'Set-Location ..\\lib; gh pr diff 5 -R other/lib' })
  expect(await status($)).toContain('other/lib#5')
  expect(lookups(w)).toEqual([['gh', 'pr', 'view', '5', '-R', 'other/lib', '--json', 'url']])
})

test('a lookup gh refuses watches nothing', async ($, on) => {
  const { w } = world(on)
  w.refuse = argv => argv[1] === 'pr' ? 'no pull requests found' : ''
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh pr view nope' })
  expect(await status($)).toContain('No PRs are watched')
})

test('a merged PR Claude only mentions is not watched', async ($, on) => {
  const { w } = world(on)
  w.respond = argv => gql({ number: 9, state: argv.includes('n=9') ? 'MERGED' : 'OPEN' })
  await start($)
  await $.turn.complete({ answer: 'That was https://github.com/org/repo/pull/9' } as any)
  expect(await status($)).toContain('No PRs are watched')
})

test('Mute all, turned on in /config, mutes every line at once', async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await $.config.set({ key: 'cc-pr-tracker.muteAll', value: true, previous: false, provider: { plugin: 'cc-pr-tracker', tier: 'user' }, origin: { kind: 'composer' } } as any)
  expect(await texts(await band($, 'terminal'))).toContain('· muted')
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.toasts).toEqual([])
})

test('the Mute all row says how many PRs are watched and muted', async ($, on) => {
  world(on)
  const describe = async () => ((await $.config.describe({ key: 'cc-pr-tracker.muteAll', label: 'Mute all PR alerts', description: 'Silences alerts.', isHidden: false, provider: { plugin: 'cc-pr-tracker', tier: 'user' } } as any)) as any).description
  await start($)
  expect(await describe()).toBe('Silences alerts. No PRs are watched now.')
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8`, wait: false })
  await (await band($, 'terminal')).press({ key: 'mute:pr-repo-8' })
  expect(await describe()).toBe('Silences alerts. Now watching 2 PRs, 1 muted one by one.')
})

test('a hot reload draws the list kept in $.state, without waiting for gh', async ($, on) => {
  const { w } = world(on)
  w.state = [{
    url: PR, id: 'org/repo#7', label: 'repo#7', pane: 'pr-repo-7', required: [], others: [], updated: 0,
    view: { number: 7, title: 'Kept title', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' },
  }]
  await start($)
  const shown = await texts(await band($, 'terminal'))
  expect(shown).toContain('Kept title')
  expect(shown).toContain('clean')
  expect(w.gh).toBe(0)
})

test('on a build before 2.1.289 it watches and alerts as before, in memory', async ($, on) => {
  const { w, clock } = world(on, {}, { old: true })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.toasts).toEqual(['repo#7 lint: pending → fail'])
  const ui = await band($, 'terminal')
  await ui.press({ key: 'copy:pr-repo-7' })
  expect(w.toasts[1]).toBe('could not copy: needs Claude Code 2.1.289 or later')
  // each missing call logged once, however often it was tried
  const missing = w.logs.filter(l => l.includes('unavailable'))
  expect(missing.length).toBe(new Set(missing.map(l => l.split(' unavailable')[0])).size)
  // ($.state is the test engine's own, so it never goes missing here; newer test engines answer
  // $.session.append themselves, so it goes missing only on some)
  // (/prs and the surfaces are missing too: such a build draws the band and nothing else)
  expect(missing.map(l => l.split(' unavailable')[0]).filter(name => !name.endsWith('$.session.append')).sort()).toEqual(['cc-pr-tracker: $.command.register', 'cc-pr-tracker: $.session.id', 'cc-pr-tracker: $.session.surfaces', 'cc-pr-tracker: $.ui.copy'])
})

test('a PR URL inside a normal prompt is watched and the prompt still runs', async ($, on) => {
  world(on)
  await start($)
  const text = `why is ${PR} red?`
  expect(await $.prompt.submit({ text, wait: false })).toEqual({ text })
  expect(await status($)).toContain('org/repo#7')
})

test('the line says loading until the first poll answers, and gh failed when it fails', async ($, on) => {
  const { w } = world(on)
  let answer = () => {}
  w.hold = new Promise<void>(resolve => { answer = resolve })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const ui = await band($, 'terminal')
  expect(await texts(ui)).toContain('repo#7 loading…')
  w.ghError = 'HTTP 401: Bad credentials'
  answer()
  w.hold = undefined
  await $.tool.call({ tool: TOOL }) // waits for the held poll, then polls again
  expect(await texts(ui)).toContain('repo#7 gh failed: HTTP 401: Bad credentials')
})

test('a change flashes the strip above the lines for a second', async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const ui = await band($, 'terminal')
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(await texts(ui)).toContain('● PR checks changed')
  await clock.advance(1_000)
  expect(await texts(ui)).not.toContain('PR checks changed')
})

test('the lines step aside while a survey is shown', async ($, on) => {
  world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const ui = await $.ui.mount({ plugin: 'cc-pr-tracker', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: true, isWorking: false, maxRows: 20, bodyColumns: 120 } as any, viewport: { columns: 120, rows: 40 } })
  expect(await texts(ui)).toBe('')
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
})

test('a draft PR says draft', async ($, on) => {
  const { w } = world(on)
  w.response = gql({ isDraft: true, mergeStateStatus: 'DRAFT' })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(await texts(await band($, 'terminal'))).toContain(' draft · ')
})

test('Stop watching merged or closed PRs: a PR that merges leaves the list', { options: { stopWhenDone: true } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' })
  await clock.advance(60_000)
  expect(w.toasts).toEqual(['repo#7 merged · stopped watching'])
  expect(await status($)).toContain('No PRs are watched')
})

test('a merged PR keeps its line by default and stops polling on the timer', async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' })
  await clock.advance(60_000)
  expect(w.gh).toBe(2)
  await clock.advance(60_000)
  expect(w.gh).toBe(2)
  expect(await status($)).toContain('state merged')
})

test('turning Stop watching merged or closed PRs on drops the ones already done', async ($, on) => {
  const { w } = world(on)
  w.response = gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN' })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(await status($)).toContain('state closed')
  await $.config.set({ key: 'cc-pr-tracker.stopWhenDone', value: true } as any)
  expect(await status($)).toContain('No PRs are watched')
})

test('Stop watching after 10 minutes: a merged PR keeps its line, alerts, and goes at 10 minutes', { options: { stopWhenDone: true, stopAfterMinutes: 10 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8`, wait: false })
  w.respond = argv => argv.includes('n=7') ? gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' }, [run('lint', 'SUCCESS')]) : gql()
  await clock.advance(60_000)
  // the poll that sees it merged still alerts, and the line stays, struck through
  expect(w.toasts).toEqual(['repo#7 lint: pending → pass'])
  expect(await texts(await band($, 'terminal'))).toContain(' merged')
  await clock.advance(10 * 60_000 - 1)
  expect(w.toasts).toEqual(['repo#7 lint: pending → pass'])
  await clock.advance(1)
  expect(w.toasts).toEqual(['repo#7 lint: pending → pass', 'repo#7 merged · stopped watching'])
  // the open PR beside it stays
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#8'])
})

test('turning Stop watching on later times a PR merged earlier from then, not from its merge', { options: { stopAfterMinutes: 1 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' })
  await clock.advance(60_000)
  await clock.advance(5 * 60_000)
  await $.config.set({ key: 'cc-pr-tracker.stopWhenDone', value: true } as any)
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#7'])
  await clock.advance(60_000)
  expect((w.state as any[]).map(p => p.id)).toEqual([])
})

test('two PRs expiring together and an overlapping sweep: each "stopped watching" toasts once', { options: { stopWhenDone: true, stopAfterMinutes: 1 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9`, wait: false })
  w.respond = argv => argv.includes('n=9') ? gql() : gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' })
  await clock.advance(60_000)
  // #7 and #8 run out at 120s; the poll at 120s sees #9 close, which starts a second sweep while
  // the first is still waiting on $.session.surfaces
  let release = () => {}
  w.surfacesHold = new Promise<void>(r => { release = r })
  w.respond = argv => argv.includes('n=9') ? gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN' }) : gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' })
  await clock.advance(60_000)
  release()
  w.surfacesHold = undefined
  await clock.advance(0)
  for (let i = 0; i < 20; i++) await Promise.resolve()
  const stopped = w.toasts.filter(t => t.includes('stopped watching'))
  expect(stopped.sort()).toEqual(['repo#7 merged · stopped watching', 'repo#8 merged · stopped watching'])
})

test('lowering Keep at most twice while the first cap is still toasting drops each PR once', async ($, on) => {
  const { w } = world(on)
  // #7 finished first, #10 last
  w.respond = argv => { const n = Number(argv.find(a => a.startsWith('n='))?.slice(2)); return gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN', mergedAt: `2026-11-0${n - 6}T00:00:00Z` }) }
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9 https://github.com/org/repo/pull/10`, wait: false })
  await $.tool.call({ tool: TOOL })
  let release = () => {}
  w.surfacesHold = new Promise<void>(r => { release = r })
  // the first cap drops #7 and #8 and waits on $.session.surfaces after #7; the second drops #8 and #9
  const first = $.config.set({ key: 'cc-pr-tracker.maxDone', value: 2 } as any)
  for (let i = 0; i < 20; i++) await Promise.resolve()
  const second = $.config.set({ key: 'cc-pr-tracker.maxDone', value: 1 } as any)
  for (let i = 0; i < 20; i++) await Promise.resolve()
  release()
  w.surfacesHold = undefined
  await Promise.all([first, second])
  expect(w.toasts.filter(t => t.includes('stopped watching')).sort()).toEqual(['repo#7 merged · stopped watching', 'repo#8 merged · stopped watching', 'repo#9 merged · stopped watching'])
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#10'])
})

test('Keep at most 1 merged or closed PR: the one that finished first goes, open PRs stay', { options: { maxDone: 1 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9`, wait: false })
  await $.tool.call({ tool: TOOL })
  w.respond = argv => argv.includes('n=7') ? gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN', mergedAt: '2026-11-01T00:00:00Z' })
    : argv.includes('n=8') ? gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN', closedAt: '2026-11-02T00:00:00Z' }) : gql()
  await clock.advance(60_000)
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#8', 'org/repo#9'])
  expect(w.toasts).toContain('repo#7 merged · stopped watching')
  expect(w.toasts.filter(t => t.includes('stopped watching'))).toEqual(['repo#7 merged · stopped watching'])
})

test('lowering Keep at most in /config drops the oldest done PRs at once, with Stop watching off', async ($, on) => {
  const { w } = world(on)
  w.respond = argv => argv.includes('n=7') ? gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN', mergedAt: '2026-11-03T00:00:00Z' })
    : argv.includes('n=8') ? gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN', mergedAt: '2026-11-01T00:00:00Z' })
    : argv.includes('n=9') ? gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN', closedAt: '2026-11-02T00:00:00Z' }) : gql()
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9 https://github.com/org/repo/pull/10`, wait: false })
  await $.tool.call({ tool: TOOL })
  expect((w.state as any[]).length).toBe(4)
  await $.config.set({ key: 'cc-pr-tracker.maxDone', value: 1 } as any)
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#7', 'org/repo#10'])
})

test('Stop watching after: a reopened PR is timed afresh', { options: { stopWhenDone: true, stopAfterMinutes: 10 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN' })
  await clock.advance(60_000)
  w.response = gql()
  await clock.advance(5 * 60_000)
  expect((w.state as any[])[0].doneAt).toBeUndefined()
  await clock.advance(10 * 60_000)
  expect(await status($)).toContain('org/repo#7')
})

test('a hot reload under Stop watching after drops the PRs whose time ran out and keeps the rest', { options: { stopWhenDone: true, stopAfterMinutes: 10 } }, async ($, on) => {
  const { w, clock } = world(on)
  const kept = (num: number, state: string, doneAt?: number) => ({
    url: `https://github.com/org/repo/pull/${num}`, id: `org/repo#${num}`, label: `repo#${num}`, pane: `pr-repo-${num}`, required: [], others: [], updated: 0, doneAt,
    view: { number: num, title: 'Kept', state, isDraft: false, mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN', reviewDecision: '' },
  })
  await clock.advance(700_000)
  w.respond = argv => argv.includes('n=8') ? gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN' }) : gql()
  w.state = [kept(7, 'MERGED', 0), kept(8, 'CLOSED', 650_000), kept(9, 'OPEN')]
  await start($)
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#8', 'org/repo#9'])
  expect(w.gh).toBe(0)
  // #8's ten minutes end at 1_250_000
  await clock.advance(549_999)
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#8', 'org/repo#9'])
  await clock.advance(1)
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#9'])
})

test('/pr-clear stops watching every merged or closed PR and keeps the open ones', async ($, on) => {
  const store: Record<string, unknown> = {}
  const { w } = world(on, store)
  w.respond = argv => argv.includes('n=7') ? gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' }) : argv.includes('n=8') ? gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN' }) : gql()
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9`, wait: false })
  const clear = async () => ((await $.command.run({ command: 'pr-clear', args: '' })) as any).text as string
  expect(await clear()).toBe('stopped watching 2 merged or closed PRs')
  expect((w.state as any[]).map(p => p.id)).toEqual(['org/repo#9'])
  expect((store['session:s1'] as any).prs.map((p: any) => p.url)).toEqual(['https://github.com/org/repo/pull/9'])
  expect(await clear()).toBe('stopped watching 0 merged or closed PRs')
})

for (const surface of ['terminal', 'desktop']) {
  test(`on ${surface}, only done lines carry "clear done", and pressing it leaves the open PR`, async ($, on) => {
    const { w } = world(on)
    w.respond = argv => argv.includes('n=7') ? gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' }) : argv.includes('n=8') ? gql({ state: 'CLOSED', mergeStateStatus: 'UNKNOWN' }) : gql()
    await start($)
    await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9`, wait: false })
    const ui = await band($, surface)
    const buttons = (await ui.findAll({ type: 'Button' })).filter((b: any) => b.key.startsWith('clear:'))
    expect(buttons.map((b: any) => b.key)).toEqual(['clear:pr-repo-7', 'clear:pr-repo-8'])
    expect(buttons.map((b: any) => b.props.label)).toEqual(['clear done (2)', 'clear done (2)'])
    await ui.press({ key: 'clear:pr-repo-8' })
    expect((await ui.findAll({ type: 'Button' })).filter((b: any) => b.key.startsWith('stop:')).map((b: any) => b.key)).toEqual(['stop:pr-repo-9'])
    expect(await texts(ui)).toContain('repo#9')
  })
}

test('Count all checks: an optional check failing counts and alerts', { options: { allChecks: true } }, async ($, on) => {
  const { w, clock } = world(on)
  w.response = gql({}, [run('lint', 'SUCCESS'), run('docs', null, false)])
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({}, [run('lint', 'SUCCESS'), run('docs', 'FAILURE', false)])
  await clock.advance(60_000)
  expect(w.toasts).toEqual(['repo#7 docs: pending → fail'])
  const shown = await texts(await band($, 'terminal'))
  expect(shown).toContain('✓1')
  expect(shown).toContain('✗1')
  expect(shown).not.toContain('optional ✗')
  expect(await status($)).toContain('optional checks (1):\n    fail docs')
})

test('by default an optional check failing does not alert', async ($, on) => {
  const { w, clock } = world(on)
  w.response = gql({}, [run('lint', 'SUCCESS'), run('docs', null, false)])
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({}, [run('lint', 'SUCCESS'), run('docs', 'FAILURE', false)])
  await clock.advance(60_000)
  expect(w.toasts).toEqual([])
  expect(await texts(await band($, 'terminal'))).toContain('(+1 optional ✗)')
})

test('Alert on review changes: an approval alerts, even under "failures only"', { options: { alertOnReview: true, alertOn: 'failures only' } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ reviewDecision: 'APPROVED' })
  await clock.advance(60_000)
  expect(w.toasts).toEqual(['repo#7 review: review required → approved'])
})

test('a review change does not alert by default', async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = gql({ reviewDecision: 'APPROVED' })
  await clock.advance(60_000)
  expect(w.toasts).toEqual([])
})

test('Flash strip off: an alert toasts without the strip', { options: { flash: false } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const ui = await band($, 'terminal')
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.toasts.length).toBe(1)
  expect(await texts(ui)).not.toContain('PR checks changed')
})

// ---- where no band is drawn: claude.ai/code on the web, the mobile app

const prs = async ($: any, args = '') => ((await $.command.run({ command: 'prs', args })) as any).text as string

test('/prs prints each PR with its failing and pending checks, and toggles the URLs given', async ($, on) => {
  const { w } = world(on)
  w.response = gql({}, [run('lint', 'FAILURE'), run('e2e', null), run('unit', 'SUCCESS'), run('docs', 'FAILURE', false)])
  await start($)
  expect(await prs($)).toBe('No PRs are watched. Paste a PR URL as the whole prompt, or run /prs <PR URL>.')
  const text = await prs($, PR)
  expect(text).toBe([
    'watching org/repo#7',
    'repo#7 · blocked · review required · ✓1 ✗1 ●1 (+1 optional ✗) · Fix it',
    `  ${PR}`,
    '  ✗ lint https://ci.example.com/lint',
    '  ● e2e https://ci.example.com/e2e',
    '  ✗ docs (optional) https://ci.example.com/docs',
  ].join('\n'))
  expect((await prs($, PR)).split('\n')[0]).toBe('stopped watching org/repo#7')
  expect(await status($)).toContain('No PRs are watched')
})

test('mobile: each PR\'s first status and every alert are transcript lines, summed up in the status line', async ($, on) => {
  const { w, clock } = world(on)
  w.surfaces = ['mobile']
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect(w.logs).toContain('repo#7 · blocked · review required · ✓0 ●1 · Fix it')
  expect(w.status.at(-1)).toBe('PRs: repo#7 blocked ●1')
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.logs).toContain('repo#7 lint: pending → fail · ✗ lint https://ci.example.com/lint')
  expect(w.status.at(-1)).toBe('PRs: repo#7 blocked ✗1')
  await prs($, PR)
  expect(w.status.at(-1)).toBeUndefined()
})

test('desktop: the transcript lines stop once the band is drawn there', async ($, on) => {
  const { w, clock } = world(on)
  w.surfaces = ['desktop']
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect(w.status.at(-1)).toBe('PRs: repo#7 blocked ●1')
  await band($, 'desktop')
  expect(w.status.at(-1)).toBeUndefined()
  w.response = gql({}, [run('lint', 'FAILURE')])
  await clock.advance(60_000)
  expect(w.logs.filter(l => l.includes('lint: pending → fail'))).toEqual([])
})

test('Show PRs in the transcript "never": a phone gets no lines', { options: { transcript: 'never' } }, async ($, on) => {
  const { w } = world(on)
  w.surfaces = ['mobile']
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect(w.logs.filter(l => l.includes('repo#7'))).toEqual([])
  expect(w.status.filter(Boolean)).toEqual([])
})

test('GitHub refusing GraphQL: polls go over REST, required checks from the branch protection', async ($, on) => {
  const { w } = world(on)
  const REST: Record<string, unknown> = {
    'repos/org/repo/pulls/7': { number: 7, title: 'Fix it', state: 'open', draft: false, merged_at: null, mergeable: true, mergeable_state: 'blocked', base: { ref: 'main' }, head: { sha: 'abc' }, requested_reviewers: [], requested_teams: [] },
    'repos/org/repo/commits/abc/check-runs?per_page=100': { check_runs: [
      { name: 'lint', status: 'completed', conclusion: 'failure', details_url: 'https://ci.example.com/lint', started_at: '2026-10-05T10:00:00Z', app: { slug: 'github-actions' } },
      { name: 'docs', status: 'in_progress', conclusion: null, html_url: 'https://github.com/org/repo/runs/2', started_at: '2026-10-05T10:00:00Z', app: { slug: 'github-actions' } },
    ] },
    'repos/org/repo/commits/abc/status?per_page=100': { statuses: [{ context: 'ci/legacy', state: 'success', target_url: 'https://ci.example.com/legacy', created_at: '2026-10-05T10:00:00Z' }] },
    'repos/org/repo/pulls/7/reviews?per_page=100': [{ state: 'CHANGES_REQUESTED', user: { login: 'a' } }, { state: 'APPROVED', user: { login: 'a' } }],
    'repos/org/repo/branches/main': { protection: { required_status_checks: { contexts: ['ci/legacy'], checks: [] } } },
    'repos/org/repo/rules/branches/main': [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'lint' }] } }],
  }
  w.refuse = argv => argv[2] === 'graphql' ? 'gh: GitHub GraphQL is not available from Claude Code sessions; use the REST API (HTTP 403)' : ''
  w.respond = argv => JSON.stringify(REST[argv[2]])
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const text = await status($)
  expect(text).toContain('merge blocked (mergeable) · approved')
  expect(text).toContain('required checks (2):')
  expect(text).toContain('fail lint https://ci.example.com/lint')
  expect(text).toContain('pass ci/legacy https://ci.example.com/legacy')
  expect(text).toContain('1 optional checks in all')
  expect(w.logs).toContain('GitHub refused GraphQL; polling over the REST API from now on')
  // GraphQL is asked once, then never again
  await status($)
  expect(w.runs.filter(argv => argv[2] === 'graphql').length).toBe(1)
})

// ---- several gh accounts (issue #17)

const NOT_SEEN = "GraphQL: Could not resolve to a Repository with the name 'org/repo'. (repository)"

test('one gh account: polls run as gh itself, with no token passed', async ($, on) => {
  const { w } = world(on, {}, { accounts: ['work'] })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect(w.tokens.every(t => t === undefined)).toBe(true)
  expect(w.authRuns.filter(a => a[2] === 'token')).toEqual([])
})

test('two gh accounts: a PR keeps polling as the account it was watched under after a switch', async ($, on) => {
  const { w, clock } = world(on, {}, { accounts: ['personal', 'work'] })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.active = 'work'
  await clock.advance(60_000)
  expect(w.gh).toBe(2)
  expect(w.tokens).toEqual(['tok-personal-1', 'tok-personal-1'])
})

test('a PR the active account cannot see is found under the other one, and its owner\'s next PR starts there', async ($, on) => {
  const { w, clock } = world(on, {}, { accounts: ['work', 'personal'] })
  w.refuse = (argv, token) => argv[2] === 'graphql' && !token?.startsWith('tok-personal') ? NOT_SEEN : ''
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(await status($)).toContain('merge blocked')
  const polls = w.tokens.length
  await clock.advance(60_000)
  expect(w.tokens.slice(polls)).toEqual(['tok-personal-2'])
  const next = w.tokens.length
  await $.prompt.submit({ text: 'https://github.com/org/repo/pull/8', wait: false })
  await status($, 'org/repo#8')
  expect(w.tokens.slice(next).every(t => t?.startsWith('tok-personal'))).toBe(true)
})

test('an account GitHub refuses outright is skipped, not the end of the search', async ($, on) => {
  const { w } = world(on, {}, { accounts: ['work', 'stale', 'personal'] })
  w.refuse = (argv, token) => argv[2] !== 'graphql' || token?.startsWith('tok-personal') ? '' : token?.startsWith('tok-stale') ? 'HTTP 401: Bad credentials' : NOT_SEEN
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(await status($)).toContain('merge blocked')
})

test('a PR no account can see is searched once, then fails like any other', async ($, on) => {
  const { w, clock } = world(on, {}, { accounts: ['work', 'personal'] })
  w.refuse = argv => argv[2] === 'graphql' ? NOT_SEEN : ''
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(await status($)).toContain('gh failed: GraphQL: Could not resolve')
  const polls = w.gh
  await clock.advance(60_000)
  expect(w.gh - polls).toBe(1)
})

test('a token GitHub refuses is read once more', async ($, on) => {
  const { w } = world(on, {}, { accounts: ['work', 'personal'] })
  w.refuse = (_argv, token) => token === 'tok-work-1' ? 'HTTP 401: Bad credentials' : ''
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(await status($)).toContain('merge blocked')
  expect(w.tokens).toContain('tok-work-2')
})

test('REST calls that all hit a 401 on the same token read it once more, together', async ($, on) => {
  const { w } = world(on, {}, { accounts: ['work', 'personal'] })
  w.refuse = (argv, token) => argv[2] === 'graphql' ? 'gh: GitHub GraphQL is not available from Claude Code sessions; use the REST API (HTTP 403)' : token === 'tok-work-1' && argv[2] !== 'repos/org/repo/pulls/7' ? 'HTTP 401: Bad credentials' : ''
  w.respond = argv => argv[2].includes('/reviews') || argv[2].includes('/rules/') ? '[]' : JSON.stringify({ number: 7, title: 'Fix it', state: 'open', base: { ref: 'main' }, head: { sha: 'abc' } })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect(w.authRuns.filter(a => a[2] === 'token').length).toBe(2)
})

test('a stored account since logged out: the PR is found under one still logged in', async ($, on) => {
  const store: Record<string, unknown> = { 'session:s1': { at: 0, prs: [{ url: PR, auto: false, account: 'personal' }] } }
  const { w } = world(on, store, { accounts: ['work', 'other'] })
  w.refuse = (argv, token) => argv[2] === 'graphql' && token === 'tok-other-1' ? NOT_SEEN : ''
  await start($)
  expect(await status($)).toContain('merge blocked')
  expect(w.tokens.at(-1)).toMatch(/^tok-work-/)
  expect((store['session:s1'] as any).prs).toEqual([{ url: PR, auto: false, account: 'work' }])
})

test('GH_TOKEN in the environment: no account is looked up', async ($, on) => {
  const { w } = world(on, {}, { accounts: ['work', 'personal'], env: { GH_TOKEN: 'cloud' } })
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  await status($)
  expect(w.authRuns).toEqual([])
  expect(w.tokens.every(t => t === undefined)).toBe(true)
})

test('a resumed session polls each stored PR as its stored account, and stores it again', async ($, on) => {
  const store: Record<string, unknown> = { 'session:s1': { at: 0, prs: [{ url: PR, auto: false, account: 'personal' }] } }
  const { w } = world(on, store, { accounts: ['work', 'personal'] })
  await start($)
  await status($)
  expect(w.tokens.every(t => t?.startsWith('tok-personal'))).toBe(true)
  expect((store['session:s1'] as any).prs).toEqual([{ url: PR, auto: false, account: 'personal' }])
})

// ---- what is drawn, on each surface that draws the band and panes

const SURFACES = ['terminal', 'desktop'] as const
const band = ($: any, surface: string) => $.ui.mount({ plugin: 'cc-pr-tracker', surface, component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 20, bodyColumns: 120 }, viewport: { columns: 120, rows: 40 } })
const texts = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('|')

for (const surface of SURFACES) {
  test(`${surface}: the band shows an open PR's state, review and required checks`, async ($, on) => {
    const { w } = world(on)
    w.response = gql({}, [run('lint', 'SUCCESS'), run('e2e', null), run('docs', 'FAILURE', false)])
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    const ui = await band($, surface)
    expect(await ui.find({ type: 'Link' })).toBeUndefined()
    const shown = await texts(ui)
    for (const part of ['repo#7', 'blocked', 'review required', '✓1', '●1', '(+1 optional ✗)', 'Fix it']) expect(shown).toContain(part)
    expect((await ui.findAll({ type: 'Button' })).map((b: any) => b.key)).toEqual(['open:pr-repo-7', 'copy:pr-repo-7', 'mute:pr-repo-7', 'details:pr-repo-7', 'stop:pr-repo-7'])
  })

  test(`${surface}: a merged PR is one struck-through line`, async ($, on) => {
    const { w } = world(on)
    w.response = gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN' })
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    const ui = await band($, surface)
    const struck = (await ui.findAll({ type: 'Text' })).filter((t: any) => t.props.strikethrough).map((t: any) => t.text)
    expect(struck.join('|')).toContain('repo#7')
    expect(struck.join('|')).toContain('merged')
    expect(struck.join('|')).toContain('Fix it')
    expect(await texts(ui)).not.toContain('review required')
  })

  test(`${surface}: copy puts the PR URL on that surface's clipboard`, async ($, on) => {
    const { w } = world(on)
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    const ui = await band($, surface)
    await ui.press({ key: 'copy:pr-repo-7' })
    expect(w.copied).toEqual([{ text: PR, surface }])
    expect(w.toasts).toEqual([`copied ${PR}`])
    w.copyResult = { isCopied: false, reason: 'no-clipboard' }
    await ui.press({ key: 'copy:pr-repo-7' })
    expect(w.toasts[1]).toBe('could not copy: no-clipboard')
  })

  test(`${surface}: mute marks the line and silences its alerts`, async ($, on) => {
    const { w, clock } = world(on)
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    const ui = await band($, surface)
    await ui.press({ key: 'mute:pr-repo-7' })
    expect(await texts(ui)).toContain('· muted')
    expect((await ui.find({ key: 'mute:pr-repo-7' }))?.text).toBe('unmute')
    w.response = gql({}, [run('lint', 'FAILURE')])
    await clock.advance(60_000)
    expect(w.toasts).toEqual([])
    expect(await texts(ui)).toContain('✗1')
  })

  test(`${surface}: open opens the PR in the browser, from the line and from the panel`, async ($, on) => {
    const { w } = world(on)
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    await (await band($, surface)).press({ key: 'open:pr-repo-7' })
    const pane = await $.ui.mount({ plugin: 'cc-pr-tracker', surface, component: 'Pane', requestId: 'pr-repo-7', props: { title: 'org/repo#7', isFocused: true, bodyColumns: 80 } as any, viewport: { columns: 80, rows: 30 } })
    await pane.press({ key: 'pane-open:pr-repo-7' })
    expect(w.runs.filter(argv => argv[0] === 'open')).toEqual([['open', PR], ['open', PR]])
  })

  test(`${surface}: × stops watching and removes the line`, async ($, on) => {
    world(on)
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    const ui = await band($, surface)
    await ui.press({ key: 'stop:pr-repo-7' })
    expect(await texts(ui)).toBe('')
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    expect(await status($)).toContain('No PRs are watched')
  })

  test(`${surface}: details opens the PR's pane (closing on Escape or close button) and lists checks`, async ($, on) => {
    const { w } = world(on)
    w.response = gql({}, [run('lint', 'FAILURE'), run('unit', 'SUCCESS'), run('docs', 'FAILURE', false), run('style', 'SUCCESS', false)])
    await start($)
    await $.prompt.submit({ text: PR, wait: false })
    await (await band($, surface)).press({ key: 'details:pr-repo-7' })
    expect(w.opened).toMatchObject([{ id: 'pr-repo-7', focus: true, closeOnEscape: true }])
    const pane = await $.ui.mount({ plugin: 'cc-pr-tracker', surface, component: 'Pane', requestId: 'pr-repo-7', props: { title: 'org/repo#7', isFocused: true, bodyColumns: 80 } as any, viewport: { columns: 80, rows: 30 } })
    const shown = await texts(pane)
    for (const part of ['Fix it', 'Required checks (2)', '(optional)', '+ 2 optional checks']) expect(shown).toContain(part)
    expect((await pane.findAll({ type: 'Link' })).map((l: any) => l.text)).toEqual(['lint', 'unit', 'docs'])
    await pane.press({ key: 'pane-copy:pr-repo-7' })
    expect(w.copied).toEqual([{ text: PR, surface }])
    await pane.press({ key: 'pane-close:pr-repo-7' })
    expect(w.closed).toEqual(['pr-repo-7'])
    expect(await status($)).toContain('org/repo#7')
  })
}

// Show steps: the PR's own steps, then what its merge commit set off

const afterMerge = (conclusion: string | null) => ({
  mergedAt: '1970-01-01T00:00:00Z',
  mergeCommit: { checkSuites: { nodes: [{ app: { slug: 'github-actions' }, workflowRun: { event: 'push', workflow: { name: 'Publish' } }, checkRuns: { nodes: [
    { name: 'publish', status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt: '1970-01-01T00:00:30Z', completedAt: conclusion ? '1970-01-01T00:01:30Z' : null, detailsUrl: 'https://github.com/org/repo/actions/runs/9/job/1' },
  ] } }] }, deployments: { nodes: [] } },
})
const merged = (conclusion: string | null) => gql({ state: 'MERGED', mergeStateStatus: 'UNKNOWN', reviewDecision: null, ...afterMerge(conclusion) }, [run('lint', 'SUCCESS')])
const watchedIds = (w: any) => (w.state as any[]).map(p => p.id)
const queries = (w: any) => w.runs.filter((a: string[]) => a[0] === 'gh').map((a: string[]) => a.find(x => x.startsWith('query=')) ?? '')

test('Show steps off (the default): the query and the line are as before', async ($, on) => {
  const { w } = world(on)
  w.response = gql({}, [run('lint', 'SUCCESS'), run('e2e', null)])
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(queries(w).every((q: string) => !q.includes('mergeCommit') && !q.includes('mergeQueueEntry'))).toBe(true)
  const shown = await texts(await band($, 'terminal'))
  expect(shown).toContain('✓1')
  expect(shown).not.toContain('step ')
})

test('Show steps: the line shows step k/n, the percent and the current step; a failing optional check does not count', { options: { showSteps: true } }, async ($, on) => {
  const { w } = world(on)
  w.response = gql({}, [run('lint', 'SUCCESS'), run('e2e', null), run('docs', 'FAILURE', false)])
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  expect(queries(w).every((q: string) => q.includes('mergeCommit'))).toBe(true)
  const shown = await texts(await band($, 'terminal'))
  for (const part of ['blocked', 'review required', 'step 1/4', '25%', 'e2e ●', '(+1 optional ✗)', 'Fix it']) expect(shown).toContain(part)
  expect(shown).not.toContain('✓1')
  expect(await status($)).toContain('step 1/4 · 25% · e2e')
})

test('Show steps: a merged PR stays live while its deploy runs, then is struck and goes after Stop watching after', { options: { showSteps: true, stopWhenDone: true, stopAfterMinutes: 10 } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = merged(null)
  await clock.advance(60_000)
  const live = await band($, 'terminal')
  for (const part of ['merged', 'step 2/3', 'Publish: publish ●']) expect(await texts(live)).toContain(part)
  expect((await live.findAll({ type: 'Text' })).filter((t: any) => t.props.strikethrough)).toEqual([])
  // still polled while the deploy runs
  const before = w.gh
  await clock.advance(60_000)
  expect(w.gh).toBe(before + 1)
  // green: struck through with an alert, no longer polled, gone ten minutes later
  w.response = merged('SUCCESS')
  await clock.advance(60_000)
  const struck = (await (await band($, 'terminal')).findAll({ type: 'Text' })).filter((t: any) => t.props.strikethrough).map((t: any) => t.text).join('|')
  expect(struck).toContain('3/3')
  expect(w.toasts.some(t => t.includes('after-merge runs: all green'))).toBe(true)
  const polls = w.gh
  await clock.advance(600_000 - 1)
  expect(w.gh).toBe(polls)
  expect(watchedIds(w)).toEqual(['org/repo#7'])
  await clock.advance(1)
  expect(watchedIds(w)).toEqual([])
  expect(w.toasts).toContain('repo#7 merged · stopped watching')
})

test('Show steps: a failed after-merge run keeps the PR live and alerts, until a re-run goes green', { options: { showSteps: true } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = merged(null)
  await clock.advance(60_000)
  w.response = merged('FAILURE')
  await clock.advance(60_000)
  const shown = await texts(await band($, 'terminal'))
  for (const part of ['after-merge failed', 'Publish: publish ✗']) expect(shown).toContain(part)
  expect(shown).not.toContain('deploy failed')
  expect(w.toasts.some(t => t.includes('Publish: publish: running → fail'))).toBe(true)
  await clock.advance(3_600_000)
  expect(watchedIds(w)).toEqual(['org/repo#7'])
  w.response = merged('SUCCESS')
  await clock.advance(60_000)
  expect(await status($)).toContain('step 3/3 · 100%')
})

test('Show steps: /pr-clear and "clear done" also remove a merged PR whose after-merge run failed or waits', { options: { showSteps: true } }, async ($, on) => {
  const { w, clock } = world(on)
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 https://github.com/org/repo/pull/9`, wait: false })
  // #7 failed after the merge, #8 waits (say, for a deploy approval), #9 is open
  w.respond = argv => argv.includes('n=7') ? merged('FAILURE') : argv.includes('n=8') ? merged(null) : gql()
  await clock.advance(60_000)
  const buttons = (await (await band($, 'terminal')).findAll({ type: 'Button' })).filter((b: any) => b.key.startsWith('clear:'))
  expect(buttons.map((b: any) => [b.key, b.props.label])).toEqual([['clear:pr-repo-7', 'clear done (2)'], ['clear:pr-repo-8', 'clear done (2)']])
  expect(((await $.command.run({ command: 'pr-clear', args: '' })) as any).text).toBe('stopped watching 2 merged or closed PRs')
  expect(watchedIds(w)).toEqual(['org/repo#9'])
})

test('Show steps: the next PR in the repo shows the last merge\'s after-merge steps as expected', { options: { showSteps: true } }, async ($, on) => {
  const store: Record<string, unknown> = {}
  const { w, clock } = world(on, store)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  w.response = merged('SUCCESS')
  await clock.advance(60_000)
  expect(store['aftermerge:org/repo']).toEqual(['Publish: publish'])
  expect((store['durations:org/repo'] as any)['Publish: publish']).toEqual([60_000])
  w.respond = argv => argv.includes('n=8') ? gql({ number: 8, reviewDecision: null }, [run('lint', 'SUCCESS')]) : w.response
  await $.prompt.submit({ text: 'https://github.com/org/repo/pull/8', wait: false })
  const text = await status($, 'org/repo#8')
  expect(text).toContain('waiting (expected) after merge: Publish: publish')
  expect(text).toContain('step 1/3')
})

test('Show steps: the details pane lists every step', { options: { showSteps: true } }, async ($, on) => {
  const { w } = world(on)
  w.response = gql({}, [run('lint', 'SUCCESS'), run('e2e', null)])
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const pane = await $.ui.mount({ plugin: 'cc-pr-tracker', surface: 'terminal', component: 'Pane', requestId: 'pr-repo-7', props: { title: 'org/repo#7', isFocused: true, bodyColumns: 80 } as any, viewport: { columns: 80, rows: 30 } })
  const shown = await texts(pane)
  for (const part of ['Steps · step 1/4 · 25% · e2e', 'checks · ', 'review · ', 'merge · ']) expect(shown).toContain(part)
})

test('Show steps: drawing the band spawns no process', { options: { showSteps: true } }, async ($, on) => {
  const { w } = world(on)
  await start($)
  await $.prompt.submit({ text: PR, wait: false })
  const runs = w.runs.length
  for (let i = 0; i < 5; i++) await texts(await band($, 'terminal'))
  expect(w.runs.length).toBe(runs)
})

const GL_MR = 'https://gitlab.com/team/sub/app/-/merge_requests/42'
const glApi = (mr: Record<string, unknown> = {}, approvals: Record<string, unknown> = { approved: false, approvals_required: 1, approvals_left: 1, approved_by: [] }, jobs: Record<string, unknown>[] = [{ name: 'test', stage: 'test', status: 'running', allow_failure: false, web_url: 'https://gitlab.com/team/sub/app/-/jobs/101' }]) => (argv: string[]) => {
  const path = argv[argv.length - 1] ?? ''
  if (path.endsWith('/approvals')) return JSON.stringify(approvals)
  if (path.includes('/pipelines/') && path.includes('/jobs')) return JSON.stringify(jobs)
  return JSON.stringify({ iid: 42, title: 'GitLab feature', state: 'opened', draft: false, detailed_merge_status: 'ci_still_running', head_pipeline: { id: 55, status: 'running', web_url: 'https://gitlab.com/team/sub/app/-/pipelines/55' }, ...mr })
}

test('GitLab MR: paste watches via glab api, renders side-by-side with GitHub PR, and alerts on job failure', async ($, on) => {
  const { w, clock } = world(on)
  w.glabRespond = glApi()
  await start($)
  expect(await $.prompt.submit({ text: `${PR} ${GL_MR}`, wait: false })).toEqual({ drop: 'watching org/repo#7, watching team/sub/app!42' })
  expect(w.runs.some(a => a[0] === 'glab' && a[1] === 'api' && a[2] === '--hostname' && a[3] === 'gitlab.com' && a[4] === 'projects/team%2Fsub%2Fapp/merge_requests/42')).toBe(true)
  const ui = await band($, 'terminal')
  expect(await ui.findAll({ type: 'Link' })).toEqual([])
  const shown = await texts(ui)
  expect(shown).toContain('repo#7')
  expect(shown).toContain('app!42')
  expect(shown).toContain('Fix it')
  expect(shown).toContain('GitLab feature')

  // required job fails on next poll: toast + Claude note with GitLab log link
  w.glabRespond = glApi(
    { detailed_merge_status: 'ci_must_pass' },
    { approved: true, approvals_required: 1, approvals_left: 0, approved_by: [{ user: { username: 'alice' } }] },
    [
      { name: 'test', stage: 'test', status: 'failed', allow_failure: false, web_url: 'https://gitlab.com/team/sub/app/-/jobs/101' },
      { name: 'lint-opt', stage: 'test', status: 'failed', allow_failure: true, web_url: 'https://gitlab.com/team/sub/app/-/jobs/102' },
    ],
  )
  await clock.advance(60_000)
  expect(w.toasts.some(t => t.includes('app!42') && t.includes('test: pending → fail'))).toBe(true)
  expect(w.notes.some(n => n.includes('data from GitLab') && n.includes('https://gitlab.com/team/sub/app/-/jobs/101')) || w.logs.some(l => l.includes('$.session.append'))).toBe(true)
  // optional allow_failure job is not reported as a required failure
  expect(w.notes.some(n => n.includes('lint-opt'))).toBe(false)

  // pr_status accepts both GitLab URL and group/project!iid
  const byId = await status($, 'team/sub/app!42')
  expect(byId).toContain('team/sub/app!42')
  expect(byId).toContain('approved')
  expect(byId).toContain('failing optional checks (1):')
  expect(await status($, GL_MR)).toContain('team/sub/app!42')
})

test('GitLab MR: self-hosted instance uses its own hostname and id', async ($, on) => {
  const { w } = world(on)
  const selfHosted = 'https://git.corp.example/infra/ops/-/merge_requests/12'
  w.glabRespond = glApi({ iid: 12, title: 'Self-hosted MR', detailed_merge_status: 'mergeable' }, { approved: true, approvals_required: 1, approvals_left: 0, approved_by: [{}] }, [{ name: 'ci', status: 'success', allow_failure: false }])
  await start($)
  expect(await $.prompt.submit({ text: selfHosted, wait: false })).toEqual({ drop: 'watching git.corp.example/infra/ops!12' })
  expect(w.runs.some(a => a[0] === 'glab' && a[2] === '--hostname' && a[3] === 'git.corp.example' && a[4] === 'projects/infra%2Fops/merge_requests/12')).toBe(true)
  const out = ((await $.command.run({ command: 'prs', args: '' })) as any).text as string
  expect(out).toContain('ops!12 · clean · approved · ✓1 · Self-hosted MR')
})

test('GitLab MR: auto-watch via glab mr create, glab mr view/diff/status, and Claude answer', async ($, on) => {
  const { w } = world(on)
  w.glabRespond = argv => {
    if (argv[1] === 'mr' && argv[2] === 'view') return JSON.stringify({ web_url: GL_MR })
    return glApi()(argv)
  }
  await start($)
  // glab mr create
  w.bashStdout = `Creating merge request...\n${GL_MR}\n`
  await $.tool.call({ tool: 'Bash', command: 'glab mr create --fill' } as any)
  expect(await status($)).toContain('team/sub/app!42')

  // stop watching, then auto-watch via glab mr diff with -R
  await $.prompt.submit({ text: GL_MR, wait: false })
  w.bashStdout = ''
  await $.tool.call({ tool: 'Bash', command: 'glab mr diff !42 -R team/sub/app' } as any)
  expect(await status($)).toContain('team/sub/app!42')
  expect(w.runs.some(a => a[0] === 'glab' && a[1] === 'mr' && a[2] === 'view' && a[3] === '42' && a[4] === '-R' && a[5] === 'team/sub/app' && a[6] === '--output' && a[7] === 'json')).toBe(true)
})

test('GitLab MR: fork MR fetches jobs from head_pipeline.project_id', async ($, on) => {
  const { w } = world(on)
  w.glabRespond = glApi(
    { head_pipeline: { id: 77, project_id: 88551333, status: 'success', web_url: 'https://gitlab.com/fork/app/-/pipelines/77' } },
    { approved: true, approvals_required: 1, approvals_left: 0, approved_by: [{}] },
    [{ name: 'build', stage: 'build', status: 'success', allow_failure: false }, { name: 'test', stage: 'test', status: 'success', allow_failure: false }],
  )
  await start($)
  await $.prompt.submit({ text: GL_MR, wait: false })
  expect(await status($, 'team/sub/app!42')).toContain('required checks (2):')
  expect(w.runs.some(a => a[0] === 'glab' && a[4] === 'projects/88551333/pipelines/77/jobs?per_page=100')).toBe(true)
})

test('GitLab MR: glab failure shows glab failed on the line', async ($, on) => {
  const { w } = world(on)
  w.glabError = '401 Unauthorized'
  await start($)
  await $.prompt.submit({ text: GL_MR, wait: false })
  expect(await texts(await band($, 'terminal'))).toContain('app!42 glab failed: 401 Unauthorized')
})

test('GitLab MR: flash strip, /pr-clear, and Mute all description auto-adapt to MR wording', async ($, on) => {
  const { w, clock } = world(on)
  w.glabRespond = glApi()
  await start($)
  await $.prompt.submit({ text: GL_MR, wait: false })
  const desc = await $.config.describe({ key: 'cc-pr-tracker.muteAll', label: 'Mute all', description: 'Silences alerts.', isHidden: false } as any)
  expect((desc as any).description).toBe('Silences alerts. Now watching 1 MR.')

  w.glabRespond = glApi({ detailed_merge_status: 'ci_must_pass' }, { approved: false, approvals_left: 1, approved_by: [] }, [{ name: 'test', status: 'failed', allow_failure: false }])
  await clock.advance(60_000)
  expect(await texts(await band($, 'terminal'))).toContain('● MR checks changed')

  w.glabRespond = glApi({ state: 'merged', merged_at: '2026-10-05T12:00:00Z' })
  await clock.advance(60_000)
  expect(((await $.command.run({ command: 'pr-clear', args: '' })) as any).text).toBe('stopped watching 1 merged or closed MR')
})

test('Link PR labels on: open and merged rows render Link labels', { options: { linkLabel: true } }, async ($, on) => {
  const { w } = world(on)
  w.respond = argv => argv.includes('n=8') ? gql({ number: 8, state: 'MERGED', mergeStateStatus: 'UNKNOWN' }) : gql()
  w.glabRespond = glApi()
  await start($)
  await $.prompt.submit({ text: `${PR} https://github.com/org/repo/pull/8 ${GL_MR}`, wait: false })
  const ui = await band($, 'terminal')
  const links = await ui.findAll({ type: 'Link' })
  expect(links.map((l: any) => l.props.href)).toEqual([PR, 'https://github.com/org/repo/pull/8', GL_MR])
  expect(links[0].text).toBe('repo#7')
  expect(links[1].text).toContain('repo#8')
  expect(links[2].text).toBe('app!42')
})

test('Link PR labels toggles at once through /config without affecting details pane links', async ($, on) => {
  const { w } = world(on)
  w.response = gql({}, [run('lint', 'FAILURE')])
  w.glabRespond = glApi()
  await start($)
  await $.prompt.submit({ text: `${PR} ${GL_MR}`, wait: false })
  const ui = await band($, 'terminal')
  // off by default
  expect(await ui.findAll({ type: 'Link' })).toEqual([])
  expect(await texts(ui)).toContain('repo#7')
  expect(await texts(ui)).toContain('app!42')
  // details pane check links stay clickable while linkLabel is off
  const pane = await $.ui.mount({ plugin: 'cc-pr-tracker', surface: 'terminal', component: 'Pane', requestId: 'pr-repo-7', props: { title: 'org/repo#7', isFocused: true, bodyColumns: 80 } as any, viewport: { columns: 80, rows: 30 } })
  expect((await pane.findAll({ type: 'Link' })).map((l: any) => l.text)).toEqual(['lint'])
  // turning on switches band labels to Link immediately
  await $.config.set({ key: 'cc-pr-tracker.linkLabel', value: true })
  expect((await ui.findAll({ type: 'Link' })).map((l: any) => l.text)).toEqual(['repo#7', 'app!42'])
  // turning back off restores plain Text labels
  await $.config.set({ key: 'cc-pr-tracker.linkLabel', value: false })
  expect(await ui.findAll({ type: 'Link' })).toEqual([])
  expect(await texts(ui)).toContain('repo#7')
  expect(await texts(ui)).toContain('app!42')
})
