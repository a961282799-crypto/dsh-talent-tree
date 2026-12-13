/**
 * Pure knowledge-graph logic for the talent tree: validation, merging, cycle
 * checks, prerequisite closure, node states and session snapshots.
 * No I/O here, so the Host plugin and the tests share it.
 */

export const NODE_TYPES = ['concept', 'theorem', 'method', 'proof_idea', 'skill']
export const MAX_LEVEL = 3
/** Days before a lit node starts fading, by mastery level (bronze, silver, gold). */
export const REVIEW_DAYS = { 1: 3, 2: 7, 3: 21 }

const ID_RE = /^(?!constructor$)[a-z0-9][a-z0-9_]{0,63}$/
/** Longest kept "hook": the one formula, idea or question that makes a point intriguing. */
export const HOOK_MAX = 160
/** At most this many glossary entries per node: the symbols its formulas use, each in plain words. */
export const GLOSSARY_MAX = 6

/** Clean a model-written glossary: [{ term, meaning }], both non-empty strings. */
export function cleanGlossary(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(e => e && typeof e.term === 'string' && typeof e.meaning === 'string' && e.term.trim() && e.meaning.trim())
    .slice(0, GLOSSARY_MAX)
    .map(e => ({ term: e.term.trim().slice(0, 60), meaning: e.meaning.trim().slice(0, 160) }))
}

/** Formula-looking text outside $…$ (√x, x_k, x^2): written before formulas were typeset. */
export function hasPlainMath(text) {
  if (typeof text !== 'string') return false
  const outside = text.replace(/\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)/g, '')
  return /√|[A-Za-z0-9)]_(\{|[A-Za-z0-9](?![A-Za-z0-9]))|[A-Za-z0-9)]\^[A-Za-z0-9{]/.test(outside)
}

const hasMath = text => typeof text === 'string' && /\$[^$]+\$/.test(text)

/** Preserve punctuation and operators that distinguish concepts such as C++ and C#. */
export function normalizeName(name) {
  return String(name).normalize('NFC').trim().replace(/\s+/gu, ' ')
}

/** Allow common presentation-only changes without using fuzzy matching for identity. */
function displayKey(name) {
  return normalizeName(name)
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/\\sqrt\{([^{}]+)\}/g, '√$1')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
    .replace(/([_^])\{(\w)\}/g, '$1$2')
}

export function liveId(store, id) {
  const seen = new Set()
  while (Object.hasOwn(store.mergedInto ?? {}, id)) {
    if (seen.has(id)) throw new Error('Circular knowledge point redirect')
    seen.add(id)
    id = store.mergedInto[id]
  }
  return id
}

/** An empty knowledge map. */
export function emptyStore() {
  return { version: 1, nodes: {} }
}

/**
 * Check and clean one plan request from the model.
 * @returns {{ goal: {id: string, name: string}, nodes: object[] }}
 * @throws Error with a model-readable message on any problem.
 */
export function validatePlan(args) {
  if (args === null || typeof args !== 'object') throw new Error('arguments must be an object')
  const goalId = args.goal_id
  if (typeof goalId !== 'string' || !ID_RE.test(goalId)) {
    throw new Error(`goal_id must be lower_snake_case ASCII (got ${JSON.stringify(goalId)})`)
  }
  if (!Array.isArray(args.nodes) || args.nodes.length === 0) throw new Error('nodes must be a non-empty array')
  if (args.nodes.length > 60) throw new Error('at most 60 nodes per plan; plan the deeper layers later with another call')
  const seen = new Set()
  const nodes = args.nodes.map((raw, i) => {
    const where = `nodes[${i}]`
    if (raw === null || typeof raw !== 'object') throw new Error(`${where} must be an object`)
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) throw new Error(`${where}.id must be lower_snake_case ASCII (got ${JSON.stringify(raw.id)})`)
    if (seen.has(raw.id)) throw new Error(`duplicate node id "${raw.id}"`)
    seen.add(raw.id)
    if (typeof raw.name !== 'string' || raw.name.trim() === '') throw new Error(`${where}.name is required`)
    const type = raw.type ?? 'concept'
    if (!NODE_TYPES.includes(type)) throw new Error(`${where}.type must be one of ${NODE_TYPES.join(', ')}`)
    const prerequisites = raw.prerequisites ?? []
    if (!Array.isArray(prerequisites) || prerequisites.some(p => typeof p !== 'string' || !ID_RE.test(p))) {
      throw new Error(`${where}.prerequisites must be an array of node ids`)
    }
    if (prerequisites.includes(raw.id)) throw new Error(`node "${raw.id}" lists itself as a prerequisite`)
    const minutes = raw.est_minutes
    const hook = typeof raw.hook === 'string' ? raw.hook.trim().slice(0, HOOK_MAX) : ''
    const glossary = cleanGlossary(raw.glossary)
    return {
      id: raw.id,
      name: raw.name.trim(),
      type,
      summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
      ...(hook ? { hook } : {}),
      ...(glossary.length ? { glossary } : {}),
      prerequisites: [...new Set(prerequisites)],
      ...(Number.isFinite(minutes) && minutes > 0 ? { est_minutes: Math.round(minutes) } : {}),
    }
  })
  if (!seen.has(goalId)) throw new Error(`the goal "${goalId}" must itself appear in nodes`)
  const goalNode = nodes.find(n => n.id === goalId)
  return { goal: { id: goalId, name: goalNode.name }, nodes }
}

