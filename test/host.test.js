/**
 * Host smoke test with a fake Cordis ctx: registers the plugin, runs the
 * tools the way the tool pipeline does (execute -> render -> presentationMeta),
 * and folds the resulting tool/result events through the session projection.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { apply, inject } from '../index.js'

function fakeHarness(dataFile, sessionId = 's1') {
  const tools = new Map()
  const routes = []
  const sections = []
  let projectionDef
  const sessionState = new Map()
  const ctx = {
    effect: fn => fn(),
    logger: { warn() {} },
    tools: { register: def => { tools.set(def.name, def); return () => tools.delete(def.name) } },
    systemPrompt: { section: s => { sections.push(s); return () => {} } },
    inject: (names, fn) => {
      assert.deepEqual(names, ['connection'])
      fn({ effect: f => f(), connection: { fetch: { register: route => { routes.push(route); return () => {} } } } })
    },
    sessionProjections: {
      register(def) {
        projectionDef = def
        return Promise.resolve({ stateOf: session => sessionState.get(session) ?? def.init() })
      },
    },
  }
  apply(ctx, { dataFile })
  const session = { id: sessionId }
  /** Run one tool call and append its result event to the fake session log. */
  async function call(name, args) {
    const tool = tools.get(name)
    const value = await tool.execute(args, { agent: { session }, signal: new AbortController().signal })
    assert.ok(typeof value.text === 'string')
    const content = tool.output.render(args, value)
    const meta = tool.output.presentationMeta(args, value)
    JSON.stringify(meta) // must be JSON-serializable for Session.append
    const event = { type: 'tool/result', data: { message: { content }, meta } }
    const prev = sessionState.get(session) ?? projectionDef.init()
    const next = projectionDef.stateSchema.parse(projectionDef.apply(prev, event))
    sessionState.set(session, next)
    return { value, content, state: next }
  }
  const manage = body => routes[0].fetch(new Request('http://x/api/techtree/library', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-techtree-action': '1' },
    body: JSON.stringify(body),
  }))
  return { tools, sections, call, manage, projection: () => projectionDef, session, sessionState, routes }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'k.json')
  const h = fakeHarness(file)
  const library = async () => (await h.routes[0].fetch()).json()
  return { file, h, library }
}

const point = (id, prerequisites = []) => ({ id, name: id, type: 'concept', summary: 's', hook: 'h', prerequisites })
const learn = (h, goal_id, ...nodes) => h.call('techtree_plan', { goal_id, nodes })
const saveQuestion = (h, node_id, question, goal_id) => h.call('techtree_checkpoint', { node_id, question, goal_id })
const grade = (h, node_id, level) => h.call('techtree_record', { node_id, level, evidence: 'worked example' })

test('a merged prerequisite keeps its question, supports undo, and follows redirects on grading', async t => {
  const { file, h, library } = await fixture(t)
  await learn(h, 'g', point('a'), point('b'), point('g', ['a']))
  await saveQuestion(h, 'a', 'Why A?')
  const merge = async () => (await h.manage({ type: 'merge', from: 'a', into: 'b' })).json()
  const { goals, undo } = await merge()
  assert.equal(goals[0].resume.nodeId, 'b')
  assert.equal(goals[0].resume.question, 'Why A?')
  assert.equal((await h.manage({ type: 'undoMerge', id: undo.id })).status, 200)
  assert.equal((await library()).goals[0].resume.nodeId, 'a')
  await merge()
  await grade(h, 'a', 1)
  assert.equal((await library()).goals[0].resume.question, undefined)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.nodes.b.mastery, 1)
  assert.equal(saved.nodes.a, undefined)
})

