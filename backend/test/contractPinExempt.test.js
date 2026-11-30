import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import jwt from 'jsonwebtoken';
import {
  CONTRACT_PIN_EXEMPT_EMAILS,
  contractPinExemptionForUser,
  decideContractUnlock,
  isContractPinExempt,
  issueExemptContractUnlock,
} from '../src/services/contractPinExempt.js';
import { readContractUnlock } from '../src/services/contractUnlock.js';

const SECRET = 'contract-pin-exempt-test-secret';

const EXEMPT = [
  ['Stefan Elze', 'stefan.elze@waldrich-siegen.com'],
  ['Rongbin Chen', 'rongbin.chen@waldrich-siegen.com'],
  ['Becky Chen', 'becky.chen@waldrich-siegen.com'],
];

// Anyone not on the allowlist. These addresses are not looked up from production;
// the rule under test is "only the three emails", so a different address must fail.
const NOT_EXEMPT = [
  'jerry.wang@waldrich-siegen.com',
  'winnie.wang@waldrich-siegen.com',
  'greg.lewis@waldrich-siegen.com',
  'boldoo.bao@waldrich-siegen.com',
  'becky.chen@waldrich-siegen.com.extra',
  'not-becky.chen@waldrich-siegen.com',
  'rongbin.chen@example.com',
  '',
];

function fakeDb(rows) {
  return {
    user: {
      findUnique: async ({ where }) => rows[where.id] ?? null,
    },
  };
}

function req(userId, raw) {
  return {
    user: { userId },
    headers: raw ? { 'x-contract-token': raw } : {},
  };
}

test('the allowlist is exactly Stefan, Rongbin, and Becky, by email', () => {
  assert.deepEqual([...CONTRACT_PIN_EXEMPT_EMAILS].sort(), EXEMPT.map(([, email]) => email).sort());
  for (const [, email] of EXEMPT) {
    assert.equal(isContractPinExempt(email), true, email);
    assert.equal(isContractPinExempt(`  ${email.toUpperCase()}  `), true, email);
  }
  for (const email of NOT_EXEMPT) {
    assert.equal(isContractPinExempt(email), false, email || '(empty)');
  }
  assert.equal(isContractPinExempt(null), false);
  assert.equal(isContractPinExempt(undefined), false);
});

test('exemption follows the account email, not the numeric id', async () => {
  const db = fakeDb({
    4: { email: 'becky.chen@waldrich-siegen.com', team: 'WRC' },
    5: { email: 'boldoo.bao@waldrich-siegen.com', team: 'WRC' },
    9: { email: '  Stefan.Elze@waldrich-siegen.com ', team: 'OTHER' },
  });

  const becky = await contractPinExemptionForUser(db, 4);
  assert.equal(becky.exempt, true);
  assert.equal(becky.team, 'WRC');

  const other = await contractPinExemptionForUser(db, 5);
  assert.equal(other.exempt, false);
  assert.equal(other.team, 'WRC');

  // Same shape of id, email is what grants it. Stefan's team is OTHER and he
  // is still exempt — the contract teams are chosen per token, not by User.team.
  const stefan = await contractPinExemptionForUser(db, 9);
  assert.equal(stefan.exempt, true);
  assert.equal(stefan.team, 'OTHER');

  assert.deepEqual(await contractPinExemptionForUser(db, 404), {
    exempt: false, email: null, team: null,
  });
  assert.equal((await contractPinExemptionForUser(db, null)).exempt, false);
});