/**
 * Find a cycle in a prerequisite map, if any.
 * @param {Record<string, {prerequisites: string[]}>} nodes
 * @returns {string[] | undefined} the ids on one cycle.
 */
export function findCycle(nodes) {
  const state = new Map() // 1 = visiting, 2 = done
  const stack = []
  const visit = id => {
    state.set(id, 1)
    stack.push(id)
    for (const p of nodes[id]?.prerequisites ?? []) {
      if (!(p in nodes)) continue
      const s = state.get(p)
      if (s === 1) return [...stack.slice(stack.indexOf(p)), p]
      if (s === undefined) {
        const found = visit(p)
        if (found) return found
      }
    }
    stack.pop()
    state.set(id, 2)
    return undefined
  }
  for (const id of Object.keys(nodes)) {
    if (!state.has(id)) {
      const found = visit(id)
      if (found) return found
    }
  }
  return undefined
}

/**
 * Merge a validated plan into the knowledge map without mutating it.
 * A planned node whose id or normalized name matches an existing node merges
 * into that node: its mastery is kept and new prerequisites are added.
 * @returns {{ store: object, goal: {id, name}, remapped: Record<string,string>, added: string[], merged: string[] }}
 * @throws Error when prerequisites are unknown or the merge would create a cycle.
 */
