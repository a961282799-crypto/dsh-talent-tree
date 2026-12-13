import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { emptyStore, findCycle, preserveLegacyGoals } from './graph.js'

/** SQLite supplies an OS-released writer lock; knowledge.json remains the data file. */
export function createStore(dataFile) {
  const file = resolve(dataFile)
  const backup = `${file}.bak`

  async function load() {
    let missing = false
    let firstError
    for (const path of [file, backup]) {
      try {
        const raw = await readFile(path, 'utf8')
        const state = JSON.parse(raw)
        if (state?.version !== 1 || !state.nodes || Array.isArray(state.nodes)
          || typeof state.nodes !== 'object'
          || Object.entries(state.nodes).some(([id, node]) => node?.id !== id || id === 'constructor'
            || !Array.isArray(node.prerequisites)
            || node.prerequisites.some(p => typeof p !== 'string' || !Object.hasOwn(state.nodes, p))
            || (node.mastery !== undefined && ![0, 1, 2, 3].includes(node.mastery)))
          || findCycle(state.nodes)) {
          throw new Error('invalid knowledge map')
        }
        return { state, primary: path === file ? raw : null }
      } catch (error) {
        if (path === file) {
          firstError = error
          missing = error?.code === 'ENOENT'
        } else if (missing && error?.code === 'ENOENT') {
          return { state: emptyStore(), primary: null }
        } else {
          throw new Error(`Cannot read talent tree data at ${file}: ${missing ? error.message : firstError.message}`)
        }
      }
    }
  }

  async function replace(path, contents) {
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, contents, { encoding: 'utf8', flag: 'wx', flush: true })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  }

  return {
    read: async () => (await load()).state,
    async update(change) {
      await mkdir(dirname(file), { recursive: true })
      const { DatabaseSync } = await import('node:sqlite')
      const lock = new DatabaseSync(`${file}.lock.sqlite`)
      try {
        const deadline = Date.now() + 10_000
        while (true) {
          try {
            lock.exec('BEGIN IMMEDIATE')
            break
          } catch (error) {
            if (error.errcode !== 5 || Date.now() >= deadline) throw error
            await delay(30)
          }
        }
        const { state, primary } = await load()
        const current = preserveLegacyGoals(state)
        const changed = change(current)
        if (changed === current) return current
        const next = { ...changed, revision: (state.revision ?? 0) + 1 }
        if (primary !== null) await replace(backup, primary)
        await replace(file, JSON.stringify(next, null, 1))
        return next
      } finally {
        lock.close()
      }
    },
  }
}