test('an exempt account is issued a one-team token for WRC or HRC with no PIN', () => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  try {
    for (const [, email] of EXEMPT) {
      for (const team of ['WRC', 'HRC']) {
        const issued = issueExemptContractUnlock({ email, userId: 42, team });
        assert.equal(issued.ok, true);
        assert.equal(issued.via, 'exempt');
        assert.equal(issued.team, team);
        assert.equal(readContractUnlock(req(42, issued.token)), team);
        const payload = jwt.verify(issued.token, SECRET);
        assert.equal(payload.scope, 'contract');
        assert.equal(payload.via, 'exempt');
        assert.equal(payload.userId, 42);
        // A colleague cannot replay the token. The file routes use this check.
        assert.equal(readContractUnlock(req(43, issued.token)), null);
      }
    }

    const missing = issueExemptContractUnlock({ email: NOT_EXEMPT[0], userId: 7, team: 'WRC' });
    assert.equal(missing, null);
    assert.equal(readContractUnlock(req(7, null)), null);

    const badTeam = issueExemptContractUnlock({
      email: 'rongbin.chen@waldrich-siegen.com',
      userId: 1,
      team: 'OTHER',
    });
    assert.equal(badTeam.ok, false);
    assert.equal(badTeam.status, 400);
    assert.equal(badTeam.token, undefined);
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
});

test('a non-exempt account still has to unlock, and a matching PIN still works', () => {
  const noPin = decideContractUnlock({
    exempt: false,
    team: 'WRC',
    pin: '',
    teamConfigured: true,
    masterAvailable: true,
    teamPinOk: false,
    masterPinOk: false,
  });
  assert.equal(noPin.ok, false);
  assert.equal(noPin.status, 400);
  assert.equal(noPin.error, 'PIN is required');

  const wrong = decideContractUnlock({
    exempt: false,
    team: 'HRC',
    pin: 'not-the-pin',
    teamConfigured: true,
    masterAvailable: false,
    teamPinOk: false,
    masterPinOk: false,
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.error, 'Incorrect PIN');

  const unset = decideContractUnlock({
    exempt: false,
    team: 'WRC',
    pin: 'anything',
    teamConfigured: false,
    masterAvailable: false,
    teamPinOk: false,
    masterPinOk: false,
  });
  assert.equal(unset.status, 409);

  const team = decideContractUnlock({
    exempt: false,
    team: 'WRC',
    pin: 'matched',
    teamConfigured: true,
    masterAvailable: true,
    teamPinOk: true,
    masterPinOk: true,
  });
  assert.deepEqual(team, { ok: true, team: 'WRC', via: 'team' });

  const master = decideContractUnlock({
    exempt: false,
    team: 'HRC',
    pin: 'matched',
    teamConfigured: true,
    masterAvailable: true,
    teamPinOk: false,
    masterPinOk: true,
  });
  assert.equal(master.via, 'master');

  // Exempt does not consult the PIN flags. Empty or wrong, either team opens.
  const skipped = decideContractUnlock({
    exempt: true,
    team: 'hRC',
    pin: '',
    teamConfigured: false,
    masterAvailable: false,
    teamPinOk: false,
    masterPinOk: false,
  });
  assert.deepEqual(skipped, { ok: true, team: 'HRC', via: 'exempt' });
});

test('the unlock route exempts before any PIN comparison, and file routes still require the token', () => {
  const src = fs.readFileSync(new URL('../src/routes/contracts.js', import.meta.url), 'utf8');
  const unlock = src.slice(src.indexOf("router.post('/unlock'"), src.indexOf("router.put('/pin'"));
  const exemptAt = unlock.indexOf('if (exemption.exempt)');
  const bcryptAt = unlock.indexOf('bcrypt.compare');
  const issueAt = unlock.indexOf('issueExemptContractUnlock');
  assert.ok(exemptAt > 0 && issueAt > exemptAt, 'exempt accounts are issued a token inside the exempt branch');
  assert.ok(bcryptAt > exemptAt, 'PIN comparison stays after the exempt return');
  assert.match(unlock, /return res\.json\(\{[\s\S]*via: issued\.via/);
  assert.match(src, /exempt: exemption\.exempt/);
  assert.doesNotMatch(src, /CONTRACT_PIN_EXEMPT_EMAILS/);

  const gate = src.slice(src.indexOf('export function requireUnlock'), src.indexOf('router.put(\'/pin\''));
  assert.match(gate, /readContractUnlock\(req\)/);
  assert.match(gate, /status\(401\)/);
});