export function mergePlan(store, plan) {
  store = preserveLegacyGoals(store)
  const nodes = { ...store.nodes }
  const byName = new Map()
  for (const node of Object.values(nodes)) {
    for (const name of [node.name, ...(node.aliases ?? [])]) {
      const key = `${node.type}:${normalizeName(name)}`
      const match = byName.get(key)
      byName.set(key, match === undefined || match === node.id ? node.id : null)
    }
  }
  // Map every planned id to the id it will live under.
  const remapped = {}
  for (const node of plan.nodes) {
    const target = liveId(store, node.id)
    if (target !== node.id) throw new Error(`"${node.id}" was merged into "${target}"; use the surviving ID or a fresh ID for a different concept`)
    if (Object.hasOwn(nodes, node.id)) {
      const old = nodes[node.id]
      if ((old.type && old.type !== node.type) || ![old.name, ...(old.aliases ?? [])].some(n => displayKey(n) === displayKey(node.name))) {
        throw new Error(`ID "${node.id}" already names "${old.name}" (${old.type ?? 'concept'}); keep its name and type or choose a fresh ID for a different point`)
      }
      continue
    }
    const existing = byName.get(`${node.type}:${normalizeName(node.name)}`)
    if (existing) remapped[node.id] = existing
  }
  const resolve = id => remapped[id] ?? liveId(store, id)
  const plannedIds = new Set(plan.nodes.map(n => resolve(n.id)))
  for (const node of plan.nodes) {
    if (nodes[resolve(node.id)]?.prerequisitesEdited) continue
    for (const p of node.prerequisites) {
      const target = resolve(p)
      if (!plannedIds.has(target) && !(target in nodes)) {
        throw new Error(`node "${node.id}" requires unknown prerequisite "${p}"; include it in nodes or use an existing id`)
      }
    }
  }
  const added = []
  const merged = []
  for (const node of plan.nodes) {
    const id = resolve(node.id)
    const prerequisites = [...new Set(node.prerequisites.map(resolve).filter(p => p !== id))]
    const old = nodes[id]
    if (old === undefined) {
      nodes[id] = { ...node, id, prerequisites, mastery: 0 }
      added.push(id)
    } else {
      const aliases = new Set(old.aliases ?? [])
      // Same id: the plan may rename (e.g. to typeset a formula); the old name stays an alias.
      // Matched by name only: keep the existing name and remember the new spelling.
      const renamed = node.id === id && node.name !== old.name
      if (normalizeName(node.name) !== normalizeName(old.name)) aliases.add(renamed ? old.name : node.name)
      nodes[id] = {
        ...old,
        ...(renamed ? { name: node.name } : {}),
        // A re-plan may rewrite the summary (e.g. to typeset its formulas); an empty one keeps the old.
        summary: node.summary || old.summary,
        // A re-plan may add or improve a hook; an omitted hook keeps the old one.
        ...(node.hook || old.hook ? { hook: node.hook || old.hook } : {}),
        ...(node.glossary || old.glossary ? { glossary: node.glossary || old.glossary } : {}),
        est_minutes: old.est_minutes ?? node.est_minutes,
        prerequisites: old.prerequisitesEdited ? old.prerequisites : [...new Set([...old.prerequisites, ...prerequisites])],
        ...(aliases.size > 0 ? { aliases: [...aliases] } : {}),
      }
      merged.push(id)
    }
  }
  const cycle = findCycle(nodes)
  if (cycle) throw new Error(`prerequisites form a cycle: ${cycle.join(' -> ')}; a prerequisite must be more basic than the node that needs it`)
  const goalId = resolve(plan.goal.id)
  return { store: { ...store, nodes }, goal: { id: goalId, name: nodes[goalId].name }, remapped, added, merged }
}

/**
 * Record a mastery judgement for one node without mutating the store.
 * @param {{node_id: string, level: number, weak?: boolean, evidence?: string}} args
 * @param {number} now - epoch milliseconds.
 */
export function recordMastery(store, args, now) {
  if (args === null || typeof args !== 'object') throw new Error('arguments must be an object')
  const id = liveId(store, args.node_id)
  if (typeof id !== 'string' || !Object.hasOwn(store.nodes, id)) throw new Error(`unknown node "${args.node_id}"; call techtree_view to see valid ids`)
  const node = store.nodes[id]
  const level = args.level
  if (!Number.isInteger(level) || level < 0 || level > MAX_LEVEL) throw new Error('level must be an integer 0-3')
  if (typeof args.evidence !== 'string' || args.evidence.trim() === '') {
    throw new Error('evidence is required: say how the learner showed (or failed to show) understanding')
  }
  const history = [...(node.history ?? []), { at: now, level, weak: args.weak === true, evidence: args.evidence.trim().slice(0, 500) }].slice(-20)
  const next = { ...node, mastery: level, weak: args.weak === true, reviewedAt: now, history }
  return { ...store, nodes: { ...store.nodes, [node.id]: next } }
}

/** Every id the goals depend on, goals included. */
export function closure(store, goalIds) {
  const out = new Set()
  const walk = id => {
    if (out.has(id) || !(id in store.nodes)) return
    out.add(id)
    for (const p of store.nodes[id].prerequisites) walk(p)
  }
  goalIds.forEach(walk)
  return out
}

/** Whether a lit node is overdue for review. */
export function isFading(node, now) {
  if (!(node.mastery >= 1) || node.reviewedAt === undefined) return false
  return now - node.reviewedAt > REVIEW_DAYS[node.mastery] * 86_400_000
}

/** 'lit' | 'available' | 'locked' for one node of a snapshot or store. */
export function nodeState(node, byId) {
  if (node.mastery >= 1) return 'lit'
  return node.prerequisites.every(p => (byId[p]?.mastery ?? 0) >= 1) ? 'available' : 'locked'
}

/**
 * The complete per-session view: goals plus every node they need, in
 * prerequisite-first order. Snapshots are what the session log carries.
 */
