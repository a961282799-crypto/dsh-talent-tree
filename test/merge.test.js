import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildLibrary, buildSnapshot, emptyStore, goalsContaining, likelyDuplicates, mapDigest, mergeNodes, mergePlan, mergeWithUndo, nameSimilarity, recordMastery, rememberGoal, undoMerge, validatePlan } from '../graph.js'

const n = (id, name, pre = []) => ({ id, name, type: 'concept', summary: 's', hook: 'h', prerequisites: pre })
const now = 1_800_000_000_000

test('retired IDs remain reserved, including after a second merge and undo', () => {
  const base = plan(emptyStore(), 'goal', [n('a', 'Alpha'), n('b', 'Beta'), n('c', 'Gamma'), n('goal', 'Goal', ['a'])]).store
  base.study = { goal: { sessionId: 's', nodeId: 'a', question: 'Why?', at: now } }
  base.mergeSuggestions = { a: { into: 'b', reason: 'duplicate' } }
  const first = mergeWithUndo(base, 'a', 'b', '1')
  const second = mergeWithUndo(first, 'b', 'c', '2')
  assert.throws(() => plan(second, 'a', [n('a', 'Other')]), /merged.*c/)
  assert.equal(second.study.goal.nodeId, 'c')
  assert.deepEqual(second.mergeSuggestions, {})
  const extended = plan(second, 'new', [n('new', 'New', ['a', 'c'])])
  assert.deepEqual(extended.store.nodes.new.prerequisites, ['c'])
  const restored = undoMerge(second, '2')
  assert.equal(restored.study.goal.nodeId, 'b')
  assert.equal(restored.mergedInto.a, 'b')
  const old = { ...first, study: base.study }
  assert.equal(buildLibrary(old, now).goals[0].resume.nodeId, 'b')
})

test('a replan cannot move a medal to an unrelated concept or change its type', () => {
  const base = plan(emptyStore(), 'x', [n('x', 'C++')]).store
  const learned = recordMastery(base, { node_id: 'x', level: 2, evidence: 'ok' }, now)
  assert.throws(() => plan(learned, 'x', [n('x', 'C#')]), /different|already/)
  assert.throws(() => plan(learned, 'x', [{ ...n('x', 'C++'), type: 'skill' }]), /different|already/)
  assert.equal(likelyDuplicates(plan(learned, 'y', [n('y', 'C#')]).store, ['y']).length, 0)
})

test('a recent weak result survives a merge with an older, higher medal', () => {
  let s = plan(emptyStore(), 'b', [n('a', 'Alpha'), n('b', 'Beta')]).store
  s = recordMastery(s, { node_id: 'a', level: 3, evidence: 'applied' }, now - 100)
  s = recordMastery(s, { node_id: 'b', level: 1, weak: true, evidence: 'gap' }, now)
  for (const pair of [['a', 'b'], ['b', 'a']]) {
    const m = mergeNodes(s, ...pair)
    const node = m.nodes[pair[1]]
    assert.equal(node.mastery, 3)
    assert.equal(node.weak, true)
    assert.equal(node.history.at(-1).evidence, 'gap')
    assert.equal(recordMastery(m, { node_id: node.id, level: 3, evidence: 'passed' }, now + 1).nodes[node.id].weak, false)
  }
})
const plan = (store, goal_id, nodes) => {
  const out = mergePlan(store, validatePlan({ goal_id, nodes }))
  return { ...out, store: rememberGoal(out.store, out.goal, now) }
}

test('names: different wordings of one idea score high, unrelated ones low', () => {
  assert.equal(nameSimilarity('导数的定义', '导数定义'), 1)
  assert.ok(nameSimilarity('连续性', '函数的连续性') >= 0.72)
  assert.ok(nameSimilarity('罗尔定理', '拉格朗日中值定理') < 0.5)
  assert.ok(nameSimilarity('矩阵乘法', '矩阵转置') < 0.5)
})

test('duplicates are found, merged with the better mastery, and show in both goals', () => {
  let k = plan(emptyStore(), 'lagrange', [n('limit', '极限'), n('derivative', '导数的定义', ['limit']), n('lagrange', '拉格朗日中值定理', ['derivative'])]).store
  k = recordMastery(k, { node_id: 'derivative', level: 2, evidence: 'ok' }, now)
  const second = plan(k, 'taylor', [n('derivative_definition', '导数定义'), n('taylor', '泰勒公式', ['derivative_definition'])])
  assert.deepEqual(likelyDuplicates(second.store, second.added).map(d => [d.id, d.existingId]), [['derivative_definition', 'derivative']])
  const m = mergeNodes(second.store, 'derivative_definition', 'derivative')
  assert.equal(m.nodes.derivative.mastery, 2)
  assert.ok(m.nodes.derivative.aliases.includes('导数定义'))
  assert.deepEqual(buildSnapshot(m, [{ id: 'taylor' }], now).nodes.map(x => x.id), ['limit', 'derivative', 'taylor'])
  assert.deepEqual(goalsContaining(m, 'derivative').map(g => g.id).sort(), ['lagrange', 'taylor'])
  assert.match(mapDigest(m), /derivative · 导数的定义 · 2/)
})

test('merge refuses points that build on each other, unknown ids and self-merges', () => {
  const k = plan(emptyStore(), 'b', [n('a', 'A'), n('b', 'B', ['a'])]).store
  assert.throws(() => mergeNodes(k, 'a', 'b'), /prerequisite of the other/)
  assert.throws(() => mergeNodes(k, 'a', 'a'), /itself/)
  assert.throws(() => mergeNodes(k, 'nope', 'a'), /unknown/)
})

test('snapshots carry the latest evidence so the card can show why a point is lit', () => {
  let k = plan(emptyStore(), 'a', [n('a', 'A')]).store
  k = recordMastery(k, { node_id: 'a', level: 1, evidence: '用自己的话讲清楚了' }, now)
  assert.equal(buildSnapshot(k, [{ id: 'a' }], now).nodes[0].evidence, '用自己的话讲清楚了')
})
