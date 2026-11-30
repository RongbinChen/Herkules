import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  followUpReminderEnvelope,
  milestoneReminderPayload,
} from '../src/services/followUpMail.js';

const BECKY = { id: 4, name: 'Becky Chen', email: 'becky.chen@waldrich-siegen.com' };
const STEFAN = { id: 7, name: 'Stefan Elze', email: 'stefan.elze@waldrich-siegen.com' };
const RONGBIN = 'rongbin.chen@waldrich-siegen.com';
const STEFAN_EMAIL = STEFAN.email;

const followUp = {
  id: 18,
  title: 'Qingdao Haixi — rotor slot',
  orderNo: 'WS-441',
  customer: { name: 'Qingdao Haixi' },
};
const milestone = {
  kind: 'SHIPMENT',
  label: null,
  dueDate: new Date('2026-12-15T00:00:00.000Z'),
  notes: 'Booking with the forwarder',
};
const meta = { en: 'Shipment / customs', zh: '装运 / 到港清关' };

function payloadFor(to, extra = {}) {
  return milestoneReminderPayload({
    to,
    cc: STEFAN_EMAIL,
    bcc: RONGBIN,
    milestone,
    followUp,
    meta,
    due: { urgency: 'upcoming', delta: 7 },
    ...extra,
  });
}

function headerBlob(mail) {
  return [mail?.to, mail?.cc, mail?.bcc].filter(Boolean).join('\n');
}

function mentionsStefan(payload) {
  return `${payload.subject}\n${payload.text}\n${payload.html}`.toLowerCase().includes(STEFAN_EMAIL);
}

test('a follow-up owned by Becky is addressed only to Becky', () => {
  const mail = followUpReminderEnvelope({ followUpOwner: BECKY });
  assert.equal(mail.person, BECKY);
  assert.equal(mail.to, BECKY.email);
  assert.equal(mail.cc, null);
  assert.equal(mail.bcc, null);
  assert.equal(headerBlob(mail).toLowerCase().includes(STEFAN_EMAIL), false);
  assert.equal(headerBlob(mail).includes(RONGBIN), false);

  const payload = payloadFor(mail.to);
  assert.equal(payload.to, BECKY.email);
  assert.equal(payload.cc, null);
  assert.equal(payload.bcc, null);
  assert.equal(payload.subject.includes('[Herkules 项目跟进]'), true);
  assert.equal(mentionsStefan(payload), false);
});

test('Stefan is To when he owns the follow-up, and he is not also copied', () => {
  const mail = followUpReminderEnvelope({
    followUpOwner: { ...STEFAN, email: '  Stefan.Elze@waldrich-siegen.com ' },
  });
  assert.equal(mail.to, 'Stefan.Elze@waldrich-siegen.com');
  assert.equal(mail.cc, null);
  assert.equal(mail.bcc, null);

  const payload = payloadFor(mail.to, { due: { urgency: 'today', delta: 0 } });
  assert.equal(payload.to, 'Stefan.Elze@waldrich-siegen.com');
  assert.equal(payload.cc, null);
  assert.equal(payload.bcc, null);
  assert.equal(payload.subject.includes('今天到期'), true);
});

test('the milestone owner is the addressee when the follow-up owner is someone else', () => {
  const beckyMilestone = followUpReminderEnvelope({
    milestoneOwner: BECKY,
    followUpOwner: STEFAN,
  });
  assert.equal(beckyMilestone.to, BECKY.email);
  assert.equal(beckyMilestone.cc, null);
  assert.equal(beckyMilestone.bcc, null);
  assert.equal(headerBlob(beckyMilestone).toLowerCase().includes(STEFAN_EMAIL), false);

  const stefanMilestone = followUpReminderEnvelope({
    milestoneOwner: STEFAN,
    followUpOwner: BECKY,
  });
  assert.equal(stefanMilestone.to, STEFAN.email);
  assert.equal(stefanMilestone.cc, null);
  assert.equal(stefanMilestone.bcc, null);

  const payload = payloadFor(stefanMilestone.to, { due: { urgency: 'overdue', delta: -4 } });
  assert.equal(payload.to, STEFAN.email);
  assert.equal(payload.cc, null);
  assert.equal(payload.bcc, null);
  assert.equal(payload.subject.includes('逾期 4 天'), true);
});

test('a milestone owner without an email is not replaced by the follow-up owner', () => {
  const mail = followUpReminderEnvelope({
    milestoneOwner: { id: 4, name: 'Becky Chen', email: '  ' },
    followUpOwner: STEFAN,
    to: STEFAN.email,
  });
  assert.equal(mail.person.name, 'Becky Chen');
  assert.equal(mail.to, null);
  assert.equal(mail.cc, null);
  assert.equal(mail.bcc, null);
  assert.equal(payloadFor(null, { to: null }), null);
});

test('old CC and BCC env overrides cannot put a standing copy back on the notice', () => {
  const previous = {
    cc: process.env.FOLLOWUP_CC_EMAIL,
    bcc: process.env.FOLLOWUP_BCC_EMAIL,
  };
  process.env.FOLLOWUP_CC_EMAIL = STEFAN_EMAIL;
  process.env.FOLLOWUP_BCC_EMAIL = RONGBIN;
  try {
    const payload = payloadFor(BECKY.email);
    assert.equal(payload.to, BECKY.email);
    assert.equal(payload.cc, null);
    assert.equal(payload.bcc, null);
    assert.equal(headerBlob(payload).toLowerCase().includes(STEFAN_EMAIL), false);
    assert.equal(headerBlob(payload).includes(RONGBIN), false);
  } finally {
    for (const [key, value] of Object.entries({ FOLLOWUP_CC_EMAIL: previous.cc, FOLLOWUP_BCC_EMAIL: previous.bcc })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('follow-up mail sources no longer name a standing copy', () => {
  const files = [
    '../src/services/followUps.js',
    '../src/services/followUpMail.js',
    '../src/routes/followUps.js',
    '../../frontend/src/components/ProjectFollowUps.jsx',
  ];
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.equal(/FOLLOWUP_CC/.test(src), false, rel);
    assert.equal(/FOLLOWUP_BCC/.test(src), false, rel);
    assert.equal(/stefan\.elze/i.test(src), false, rel);
    assert.equal(/copied to Stefan/i.test(src), false, rel);
    assert.equal(/blind copied to Rongbin/i.test(src), false, rel);
  }
  const ui = readFileSync(new URL('../../frontend/src/components/ProjectFollowUps.jsx', import.meta.url), 'utf8');
  assert.match(ui, /milestone’s owner/);
  const sweep = readFileSync(new URL('../src/services/followUps.js', import.meta.url), 'utf8');
  assert.match(sweep, /followUpReminderEnvelope/);
  const mailer = readFileSync(new URL('../src/services/followUpMail.js', import.meta.url), 'utf8');
  assert.match(mailer, /cc: delivery\.cc/);
  assert.match(mailer, /bcc: null/);
});
