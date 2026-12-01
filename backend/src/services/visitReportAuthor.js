import { letterheadAuthorName, letterheadMetaFields, parseOriginalBody } from '../../../shared/originalBodyBlocks.js';

// Prefer a name already stored in content.meta.author (AI drafts, or a
// letterhead copy from import). If that is empty, read From (or a name-like
// Fax slot) from the preserved letterhead. This does not rewrite originalBody.
export function authorNameFromContent(content) {
  const fromMeta = String(content?.meta?.author || '').trim();
  if (fromMeta) return fromMeta;
  const body = typeof content?.originalBody === 'string' ? content.originalBody : '';
  return letterheadAuthorName(body) || '';
}

// Unique case-insensitive contains-match. No match, a short name, or more
// than one hit returns null. Nothing is guessed among several users.
export function matchUserByName(name, users) {
  const target = String(name || '').trim().toLowerCase();
  if (target.length < 3) return null;
  const hits = (users || []).filter((user) => {
    const un = String(user?.name || '').trim().toLowerCase();
    return un && (un.includes(target) || target.includes(un));
  });
  return hits.length === 1 ? hits[0] : null;
}

export function resolveAuthorIdFromUsers(content, users, fallbackId) {
  const matched = matchUserByName(authorNameFromContent(content), users);
  return matched ? matched.id : fallbackId;
}

// Visit-report tabs: HRC is the Herkules team, WRC the other company.
const HERKULES_TEAM = 'HRC';
const HERKULES_LABEL = /herkules|赫克力斯/i;

function personName(entry) {
  return String(entry || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function splitNameList(value) {
  return String(value || '')
    .split(/[,;、]|\band\b/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

// "G. Lewis" → a unique user whose first name starts with G and whose last
// name is Lewis. Used only for co-travelers written as an initial. From
// still uses the contains-match above, so a later full-name account for the
// author matches the way it does today.
function matchInitialName(name, users) {
  const match = String(name || '').trim().match(/^([A-Za-z])\.\s*(\p{L}[\p{L}'.-]*)$/u);
  if (!match) return null;
  const initial = match[1].toLowerCase();
  const last = match[2].toLowerCase();
  const hits = (users || []).filter((user) => {
    const parts = String(user?.name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) return false;
    const first = parts[0].replace(/\./g, '');
    const surname = parts[parts.length - 1].toLowerCase();
    return surname === last && first[0] && first[0].toLowerCase() === initial;
  });
  return hits.length === 1 ? hits[0] : null;
}

function matchCoTraveler(name, users) {
  return matchUserByName(name, users) || matchInitialName(name, users);
}

function isHerkulesGroup(user) {
  return user?.team === HERKULES_TEAM;
}

function uniqueUsers(users) {
  const seen = new Set();
  const out = [];
  for (const user of users) {
    if (!user || seen.has(user.id)) continue;
    seen.add(user.id);
    out.push(user);
  }
  return out;
}

export function herkulesParticipantNames(content) {
  const body = typeof content?.originalBody === 'string' ? content.originalBody : '';
  const names = [];
  for (const block of parseOriginalBody(body)) {
    if (block?.type !== 'attendees') continue;
    for (const group of block.groups || []) {
      if (!HERKULES_LABEL.test(String(group?.label || ''))) continue;
      for (const person of group.people || []) {
        const name = personName(person);
        if (name) names.push(name);
      }
    }
  }
  return names;
}

function ccNames(content) {
  const fromMeta = content?.meta?.cc;
  if (String(fromMeta || '').trim()) return splitNameList(fromMeta);
  const body = typeof content?.originalBody === 'string' ? content.originalBody : '';
  const field = letterheadMetaFields(body).find((item) => item.key === 'cc');
  return splitNameList(field?.value);
}

// Who should receive reminder events.
// - From matches one system user → that user (any team), same as today.
// - From is a name but not a user → Herkules-team (HRC) users listed under
//   Participants Herkules, in that order. Every match gets a reminder.
// - CC is used only when nobody on that participants list is a system user
//   at all. CC still has to be an HRC user. A WRC name on the participants
//   list blocks CC and does not itself get the reminder.
// - No written From → null, and the caller keeps the account that saved the
//   report (a manual report has no letterhead author).
// - Written From, no eligible co-traveler → [] . The uploader is not added.
export function planReportCredit(content, users) {
  const authorName = String(authorNameFromContent(content) || '').trim();
  const matchedFrom = authorName ? matchUserByName(authorName, users) : null;
  if (!authorName) {
    return { authorName: '', matchedUserId: null, reminderUserIds: null, reminderSource: 'owner' };
  }
  if (matchedFrom) {
    return {
      authorName,
      matchedUserId: matchedFrom.id,
      reminderUserIds: [matchedFrom.id],
      reminderSource: 'from',
    };
  }
  const listed = herkulesParticipantNames(content)
    .map((name) => matchCoTraveler(name, users))
    .filter(Boolean);
  const travelers = uniqueUsers(listed.filter(isHerkulesGroup));
  if (travelers.length) {
    return {
      authorName,
      matchedUserId: null,
      reminderUserIds: travelers.map((user) => user.id),
      reminderSource: 'participants',
    };
  }
  if (listed.length) {
    return { authorName, matchedUserId: null, reminderUserIds: [], reminderSource: 'none' };
  }
  const copied = uniqueUsers(
    ccNames(content)
      .map((name) => matchCoTraveler(name, users))
      .filter((user) => user && isHerkulesGroup(user)),
  );
  return {
    authorName,
    matchedUserId: null,
    reminderUserIds: copied.map((user) => user.id),
    reminderSource: copied.length ? 'cc' : 'none',
  };
}

// Show the written From name. The account on authorId stays the matched user,
// or the person who saved the report when From is not a user (the row has to
// point at an account). The byline is the letterhead name, not that account.
export function withWrittenAuthor(report) {
  if (!report || typeof report !== 'object') return report;
  const authorName = String(authorNameFromContent(report.content) || '').trim();
  if (!authorName) return report;
  const author = report.author && typeof report.author === 'object'
    ? { ...report.author, name: authorName }
    : { name: authorName };
  return { ...report, author };
}