export function buildSnapshot(store, goals, now) {
  const ids = closure(store, goals.map(g => g.id))
  const order = topoOrder(store.nodes, ids)
  const nodes = order.map(id => {
    const n = store.nodes[id]
    return {
      id: n.id,
      name: n.name,
      type: n.type,
      summary: n.summary,
      ...(n.hook ? { hook: n.hook } : {}),
      ...(n.glossary?.length ? { glossary: n.glossary } : {}),
      prerequisites: n.prerequisites.filter(p => ids.has(p)),
      mastery: n.mastery ?? 0,
      ...(n.weak ? { weak: true } : {}),
      ...(n.reviewedAt !== undefined ? { reviewedAt: n.reviewedAt } : {}),
      ...(n.est_minutes !== undefined ? { est_minutes: n.est_minutes } : {}),
      ...(n.history?.length ? { evidence: n.history[n.history.length - 1].evidence } : {}),
    }
  })
  return { version: 1, goals: goals.map(g => ({ id: g.id, name: store.nodes[g.id]?.name ?? g.name })), nodes, at: now }
}

/** Prerequisite-first order of the given ids (stable by insertion). */
export function topoOrder(nodes, ids) {
  const out = []
  const done = new Set()
  const visit = id => {
    if (done.has(id)) return
    done.add(id)
    for (const p of nodes[id].prerequisites) if (ids.has(p)) visit(p)
    out.push(id)
  }
  ids.forEach(visit)
  return out
}

const LEVEL_NAMES = ['未点亮', '铜·了解', '银·理解', '金·会用']

/** A compact model-facing description of a snapshot. */
export function describeSnapshot(snapshot, now) {
  const byId = Object.fromEntries(snapshot.nodes.map(n => [n.id, n]))
  const lines = []
  const lit = snapshot.nodes.filter(n => n.mastery >= 1).length
  lines.push(`Goals: ${snapshot.goals.map(g => `${g.name} (${g.id})`).join(', ')}`)
  lines.push(`Progress: ${lit}/${snapshot.nodes.length} lit`)
  const frontier = []
  for (const n of snapshot.nodes) {
    const state = nodeState(n, byId)
    const flags = [
      state === 'lit' ? LEVEL_NAMES[n.mastery] : state,
      n.weak ? 'WEAK' : '',
      isFading(n, now) ? 'FADING-needs-review' : '',
      n.hook ? '' : 'no-hook',
      [n.name, n.summary, n.hook].some(hasPlainMath) ? 'plain-math' : '',
      [n.name, n.summary, n.hook].some(hasMath) && !n.glossary?.length ? 'no-glossary' : '',
    ].filter(Boolean).join(', ')
    const pre = n.prerequisites.length ? ` <- ${n.prerequisites.join(', ')}` : ''
    lines.push(`- ${n.id} "${n.name}" [${n.type}] {${flags}}${pre}`)
    if (state === 'available') frontier.push(n.id)
  }
  lines.push(`Learnable now (all prerequisites lit): ${frontier.length ? frontier.join(', ') : 'none'}`)
  return lines.join('\n')
}

/**
 * Record a planned goal so the learner's map can list it outside any conversation.
 * Older maps have no goal list; {@link goalsOf} infers one for them.
 */
export function rememberGoal(store, goal, now) {
  const goals = { ...(store.goals ?? {}), [goal.id]: { id: goal.id, name: goal.name, at: now } }
  return { ...store, goals }
}

/** Goals of the map, most recent first: the recorded ones, else the nodes nothing depends on. */
export function goalsOf(store) {
  const recorded = Object.values(store.goals ?? {}).filter(g => g && Object.hasOwn(store.nodes, g.id))
  if (recorded.length) return recorded.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).map(g => ({ ...g, name: store.nodes[g.id].name }))
  const needed = new Set(Object.values(store.nodes).flatMap(n => n.prerequisites))
  return Object.values(store.nodes)
    .filter(n => !needed.has(n.id))
    .map(n => ({ id: n.id, name: n.name, at: n.reviewedAt ?? 0 }))
    .sort((a, b) => b.at - a.at)
}

/** Capture old roots before another plan can turn them into prerequisites. */
export function preserveLegacyGoals(store) {
  if (Object.values(store.goals ?? {}).some(g => g && Object.hasOwn(store.nodes, g.id))) return store
  const inferred = goalsOf(store)
  return inferred.length ? { ...store, goals: Object.fromEntries(inferred.map(g => [g.id, g])) } : store
}

