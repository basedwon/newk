// examples/memory.js

const assert = require('node:assert/strict')
const Newk = require('newk')

async function main() {
  const alice = await Newk.init({ id: 'alice' })
  const bob = await Newk.init({ id: 'bob' })
  try {
    const topic = 'room.example'
    bob.route('chat/ping', data => ({ pong: data.text }), { text: 'string' })
    const reply = await alice.send(bob.identity.getAddr(), 'chat/ping', {
      text: 'hello',
    })
    assert.deepEqual(reply, { pong: 'hello' })
    await bob.subscribe(topic)
    const replies = await alice.publish(topic, 'chat/ping', {
      text: 'everyone',
    }, { awaitReply: true })
    assert.deepEqual(replies[0].result, { pong: 'everyone' })
    console.log(reply, replies[0].result)
  } finally {
    await Promise.all([alice.stop(), bob.stop()])
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
