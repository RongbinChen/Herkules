// Mail for project follow-up milestones.
//
// Same shape as hotProjectMail.js: no database access, the caller passes the
// record and the responsible person. One mail per milestone per day — the
// sweep in followUps.js decides when; this file decides who is addressed and
// what the mail says.
//
// The addressee is that person only. These notices used to CC Stefan Elze and
// blind-copy Rongbin Chen on every record. Neither standing copy is sent.
// Either of them still receives the mail when he owns the record, as To.
// A passed-in cc or bcc is ignored, so an older caller cannot put a standing
// copy back.
import { sendMail } from './mailer.js';
import { renderEmail } from './emailTemplate.js';

const NOTE = {
  en: 'Sent to the person responsible for this milestone, as its date comes due.',
  zh: '节点到期提醒，发给这条节点的负责人。',
};

function cleanEmail(addr) {
  const s = String(addr || '').trim();
  return s || null;
}

/**
 * Envelope for a project follow-up progress / due / reminder notice.
 *
 * To is the person responsible for this record: the milestone owner when
 * that row has one, otherwise the follow-up owner. A milestone owner with
 * no address does not fall through to the follow-up owner — the notice
 * stays with the assigned person and is simply not mailed.
 *
 * CC and BCC are empty. The notice goes to that one address.
 */
export function followUpReminderEnvelope({
  milestoneOwner = null,
  followUpOwner = null,
  to = null,
} = {}) {
  const person = milestoneOwner || followUpOwner || null;
  // A chosen person with a blank address stays the addressee. Falling through
  // to `to` or to the other owner would mail somebody the record did not name.
  const toAddr = person ? cleanEmail(person.email) : cleanEmail(to);
  return {
    person,
    to: toAddr,
    cc: null,
    bcc: null,
  };
}

const fmt = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—');

// The subject carries the urgency, because that is the part read on a phone
// lock screen — and for an overdue letter of credit that is the whole message.
function subjectLine({ followUp, name, due }) {
  const tag = due.urgency === 'overdue'
    ? `逾期 ${-due.delta} 天 / ${-due.delta}d overdue`
    : due.urgency === 'today'
      ? '今天到期 / due today'
      : `还有 ${due.delta} 天 / in ${due.delta}d`;
  return `[Herkules 项目跟进] ${followUp.title} — ${name}（${tag}）`;
}

export function milestoneReminderPayload({ to, milestone, followUp, meta, due }) {
  const delivery = followUpReminderEnvelope({ to });
  if (!delivery.to) return null;
  const nameZh = milestone.label || meta?.zh || milestone.kind;
  const nameEn = milestone.label || meta?.en || milestone.kind;

  const facts = [
    { k: { en: 'Project', zh: '项目' }, v: followUp.title },
    { k: { en: 'Milestone', zh: '节点' }, v: nameEn === nameZh ? nameEn : `${nameEn} / ${nameZh}` },
    { k: { en: 'Due', zh: '到期' }, v: fmt(milestone.dueDate) },
  ];
  if (followUp.orderNo) facts.push({ k: { en: 'Order no.', zh: '合同号' }, v: followUp.orderNo });
  if (followUp.customer?.name) facts.push({ k: { en: 'Customer', zh: '客户' }, v: followUp.customer.name });
  if (milestone.notes) facts.push({ k: { en: 'Note', zh: '备注' }, v: milestone.notes });

  const intro = due.urgency === 'overdue'
    ? {
      en: `This milestone was due on ${fmt(milestone.dueDate)} and is now ${-due.delta} day(s) overdue.`,
      zh: `该节点原定 ${fmt(milestone.dueDate)}，已逾期 ${-due.delta} 天。`,
    }
    : due.urgency === 'today'
      ? { en: `This milestone is due today.`, zh: '该节点今天到期。' }
      : {
        en: `This milestone is due in ${due.delta} day(s), on ${fmt(milestone.dueDate)}.`,
        zh: `该节点还有 ${due.delta} 天到期（${fmt(milestone.dueDate)}）。`,
      };

  const mail = renderEmail({
    // An overdue date is the one case where the mail should look different
    // from every other notification in the inbox.
    tone: due.urgency === 'overdue' ? 'alert' : 'info',
    title: {
      en: `${nameEn} — ${followUp.title}`,
      zh: `${nameZh} — ${followUp.title}`,
    },
    intro,
    facts,
    action: {
      label: { en: 'Open in Herkules CRM', zh: '在系统中查看' },
      url: `https://www.herkulesgroup-china.com/followups/${followUp.id}`,
    },
    note: NOTE,
  });
  return {
    to: delivery.to,
    cc: delivery.cc,
    bcc: delivery.bcc,
    subject: subjectLine({ followUp, name: nameZh, due }),
    text: mail.text,
    html: mail.html,
  };
}

export async function milestoneReminderMail(args) {
  const payload = milestoneReminderPayload(args);
  if (!payload) return false;
  try {
    return await sendMail(payload);
  } catch (err) {
    console.error(`[followups] mail failed: ${err.message}`);
    return false;
  }
}
