// lib/consensus/memory-store.js

class MemoryConsensusStore {
  constructor() {
    this.groups = new Map()
  }
  async load(groupId) {
    return clone(this.groups.get(groupId) || null)
  }
  async save(groupId, state, expectedRevision) {
    const current = this.groups.get(groupId)
    const revision = current ? current.revision : 0
    if (expectedRevision == null)
      throw new Error('consensus_store_revision_required')
    if (expectedRevision !== revision)
      throw new Error('consensus_store_revision_stale')
    if (state.revision !== revision + 1)
      throw new Error('consensus_store_revision_invalid')
    this.groups.set(groupId, clone(state))
  }
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value))
}

module.exports = MemoryConsensusStore
