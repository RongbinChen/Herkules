import { signContractUnlock } from './contractUnlock.js';

// Accounts that may open Contracts without a team PIN or a master PIN.
//
// Matched on the User row's email, case-insensitively, never on the numeric id.
// Stefan's team is OTHER. A master PIN already opens either contract team, and
// these three are treated the same way: the token still covers one team, and
// either WRC or HRC can be asked for without a PIN.
//
// Stefan Elze, Rongbin Chen, Becky Chen. There is one Becky on the account list.
export const CONTRACT_PIN_EXEMPT_EMAILS = Object.freeze([
  'stefan.elze@waldrich-siegen.com',
  'rongbin.chen@waldrich-siegen.com',
  'becky.chen@waldrich-siegen.com',
]);

const EXEMPT = new Set(CONTRACT_PIN_EXEMPT_EMAILS);

export function normalizeAccountEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

export function isContractPinExempt(email) {
  return EXEMPT.has(normalizeAccountEmail(email));
}

// id is only how the signed-in session is loaded. The allowlist decision is
// the email on that row. A missing row is not exempt.
export async function contractPinExemptionForUser(db, userId) {
  if (userId == null || !db?.user?.findUnique) {
    return { exempt: false, email: null, team: null };
  }
  const account = await db.user.findUnique({
    where: { id: userId },
    select: { email: true, team: true },
  });
  const email = account?.email ?? null;
  return {
    exempt: isContractPinExempt(email),
    email,
    team: account?.team ?? null,
  };
}

// Shared by the exempt path and the ordinary PIN path so the two cannot
// drift into different status codes. `exempt` short-circuits before any PIN
// flag is consulted: a wrong or empty PIN must not matter, and a team with
// no PIN configured is still open.
export function decideContractUnlock({
  exempt,
  team,
  pin,
  teamConfigured,
  masterAvailable,
  teamPinOk,
  masterPinOk,
}) {
  const t = String(team || '').toUpperCase();
  if (t !== 'WRC' && t !== 'HRC') {
    return { ok: false, status: 400, error: 'team must be WRC or HRC' };
  }
  if (exempt === true) return { ok: true, team: t, via: 'exempt' };
  if (!pin) return { ok: false, status: 400, error: 'PIN is required' };
  if (!teamConfigured && !masterAvailable) {
    return { ok: false, status: 409, error: `No PIN has been set for ${t} yet. Ask an admin to set one.` };
  }
  if (teamPinOk) return { ok: true, team: t, via: 'team' };
  if (masterPinOk) return { ok: true, team: t, via: 'master' };
  return { ok: false, status: 401, error: 'Incorrect PIN' };
}

// Null when this email is not exempt — the caller must run the PIN check.
// Otherwise the same short-lived, one-team token a master PIN would mint,
// with via 'exempt' so the client can switch teams without asking again.
// The PIN argument is intentionally absent: nothing here reads a PIN.
export function issueExemptContractUnlock({ email, userId, team }) {
  if (!isContractPinExempt(email)) return null;
  const decision = decideContractUnlock({
    exempt: true,
    team,
    pin: '',
    teamConfigured: false,
    masterAvailable: false,
    teamPinOk: false,
    masterPinOk: false,
  });
  if (!decision.ok) return decision;
  return {
    ...decision,
    token: signContractUnlock({ userId, team: decision.team, via: 'exempt' }),
  };
}
