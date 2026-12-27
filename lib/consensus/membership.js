// lib/consensus/membership.js

function normalizeMembers(members) {
  if (!Array.isArray(members) || !members.length)
    throw new Error('raft_membership_required')
  const normalized = [...new Set(members)]
  if (normalized.some(member => {
    return typeof member !== 'string' || !member
  }))
    throw new Error('raft_membership_invalid')
  return normalized.sort()
}

function stable(members) {
  return {
    phase: 'stable',
    members: normalizeMembers(members),
  }
}

function joint(oldMembers, newMembers) {
  return {
    phase: 'joint',
    oldMembers: normalizeMembers(oldMembers),
    newMembers: normalizeMembers(newMembers),
  }
}

function normalizeConfiguration(configuration) {
  if (!configuration ||
    typeof configuration !== 'object')
    throw new Error('raft_membership_invalid')
  if (configuration.phase === 'stable')
    return stable(configuration.members)
  if (configuration.phase === 'joint') {
    return joint(
      configuration.oldMembers,
      configuration.newMembers,
    )
  }
  throw new Error('raft_membership_invalid')
}

function isConfiguration(configuration) {
  try {
    normalizeConfiguration(configuration)
    return true
  } catch (error) {
    return false
  }
}

function voters(configuration) {
  const normalized = normalizeConfiguration(
    configuration,
  )
  if (normalized.phase === 'stable')
    return [...normalized.members]
  return [...new Set([
    ...normalized.oldMembers,
    ...normalized.newMembers,
  ])].sort()
}

function includes(configuration, nodeId) {
  return voters(configuration).includes(nodeId)
}

function majority(members) {
  return Math.floor(
    normalizeMembers(members).length / 2,
  ) + 1
}

function confirmed(members, acknowledgements) {
  const ids = acknowledgements instanceof Set
    ? acknowledgements
    : new Set(acknowledgements || [])
  return normalizeMembers(members).filter(member => {
    return ids.has(member)
  }).length
}

function hasQuorum(configuration, acknowledgements) {
  const normalized = normalizeConfiguration(
    configuration,
  )
  if (normalized.phase === 'stable') {
    return confirmed(
      normalized.members,
      acknowledgements,
    ) >= majority(normalized.members)
  }
  return confirmed(
    normalized.oldMembers,
    acknowledgements,
  ) >= majority(normalized.oldMembers) &&
    confirmed(
      normalized.newMembers,
      acknowledgements,
    ) >= majority(normalized.newMembers)
}

function quorumStatus(
  configuration,
  acknowledgements,
) {
  const normalized = normalizeConfiguration(
    configuration,
  )
  if (normalized.phase === 'stable') {
    const count = confirmed(
      normalized.members,
      acknowledgements,
    )
    const required = majority(normalized.members)
    return {
      phase: 'stable',
      available: count >= required,
      stable: {
        confirmed: count,
        required,
      },
    }
  }
  const oldConfirmed = confirmed(
    normalized.oldMembers,
    acknowledgements,
  )
  const newConfirmed = confirmed(
    normalized.newMembers,
    acknowledgements,
  )
  const oldRequired = majority(
    normalized.oldMembers,
  )
  const newRequired = majority(
    normalized.newMembers,
  )
  return {
    phase: 'joint',
    available: oldConfirmed >= oldRequired &&
      newConfirmed >= newRequired,
    old: {
      confirmed: oldConfirmed,
      required: oldRequired,
    },
    new: {
      confirmed: newConfirmed,
      required: newRequired,
    },
  }
}

function sameConfiguration(left, right) {
  try {
    return JSON.stringify(
      normalizeConfiguration(left),
    ) === JSON.stringify(
      normalizeConfiguration(right),
    )
  } catch (error) {
    return false
  }
}

module.exports = {
  normalizeMembers,
  normalizeConfiguration,
  isConfiguration,
  stable,
  joint,
  voters,
  includes,
  majority,
  hasQuorum,
  quorumStatus,
  sameConfiguration,
}