test('merging goals keeps both conversations, and later checkpoint changes block unsafe undo', async t => {
  const { file, h, library } = await fixture(t)
  const other = fakeHarness(file, 's2')
  await learn(h, 'a', point('a'))
  await learn(other, 'b', point('b'))
  await saveQuestion(h, 'a', 'Question A')
  await saveQuestion(other, 'b', 'Question B')
  const merge = async () => (await h.manage({ type: 'merge', from: 'a', into: 'b' })).json()
  const { goals, undo } = await merge()
  const first = goals[0].resume
  assert.deepEqual([first, ...first.alternatives].map(c => c.question).sort(), ['Question A', 'Question B'])
  assert.equal((await h.manage({ type: 'undoMerge', id: undo.id })).status, 200)
  assert.deepEqual((await library()).goals.map(g => g.resume.question).sort(), ['Question A', 'Question B'])
  const again = await merge()
  await saveQuestion(other, 'b', 'Question B2')
  assert.equal((await h.manage({ type: 'undoMerge', id: again.undo.id })).status, 400)
  await grade(other, 'b', 1)
  assert.equal((await library()).goals[0].resume.question, 'Question A')
})

test('shared questions are scoped to one goal in a multi-goal conversation', async t => {
  const { h, library } = await fixture(t)
  await learn(h, 'g', point('x'), point('g', ['x']))
  await saveQuestion(h, 'x', 'First?')
  await learn(h, 'j', point('j', ['x']))
  await assert.rejects(saveQuestion(h, 'x', 'Ambiguous?'), /goal_id/)
  await saveQuestion(h, 'x', 'Second?', 'j')
  await h.call('techtree_record', { node_id: 'x', level: 1, evidence: 'answered', goal_id: 'j' })
  const entries = (await library()).goals
  assert.equal(entries.find(e => e.goal.id === 'g').resume.question, 'First?')
  assert.equal(entries.find(e => e.goal.id === 'j').resume.question, undefined)
})