// Keep the original single-checkpoint shape for older clients. Additional pending
// questions can coexist when two goals are merged or studied in different chats.
export function checkpoints(entry) {
  if (!entry) return []
  const { alternatives = [], ...first } = entry
  return [first, ...alternatives]
}

export function resumeEntry(list) {
  const ordered = list.slice().sort((a, b) => Number(!!b.question) - Number(!!a.question) || b.at - a.at)
  const [first, ...pending] = ordered
  const alternatives = pending.filter(c => c.question)
  return alternatives.length ? { ...first, alternatives } : first
}

/** Also repair stale references left by 0.7.0 merges when reading older maps. */
export function liveStudy(store) {
  const study = {}
  for (const [id, entry] of Object.entries(store.study ?? {})) {
    const goal = liveId(store, id)
    const entries = checkpoints(entry).map(c => ({ ...c, nodeId: liveId(store, c.nodeId) }))
    study[goal] = resumeEntry([...checkpoints(study[goal]), ...entries])
  }
  return study
}

/** Every goal with its own tree: what the left-Sidebar panel shows. */
export function buildLibrary(store, now) {
  const study = liveStudy(store)
  return {
    version: 1,
    at: now,
    revision: store.revision ?? 0,
    points: Object.values(store.nodes).map(({ id, name }) => ({ id, name })),
    suggestions: Object.fromEntries(Object.entries(store.mergeSuggestions ?? {})
      .filter(([id, suggestion]) => Object.hasOwn(store.nodes, id) && Object.hasOwn(store.nodes, suggestion.into))),
    undo: store.lastMerge?.undo ?? null,
    goals: goalsOf(store).map(goal => {
      const snapshot = buildSnapshot(store, [goal], now)
      const resume = resumeEntry(checkpoints(study[goal.id]).filter(c => snapshot.nodes.some(n => n.id === c.nodeId)))
      return { goal: snapshot.goals[0], nodes: snapshot.nodes, at: goal.at || now, ...(resume ? { resume } : {}) }
    }),
  }
}

// ---- reusing knowledge across goals ------------------------------------------

/** A name reduced for fuzzy matching: normalized, minus filler characters that wording often adds. */
function looseName(name) {
  return normalizeName(String(name).replace(/\$[^$]*\$/g, m => m.replace(/\\[a-z]+/gi, ''))).toLowerCase().replace(/[\s\p{P}\p{S}的之与和及]+/gu, '')
}

function bigrams(s) {
  const out = new Set()
  if (s.length === 1) out.add(s)
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
  return out
}

/**
 * How alike two knowledge-point names are, 0-1. Containment ("导数" in "导数的定义")
 * and character-pair overlap both count, so different wordings of one idea score high.
 */
