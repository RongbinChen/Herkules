import test from 'node:test'
import assert from 'node:assert/strict'
import { contractSessionBelongsTo, contractTeamSwitchNote, isExemptContractSession } from './contractPinGate.js'

function fakeJwt(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `e30.${body}.sig`
}

test('an exempt session switches teams without asking for a PIN', () => {
  assert.equal(isExemptContractSession(true, undefined), true)
  assert.equal(isExemptContractSession(true, 'team'), true)
  assert.equal(isExemptContractSession(false, 'exempt'), false)
  assert.equal(isExemptContractSession(null, 'exempt'), true)
  assert.equal(isExemptContractSession(false, 'team'), false)
  assert.equal(isExemptContractSession(false, 'master'), false)
  assert.equal(isExemptContractSession(null, undefined), false)

  const note = contractTeamSwitchNote('exempt', true)
  assert.match(note, /either team/)
  assert.doesNotMatch(note, /asks for/)
  assert.equal(contractTeamSwitchNote('team', true), note)
})

test('a contract session from another account is not reused', () => {
  const becky = fakeJwt({ userId: 3, scope: 'contract', team: 'WRC', via: 'exempt' })
  const beckyAuth = fakeJwt({ userId: 3 })
  const otherAuth = fakeJwt({ userId: 8 })
  assert.equal(contractSessionBelongsTo(becky, beckyAuth), true)
  assert.equal(contractSessionBelongsTo(becky, otherAuth), false)
  assert.equal(contractSessionBelongsTo(becky, null), false)
  assert.equal(contractSessionBelongsTo('not-a-token', beckyAuth), false)
  const strip = (token) => token.split('.').map((part, i) => (i === 1 ? part.replace(/=+$/, '') : part)).join('.')
  assert.equal(contractSessionBelongsTo(strip(fakeJwt({ userId: 15 })), strip(fakeJwt({ userId: 15 }))), true)
})

test('everyone else is still asked, and a master PIN still switches silently', () => {
  assert.match(contractTeamSwitchNote('exempt', false), /asks for that team’s PIN/)
  assert.match(contractTeamSwitchNote('team', false), /asks for that team’s PIN/)
  assert.match(contractTeamSwitchNote(undefined, false), /asks for that team’s PIN/)
  assert.match(contractTeamSwitchNote(undefined, null), /asks for that team’s PIN/)
  assert.equal(
    contractTeamSwitchNote('master', false),
    'Master PIN — switching teams needs no retyping',
  )
})