test('raise windows span hosts, restarts, merged IDs and six different points', async t => {
  const { file, h } = await fixture(t)
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  await learn(h, 'root', ...ids.map(id => point(id)), point('root', ids))
  await grade(h, 'a', 1)
  const other = fakeHarness(file, 's2')
  await other.call('techtree_view', { goal_id: 'root' })
  await assert.rejects(grade(other, 'a', 2), /just went up/)
  assert.equal((await h.manage({ type: 'merge', from: 'a', into: 'b' })).status, 200)
  await assert.rejects(grade(other, 'b', 2), /just went up/)
  for (const id of ['c', 'd', 'e', 'f']) await grade(h, id, 1)
  const results = await Promise.allSettled([grade(h, 'g', 1), grade(other, 'h', 1)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.match(results.find(r => r.status === 'rejected').reason.message, /at most 6/)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  for (const event of stored.recentRaises) event.at -= 60001
  await writeFile(file, JSON.stringify(stored))
  await grade(other, 'b', 2)
})

test('an unrelated conversation cannot change mastery by guessing a node ID', async t => {
  const { h, file } = await fixture(t)
  await learn(h, 'a', point('a'))
  const second = fakeHarness(file, 's2')
  await assert.rejects(grade(second, 'a', 1), /techtree_view/)
  await learn(second, 'b', point('b'))
  await assert.rejects(grade(second, 'a', 1), /techtree_view/)
  await second.call('techtree_view', { goal_id: 'a' })
  await grade(second, 'a', 1)
})

test('legacy roots including singletons survive adoption as prerequisites, then restart', async t => {
  const { h, file, library } = await fixture(t)
  await writeFile(file, JSON.stringify({ version: 1, nodes: { a: point('a'), b: point('b', ['a']), x: point('x') } }))
  await learn(h, 'c', point('c', ['b', 'x']))
  await learn(fakeHarness(file), 'd', point('d', ['c']))
  assert.deepEqual((await library()).goals.map(g => g.goal.id).sort(), ['b', 'c', 'd', 'x'])
})

const plan = {
  goal_id: 'lagrange_mvt',
  nodes: [
    { id: 'limit', name: '极限', type: 'concept', summary: 's', prerequisites: [] },
    { id: 'derivative', name: '导数的定义', type: 'concept', summary: 's', prerequisites: ['limit'] },
    { id: 'rolle_theorem', name: '罗尔定理', type: 'theorem', summary: 's', prerequisites: ['derivative'] },
    { id: 'lagrange_mvt', name: '拉格朗日中值定理', type: 'theorem', summary: 's', prerequisites: ['rolle_theorem'] },
  ],
}

test('plugin declares the services it uses and registers tools + prompt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const h = fakeHarness(join(dir, 'k.json'))
    await new Promise(r => setImmediate(r))
    assert.deepEqual(inject, ['tools', 'systemPrompt', 'sessionProjections'])
    assert.deepEqual([...h.tools.keys()].sort(), ['techtree_checkpoint', 'techtree_merge', 'techtree_plan', 'techtree_record', 'techtree_view'])
    assert.equal(h.sections[0].name, 'plugin:techtree')
    assert.equal(h.projection().key, 'techtree')
    assert.equal(h.projection().wire.summary, false)
    for (const tool of h.tools.values()) {
      assert.equal(tool.parameters.type, 'object')
      assert.equal(typeof tool.output.render, 'function')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('plan -> record -> view flows through meta into the projection and the knowledge file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  const file = join(dir, 'nested', 'k.json')
  try {
    const h = fakeHarness(file)
    await new Promise(r => setImmediate(r)) // projection handle resolves

    const planned = await h.call('techtree_plan', plan)
    assert.equal(planned.state.goals[0].id, 'lagrange_mvt')
    assert.equal(planned.state.nodes.length, 4)
    assert.match(planned.content[0].text, /4 new, 0 reused/)
    assert.match(planned.content[0].text, /Learnable now .*limit/)
    // canonical view returns the same reference when an unrelated event arrives
    const same = h.projection().apply(planned.state, { type: 'assistant/message', data: {} })
    assert.equal(same, planned.state)

    const lit = await h.call('techtree_record', { node_id: 'limit', level: 1, evidence: 'explained epsilon-delta in own words' })
    assert.equal(lit.state.nodes.find(n => n.id === 'limit').mastery, 1)
    assert.match(lit.content[0].text, /Learnable now .*derivative/)

    // A second goal in the same session keeps the first one.
    await h.call('techtree_plan', {
      goal_id: 'taylor',
      nodes: [{ id: 'taylor', name: '泰勒公式', type: 'theorem', summary: 's', prerequisites: ['lagrange_mvt'] }],
    })
    const view = await h.call('techtree_view', {})
    assert.deepEqual(view.state.goals.map(g => g.id), ['lagrange_mvt', 'taylor'])
    assert.equal(view.state.nodes.length, 5)

    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.nodes.limit.mastery, 1)
    assert.equal(saved.nodes.limit.history.length, 1)

    // A fresh session (new log) on the same knowledge file sees earlier mastery.
    const h2 = fakeHarness(file)
    await new Promise(r => setImmediate(r))
    const empty = await h2.call('techtree_view', {})
    assert.equal(empty.value.snapshot, null)
    assert.equal(empty.state, null)
    assert.match(empty.content[0].text, /1 lit/)
    const reopened = await h2.call('techtree_view', { goal_id: 'lagrange_mvt' })
    assert.equal(reopened.state.nodes.find(n => n.id === 'limit').mastery, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('invalid calls throw model-readable errors and leave the file untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  const file = join(dir, 'k.json')
  try {
    const h = fakeHarness(file)
    await new Promise(r => setImmediate(r))
    await assert.rejects(h.call('techtree_plan', { goal_id: 'x', nodes: [{ id: 'x', name: 'X', prerequisites: ['ghost'] }] }), /unknown prerequisite "ghost"/)
    await assert.rejects(readFile(file), /ENOENT/)
    await h.call('techtree_plan', plan)
    await assert.rejects(h.call('techtree_record', { node_id: 'limit', level: 1 }), /evidence is required/)
    // the store keeps working after a failed write attempt
    await h.call('techtree_record', { node_id: 'limit', level: 1, evidence: 'proved a limit' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('projection schema rejects malformed state', () => {
  const h = fakeHarness('/nonexistent/k.json')
  assert.equal(h.projection().stateSchema.parse(null), null)
  assert.throws(() => h.projection().stateSchema.parse({ goals: 'x' }), /invalid/)
})

test('hooks persist, goals are remembered, and the library route serves every goal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const file = join(dir, 'k.json')
    const h = fakeHarness(file)
    await new Promise(r => setImmediate(r))
    const withHooks = { ...plan, nodes: plan.nodes.map(n => (n.id === 'rolle_theorem' ? { ...n, hook: '过山车起点终点一样高，中间必有一处是平的' } : n)) }
    const { state } = await h.call('techtree_plan', withHooks)
    assert.equal(state.nodes.find(n => n.id === 'rolle_theorem').hook, '过山车起点终点一样高，中间必有一处是平的')
    // Re-planning without a hook keeps it; with one, replaces it.
    const again = await h.call('techtree_plan', plan)
    assert.equal(again.state.nodes.find(n => n.id === 'rolle_theorem').hook, '过山车起点终点一样高，中间必有一处是平的')
    assert.match(again.value.text, /limit "极限" .*no-hook/)
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.goals.lagrange_mvt.name, '拉格朗日中值定理')
    // The authenticated GET route returns each goal with its tree.
    assert.equal(h.routes.length, 1)
    assert.equal(h.routes[0].path, '/api/techtree/library')
    assert.deepEqual(h.routes[0].methods, ['GET', 'POST'])
    const response = await h.routes[0].fetch(new Request('http://x/api/techtree/library'))
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
    const body = await response.json()
    assert.deepEqual(body.goals.map(g => g.goal.id), ['lagrange_mvt'])
    assert.equal(body.goals[0].nodes.length, 4)
    // Tutor prompt asks for hooks and allows skip-ahead challenges.
    assert.match(h.sections[0].text, /hook/)
    assert.match(h.sections[0].text, /Skip-ahead challenge/)
    assert.match(h.sections[0].text, /Writing node text/)
    assert.match(h.sections[0].text, /REUSE EXISTING POINTS/)
    assert.match(h.sections[0].text, /glossary/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a second goal sees the map, gets a duplicate hint, and merging lights the shared point there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const h = fakeHarness(join(dir, 'k.json'))
    await new Promise(r => setImmediate(r))
    await h.call('techtree_plan', plan)
    await h.call('techtree_record', { node_id: 'derivative', level: 1, evidence: 'explained it' })
    // A new conversation: its own session log, same knowledge map.
    h.sessionState.clear()
    const view = await h.call('techtree_view', { map: true })
    assert.match(view.value.text, /derivative · 导数的定义 · 1/)
    assert.equal(view.value.snapshot, null)
    const planned = await h.call('techtree_plan', {
      goal_id: 'taylor',
      nodes: [
        { id: 'derivative_definition', name: '导数定义', type: 'concept', summary: 's', prerequisites: [] },
        { id: 'taylor', name: '泰勒公式', type: 'theorem', summary: 's', prerequisites: ['derivative_definition'] },
      ],
    })
    assert.match(planned.value.text, /derivative_definition "导数定义" -> derivative "导数的定义"/)
    const proposed = await h.call('techtree_merge', { from_id: 'derivative_definition', into_id: 'derivative', reason: 'same' })
    assert.match(proposed.value.text, /Suggested merging/)
    assert.equal(proposed.state.nodes.find(n => n.id === 'derivative_definition').mastery, 0)
    const confirmed = await h.manage({ type: 'merge', from: 'derivative_definition', into: 'derivative' })
    assert.equal(confirmed.status, 200)
    const { undo } = await confirmed.json()
    const merged = await h.call('techtree_view', {})
    assert.deepEqual(merged.state.nodes.map(n => [n.id, n.mastery]), [['limit', 0], ['derivative', 1], ['taylor', 0]])
    // The left-Sidebar library shows the merged point lit in both goals.
    const lib = await (await h.routes[0].fetch(new Request('http://x/api/techtree/library'))).json()
    for (const goal of lib.goals) assert.equal(goal.nodes.find(n => n.id === 'derivative').mastery, 1)
    await h.call('techtree_record', { node_id: 'taylor', level: 1, evidence: 'explained the expansion' })
    // Changes to a directly affected node must be kept rather than overwritten by an undo.
    assert.equal((await h.manage({ type: 'undoMerge', id: undo.id })).status, 400)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('goals saved in a conversation follow a merge of their goal point', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const h = fakeHarness(join(dir, 'k.json'))
    await new Promise(r => setImmediate(r))
    await h.call('techtree_plan', { goal_id: 'a2', nodes: [{ id: 'a2', name: 'A two', type: 'concept', summary: 's', prerequisites: [] }] })
    await h.call('techtree_plan', { goal_id: 'b', nodes: [{ id: 'a', name: 'A', type: 'concept', summary: 's', prerequisites: [] }, { id: 'b', name: 'B', type: 'concept', summary: 's', prerequisites: ['a'] }] })
    const response = await h.manage({ type: 'merge', from: 'a2', into: 'a' })
    assert.equal(response.status, 200)
    const { undo } = await response.json()
    const view = await h.call('techtree_view', {})
    assert.deepEqual(view.state.goals.map(g => g.id).sort(), ['a', 'b'])
    assert.equal((await h.manage({ type: 'undoMerge', id: undo.id })).status, 200)
    const restored = await h.call('techtree_view', { goal_id: 'a2' })
    assert.ok(restored.state.goals.some(goal => goal.id === 'a2'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('edits remove a prerequisite and reject stale, cyclic or cross-origin writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const h = fakeHarness(join(dir, 'k.json'))
    await h.call('techtree_plan', plan)
    const edit = { type: 'prerequisites', id: 'derivative', prerequisites: [], expected: ['limit'] }
    assert.equal((await h.routes[0].fetch(new Request('http://x/api/techtree/library', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-techtree-action': '1', 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify(edit),
    }))).status, 403)
    assert.equal((await h.manage({ ...edit, prerequisites: ['lagrange_mvt'] })).status, 400)
    assert.equal((await h.manage(edit)).status, 200)
    assert.equal((await h.manage(edit)).status, 400)
    const refreshed = await h.call('techtree_view', {})
    assert.deepEqual(refreshed.state.nodes.find(n => n.id === 'derivative').prerequisites, [])
    const replanned = await h.call('techtree_plan', plan)
    assert.deepEqual(replanned.state.nodes.find(n => n.id === 'derivative').prerequisites, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('checkpoints point to the original conversation and clear the question after grading', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const file = join(dir, 'k.json')
    const h = fakeHarness(file)
    await h.call('techtree_plan', plan)
    await h.call('techtree_checkpoint', { node_id: 'limit', question: 'What is a limit?' })
    const secondHost = fakeHarness(file)
    const getResume = async () => (await (await secondHost.routes[0].fetch()).json()).goals[0].resume
    const checkpoint = await getResume()
    assert.equal(checkpoint.sessionId, h.session.id)
    assert.equal(checkpoint.nodeId, 'limit')
    assert.equal(checkpoint.question, 'What is a limit?')
    await h.call('techtree_record', { node_id: 'limit', level: 1, evidence: 'explained it' })
    assert.equal((await getResume()).question, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('independent processes keep both writes, and a damaged primary falls back to the previous valid map', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const path = join(dir, 'k.json')
    const h = fakeHarness(path)
    await h.call('techtree_plan', plan)
    const child = `
      import { createStore } from ${JSON.stringify(new URL('../store.js', import.meta.url).href)};
      const [path, id] = process.argv.slice(1);
      await createStore(path).update(current => ({
        ...current, nodes: { ...current.nodes, [id]: { id, name: id, prerequisites: [] } }
      }));
    `
    const runChild = promisify(execFile)
    await Promise.all(['first', 'second'].map(id => runChild(process.execPath, ['--input-type=module', '-e', child, path, id])))
    const saved = JSON.parse(await readFile(path, 'utf8'))
    const backup = JSON.parse(await readFile(path + '.bak', 'utf8'))
    assert.ok(saved.nodes.first && saved.nodes.second)
    assert.equal(Number(Boolean(backup.nodes.first)) + Number(Boolean(backup.nodes.second)), 1)
    await writeFile(path, '{broken', 'utf8')
    const view = await h.call('techtree_view', { map: true })
    assert.match(view.value.text, /limit/)
    assert.equal(/first/.test(view.value.text), Boolean(backup.nodes.first))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('lighting rules: one level per check, no second raise of the same point right away', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tt-'))
  try {
    const h = fakeHarness(join(dir, 'k.json'))
    await new Promise(r => setImmediate(r))
    await h.call('techtree_plan', plan)
    await assert.rejects(h.call('techtree_record', { node_id: 'limit', level: 3, evidence: 'x' }), /at most one level/)
    await h.call('techtree_record', { node_id: 'limit', level: 1, evidence: 'explained it' })
    await assert.rejects(h.call('techtree_record', { node_id: 'limit', level: 2, evidence: 'x' }), /just went up a level/)
    // Other points, and marking weak or unlit, are still fine.
    await h.call('techtree_record', { node_id: 'derivative', level: 1, evidence: 'explained it' })
    const weak = await h.call('techtree_record', { node_id: 'limit', level: 1, weak: true, evidence: 'gap shown' })
    assert.equal(weak.state.nodes.find(n => n.id === 'limit').weak, true)
    await assert.rejects(h.call('techtree_merge', { from_id: 'limit', into_id: 'derivative', reason: 'x' }), /prerequisite of the other/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('reopening a goal only reveals pending questions belonging to this session', async t => {
  const { h, file } = await fixture(t)
  await learn(h, 'g', point('g'))
  await saveQuestion(h, 'g', 'Original question?')
  const second = fakeHarness(file, 's2')
  assert.doesNotMatch((await second.call('techtree_view', { goal_id: 'g' })).value.text, /Original question/)
  await saveQuestion(second, 'g', 'Different question?')
  const text = (await h.call('techtree_view', {})).value.text
  assert.match(text, /Original question/)
  assert.doesNotMatch(text, /Different question/)
  await grade(h, 'g', 1)
  assert.doesNotMatch((await h.call('techtree_view', {})).value.text, /Original question/)
  assert.match((await second.call('techtree_view', {})).value.text, /Different question/)
})

test('invalid references, cycles and invalid mastery use the last valid backup without overwriting it', async t => {
  const { h, file, library } = await fixture(t)
  await learn(h, 'goal', point('a'), point('goal', ['a']))
  const valid = await readFile(file, 'utf8')
  await writeFile(file + '.bak', valid)
  for (const patch of [{ prerequisites: ['lost'] }, { prerequisites: ['goal'] }, { mastery: 10 }]) {
    const broken = JSON.parse(valid)
    Object.assign(broken.nodes.a, patch)
    await writeFile(file, JSON.stringify(broken))
    assert.deepEqual((await library()).goals[0].nodes.map(n => n.id), ['a', 'goal'])
  }
  await grade(h, 'a', 1)
  assert.equal(await readFile(file + '.bak', 'utf8'), valid)
  assert.equal((await library()).goals[0].nodes[0].mastery, 1)
})

test('two Node processes cannot both consume the last raise in the shared window', async t => {
  const { h, file } = await fixture(t)
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  await learn(h, 'root', ...ids.map(id => point(id)), point('root', ids))
  for (const id of ids.slice(0, 5)) await grade(h, id, 1)
  const child = `
    import { apply } from ${JSON.stringify(new URL('../index.js', import.meta.url).href)}
    import assert from 'node:assert/strict'
    ${fakeHarness.toString()}
    const [path, id] = process.argv.slice(1)
    const host = fakeHarness(path, id)
    await host.call('techtree_view', { goal_id: 'root' })
    try {
      await host.call('techtree_record', { node_id: id, level: 1, evidence: 'verified' })
      console.log('raised')
    } catch (err) {
      assert.match(err.message, /at most 6/)
      console.log('limited')
    }
  `
  const run = promisify(execFile)
  const results = await Promise.all(ids.slice(5).map(id => run(process.execPath, ['--input-type=module', '-e', child, file, id])))
  assert.deepEqual(results.map(r => r.stdout.trim()).sort(), ['limited', 'raised'])
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.recentRaises.length, 6)
  assert.equal(saved.nodes.f.mastery + saved.nodes.g.mastery, 1)
})