export function nameSimilarity(a, b) {
  if ([a, b].some(n => /^[a-z][+#]+$/i.test(normalizeName(n)))) {
    return Number(normalizeName(a).toLowerCase() === normalizeName(b).toLowerCase())
  }
  const x = looseName(a)
  const y = looseName(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length >= 2 && long.includes(short)) return 0.6 + 0.4 * (short.length / long.length)
  const A = bigrams(x)
  const B = bigrams(y)
  let shared = 0
  for (const g of A) if (B.has(g)) shared++
  return (2 * shared) / (A.size + B.size)
}

/** Score at or above which two names are worth asking about. */
export const SIMILAR_AT = 0.72

/**
 * Newly added points that look like points the map already had, best match first.
 * @param {object} store - the map after merging the plan
 * @param {string[]} addedIds - ids the plan created
 * @returns {{ id: string, name: string, existingId: string, existingName: string, score: number }[]}
 */
export function likelyDuplicates(store, addedIds) {
  const added = new Set(addedIds)
  const existing = Object.values(store.nodes).filter(n => !added.has(n.id))
  const out = []
  for (const id of addedIds) {
    const node = store.nodes[id]
    if (!node) continue
    let best = null
    for (const other of existing) {
      const names = [other.name, ...(other.aliases ?? [])]
      const score = Math.max(...names.map(n => nameSimilarity(node.name, n)))
      if (score >= SIMILAR_AT && (!best || score > best.score)) best = { id, name: node.name, existingId: other.id, existingName: other.name, score }
    }
    if (best) out.push(best)
  }
  return out.sort((a, b) => b.score - a.score)
}

/**
 * Merge one knowledge point into another without mutating the store: the
 * learner keeps the better mastery, every reference and goal moves to `intoId`,
 * and the old name stays as an alias.
 * @throws Error when either id is unknown, they are the same, or the merge would form a cycle.
 */
export function mergeNodes(store, fromId, intoId) {
  const from = store.nodes[fromId]
  const into = store.nodes[intoId]
  if (!from) throw new Error(`unknown node "${fromId}"`)
  if (!into) throw new Error(`unknown node "${intoId}"`)
  if (fromId === intoId) throw new Error('cannot merge a node into itself')
  // One building on the other means they are different knowledge.
  if (closure(store, [intoId]).has(fromId) || closure(store, [fromId]).has(intoId)) {
    throw new Error(`"${from.name}" and "${into.name}" are not the same knowledge: one is a prerequisite of the other`)
  }
  const keep = (from.mastery ?? 0) > (into.mastery ?? 0) ? from : into
  const latest = (from.reviewedAt ?? 0) > (into.reviewedAt ?? 0) ? from : into
  const aliases = new Set([...(into.aliases ?? []), ...(from.aliases ?? []), from.name])
  aliases.delete(into.name)
  const history = [...(into.history ?? []), ...(from.history ?? [])].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(-20)
  const reviewed = [into.reviewedAt, from.reviewedAt].filter(v => v !== undefined)
  const merged = {
    ...into,
    summary: into.summary || from.summary,
    ...(into.hook || from.hook ? { hook: into.hook || from.hook } : {}),
    ...(into.glossary?.length || from.glossary?.length ? { glossary: into.glossary?.length ? into.glossary : from.glossary } : {}),
    est_minutes: into.est_minutes ?? from.est_minutes,
    prerequisites: [...new Set([...into.prerequisites, ...from.prerequisites])].filter(p => p !== intoId && p !== fromId),
    mastery: keep.mastery ?? 0,
    weak: from.reviewedAt === into.reviewedAt ? !!(from.weak || into.weak) : latest.weak === true || latest.mastery < keep.mastery,
    ...(reviewed.length ? { reviewedAt: Math.max(...reviewed) } : {}),
    ...(history.length ? { history } : {}),
    ...(aliases.size ? { aliases: [...aliases] } : {}),
  }
  if (merged.est_minutes === undefined) delete merged.est_minutes
  if (!merged.weak) delete merged.weak
  const nodes = {}
  for (const [id, node] of Object.entries(store.nodes)) {
    if (id === fromId) continue
    if (id === intoId) { nodes[id] = merged; continue }
    nodes[id] = node.prerequisites.includes(fromId)
      ? { ...node, prerequisites: [...new Set(node.prerequisites.map(p => (p === fromId ? intoId : p)))].filter(p => p !== id) }
      : node
  }
  const cycle = findCycle(nodes)
  if (cycle) throw new Error(`merging would form a cycle: ${cycle.join(' -> ')}; these are probably not the same knowledge`)
  const goals = { ...(store.goals ?? {}) }
  if (goals[fromId]) {
    if (!goals[intoId]) goals[intoId] = { ...goals[fromId], id: intoId, name: merged.name }
    delete goals[fromId]
  }
  const next = { ...store, nodes, ...(store.goals ? { goals } : {}) }
  if (store.hidden) next.hidden = [...new Set(store.hidden.map(id => (id === fromId ? intoId : id)))]
  return next
}

/**
 * The map as a compact list for the model, so a plan in a new conversation can
 * reuse existing points. Lit and recently studied points come first.
 */
export function mapDigest(store, limit = 400) {
  const all = Object.values(store.nodes)
  if (all.length === 0) return ''
  const ordered = [...all].sort((a, b) => ((b.mastery ?? 0) >= 1) - ((a.mastery ?? 0) >= 1) || (b.reviewedAt ?? 0) - (a.reviewedAt ?? 0))
  const lines = ordered.slice(0, limit).map(n => `${n.id} · ${n.name} · ${n.mastery ?? 0}${n.weak ? 'w' : ''}`)
  if (all.length > limit) lines.push(`(${all.length - limit} more points not listed)`)
  return lines.join('\n')
}

/** Goals (from the map's goal list) whose trees contain the node. */
export function goalsContaining(store, nodeId) {
  return goalsOf(store).filter(g => closure(store, [g.id]).has(nodeId))
}

/** Replace one point's direct dependencies after the learner reviews the affected goals. */
export function replacePrerequisites(store, id, prerequisites, expected) {
  if (!Object.hasOwn(store.nodes, id)) throw new Error('Knowledge point no longer exists')
  const node = store.nodes[id]
  if (JSON.stringify(node.prerequisites) !== JSON.stringify(expected)) {
    throw new Error('Prerequisites changed; reopen the editor to see the current list')
  }
  if (!Array.isArray(prerequisites) || prerequisites.some(p => typeof p !== 'string' || p === id || !Object.hasOwn(store.nodes, p))) {
    throw new Error('Choose existing prerequisite points other than the point itself')
  }
  const nodes = { ...store.nodes, [id]: { ...node, prerequisites: [...new Set(prerequisites)], prerequisitesEdited: true } }
  const cycle = findCycle(nodes)
  if (cycle) throw new Error(`Prerequisites form a cycle: ${cycle.join(' -> ')}`)
  return { ...store, nodes }
}

/** Keep the entries changed by the last confirmed merge so unrelated progress survives undo. */
export function mergeWithUndo(store, fromId, intoId, undoId) {
  store = preserveLegacyGoals(store)
  if (!Object.hasOwn(store.nodes, fromId) || !Object.hasOwn(store.nodes, intoId)) throw new Error('Choose two existing knowledge points')
  const next = mergeNodes(store, fromId, intoId)
  // Flatten redirects so sessions keep resolving the surviving point after repeated merges.
  next.mergedInto = Object.fromEntries(Object.entries(store.mergedInto ?? {}).map(([id, target]) => [id, target === fromId ? intoId : target]))
  next.mergedInto[fromId] = intoId
  next.study = liveStudy(next)
  next.mergeSuggestions = Object.fromEntries(Object.entries(store.mergeSuggestions ?? {})
    .filter(([id, suggestion]) => id !== fromId && suggestion.into !== fromId))
  const sections = ['nodes', 'goals', 'mergedInto', 'study', 'mergeSuggestions']
  const changes = sections.flatMap(section => {
    const before = store[section] ?? {}
    const after = next[section] ?? {}
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(id => {
      if (before[id] === after[id] || (section === 'study' && JSON.stringify(before[id]) === JSON.stringify(after[id]))) return []
      return [{ section, id, before: Object.hasOwn(before, id) ? before[id] : null, after: Object.hasOwn(after, id) ? after[id] : null }]
    })
  })
  if (store.hidden) changes.push({ section: 'hidden', before: store.hidden, after: next.hidden })
  next.lastMerge = { undo: { id: undoId, from: store.nodes[fromId].name, into: store.nodes[intoId].name }, changes }
  return next
}

export function undoMerge(store, undoId) {
  const merge = store.lastMerge
  if (!merge || merge.undo.id !== undoId) throw new Error('This merge is no longer available to undo')
  const next = { ...store, nodes: { ...store.nodes }, goals: { ...store.goals }, mergedInto: { ...store.mergedInto },
    study: { ...store.study }, mergeSuggestions: { ...store.mergeSuggestions } }
  for (const { section, id, before, after } of merge.changes) {
    const value = id === undefined ? store[section] : Object.hasOwn(store[section] ?? {}, id) ? store[section][id] : null
    if (JSON.stringify(value) !== JSON.stringify(after)) throw new Error('A point affected by this merge has changed; undo would discard those changes')
    if (id === undefined) next[section] = before
    else if (before === null) delete next[section][id]
    else next[section][id] = before
  }
  if (findCycle(next.nodes)) throw new Error('Undo would create a prerequisite cycle')
  for (const point of Object.values(next.nodes)) {
    if (point.prerequisites.some(p => !Object.hasOwn(next.nodes, p))) throw new Error('Undo would remove a prerequisite in use')
  }
  delete next.lastMerge
  return next
}
