// test/unit/pubsub/topic.test.js
const { expect } = require('chai')
const { isValidTopic, assertTopic, hashTopic, resolveTopic, TOPIC_RE } = require('../../../lib/pubsub/topic')

describe('pubsub/topic', () => {
  it('validates chain-legal topics', () => {
    expect(isValidTopic('room.smoke')).to.equal(true)
    expect(isValidTopic('abc')).to.equal(true)
    expect(isValidTopic('room:smoke')).to.equal(false) // colon illegal
    expect(isValidTopic('ab')).to.equal(false)         // too short
    expect(isValidTopic('-lead')).to.equal(false)      // bad first char
    expect(isValidTopic(123)).to.equal(false)
  })
  it('assertTopic throws on illegal topics', () => {
    expect(() => assertTopic('room:smoke')).to.throw(/Invalid NKN topic/)
    expect(assertTopic('room.smoke')).to.equal('room.smoke')
  })
  it('hashes a word into a chain-legal, deterministic topic', () => {
    const a = hashTopic('our secret room')
    const b = hashTopic('our secret room')
    expect(a).to.equal(b)
    expect(isValidTopic(a)).to.equal(true)
    expect(TOPIC_RE.test(a)).to.equal(true)
    expect(hashTopic('our secret room')).to.not.equal(hashTopic('another room'))
  })
  it('salt produces distinct topics for the same word', () => {
    expect(hashTopic('room', { salt: 'appA' })).to.not.equal(hashTopic('room', { salt: 'appB' }))
  })
  it('resolveTopic hashes only when asked', () => {
    expect(resolveTopic('room.smoke')).to.equal('room.smoke')
    expect(resolveTopic('room.smoke', { hash: true })).to.not.equal('room.smoke')
    // an illegal raw topic can be salvaged by hashInvalid
    expect(isValidTopic(resolveTopic('room:smoke', { hashInvalid: true }))).to.equal(true)
    expect(() => resolveTopic('room:smoke')).to.throw()
  })
})
