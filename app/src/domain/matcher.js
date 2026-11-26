// Deterministic guardrail check: code decides the verdict, a model may only explain it.
import { tokenize, contentTokens, findPhrase, isNegated, isNegator, consume, excerpt, phraseTokens, MAX_TEXT } from './text.js';

const RELATED_THRESHOLD = 0.18;

function decisionText(d) {
  return [d.title, d.statement, d.subject, (d.triggers || []).join(' ').replace(/[|+]/g, ' ')].filter(Boolean).join(' ');
}

function termVector(tokens) {
  const v = new Map();
  for (const t of tokens) v.set(t.norm, (v.get(t.norm) || 0) + 1);
  return v;
}

function idfFor(decisions) {
  const df = new Map();
  for (const d of decisions) {
    for (const term of new Set(contentTokens(tokenize(decisionText(d))).map((t) => t.norm))) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }
  const n = decisions.length || 1;
  return (term) => Math.log(1 + n / (1 + (df.get(term) || 0)));
}

function cosine(a, b, idf) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [t, w] of a) {
    const x = w * idf(t);
    na += x * x;
    if (b.has(t)) dot += x * b.get(t) * idf(t);
  }
  for (const [t, w] of b) {
    const y = w * idf(t);
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function globToRegex(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp('^' + esc + '$');
}

// Trigger syntax: "a|b" = any alternative; "a|b + c|d" = one term from each group within PAIR_WINDOW content tokens
// (e.g. "localStorage|IndexedDB + token|cart|address"). Plain phrases still work.
const PAIR_WINDOW = 10;

export function parseTrigger(trigger) {
  return String(trigger)
    .split(/\s\+\s/)
    .map((g) => g.split('|').map((t) => t.trim()).filter(Boolean))
    .filter((g) => g.length);
}

function groupHits(content, group) {
  const hits = [];
  for (const phrase of group) hits.push(...findPhrase(content, phrase));
  return hits;
}

export function findTrigger(content, trigger) {
  const groups = parseTrigger(trigger);
  if (groups.length === 0) return [];
  const first = groupHits(content, groups[0]).map((h) => ({ ...h, parts: [[h.from, h.to]] }));
  if (groups.length === 1) return first;
  const rest = groups.slice(1).map((g) => groupHits(content, g));
  const out = [];
  for (const h of first) {
    let from = h.from;
    let to = h.to;
    let ok = true;
    const parts = [[h.from, h.to]];
    for (const hits of rest) {
      const near = hits
        // one term from each group, close together and in the same sentence ("...localStorage. Email QA" is no pair)
        .filter((x) => Math.abs(x.from - h.from) <= PAIR_WINDOW && (x.from > h.to || x.to < h.from) && content[x.from].sent === content[h.from].sent && content[x.from].clause === content[h.from].clause)
        .sort((a, b) => Math.abs(a.from - h.from) - Math.abs(b.from - h.from))[0];
      if (!near) {
        ok = false;
        break;
      }
      from = Math.min(from, near.from);
      to = Math.max(to, near.to);
      parts.push([near.from, near.to]);
    }
    if (ok) out.push({ from, to, parts });
  }
  return out;
}

export function inScope(decision, ctx = {}) {
  const s = decision.scope || {};
  if (s.projects?.length && ctx.project && !s.projects.map((p) => p.toUpperCase()).includes(String(ctx.project).toUpperCase())) return false;
  if (s.paths?.length && ctx.paths?.length) {
    const res = s.paths.map(globToRegex);
    const norm = ctx.paths.map((p) => String(p).replace(/\\/g, '/').replace(/^\.?\//, ''));
    if (!norm.some((p) => res.some((r) => r.test(p)))) return false;
  }
  return true;
}

// Compliance cues match on all tokens, stopwords included ("log in" must not shrink to "log"), with the same
// camelCase joining as triggers ("httponly cookie" matches "httpOnly cookie"). Computed once per decision.
function exceptionHits(all, exceptions) {
  const out = [];
  for (const ex of exceptions || []) {
    const toks = tokenize(ex);
    if (!toks.length || toks.every((t) => t.stop)) continue; // a cue of only stopwords ("the") would switch the rule off
    const p = toks.map((t) => t.norm);
    for (let i = 0; i < all.length; i++) {
      let j = i;
      let k = 0;
      while (k < p.length && j < all.length) {
        const n = consume(all, j, p[k]);
        if (!n) break;
        j += n;
        k++;
      }
      if (k === p.length) out.push({ ex, from: i, to: j - 1 });
    }
  }
  return out;
}

// A cue counts only in the same sentence as the match, close to it, and when it is not itself negated
// ("retry the charge without an idempotency key" does not comply).
function nearException(all, content, hit, exHits, window = 8, sameLine = false) {
  const from = content[hit.from].i;
  const to = content[hit.to].i;
  // "...as a fallback", "also cache it in localStorage", "a backup copy": the violation happens in addition to the
  // compliant way, so no cue can excuse it.
  const parts = (hit.parts || [[hit.from, hit.to]]).map(([a, b]) => [content[a].i, content[b].i]);
  for (const [a, b] of parts) {
    for (let k = Math.max(0, a - 4); k <= Math.min(all.length - 1, b + 4); k++) {
      if (all[k].sent === all[a].sent && IN_ADDITION.has(all[k].lower)) return null;
    }
  }
  const matched = { words: new Set(), positions: new Set() };
  for (const [a, b] of hit.parts || [[hit.from, hit.to]]) {
    for (let k = a; k <= b; k++) {
      matched.words.add(content[k].lower);
      matched.positions.add(content[k].i);
    }
  }
  const sents = new Set([content[hit.from].sent, content[hit.to].sent]);
  const clauses = new Set([content[hit.from].scope, content[hit.to].scope]);
  for (const e of exHits) {
    // Same sentence, or a ticket's summary line explained by the first line of its description.
    const titleExplained = !sameLine && content[hit.from].line === 0 && all[e.from].line === 1 && all[e.from].sent === content[hit.to].sent + 1;
    // In code, a cue must be on a line the match touches: "backend.sendMetrics()" below does not excuse the line above.
    if (sameLine && all[e.from].line !== content[hit.from].line && all[e.from].line !== content[hit.to].line) continue;
    if (!sents.has(all[e.from].sent) && !titleExplained) continue;
    // ...and in the same clause: in "log the raw email, then redact the password" the cue qualifies another action.
    if (!titleExplained && !clauses.has(all[e.from].scope)) continue;
    if (!((e.from >= from - window && e.from <= to + window) || (e.to >= from - window && e.to <= to + window))) continue;
    let negated = false;
    for (let k = Math.max(0, e.from - 3); k < e.from; k++) if (all[k].sent === all[e.from].sent && isNegator(all[k].lower)) negated = true;
    if (negated) continue;
    // A cue that is a variant of the matched word ("log in" / "login" for a match on "log") disambiguates that word
    // only where it overlaps it: "log in with email" complies, "log the email when login fails" does not.
    const cueWords = [];
    for (let k = e.from; k <= e.to; k++) cueWords.push(all[k].lower);
    const variant = [...matched.words].some((w) => cueWords.includes(w) || (cueWords[0] !== w && cueWords[0].startsWith(w)));
    if (variant) {
      let overlaps = false;
      for (let k = e.from; k <= e.to; k++) if (matched.positions.has(k)) overlaps = true;
      if (!overlaps) continue;
    }
    return e.ex;
  }
  return null;
}

const MAX_EVIDENCE = 5;
const IN_ADDITION = new Set(['fallback', 'fallbacks', 'backup', 'backups', 'also', 'additionally', 'mirror', 'mirrored', 'duplicate', 'copy', 'copies']);

export function summarize(d) {
  return {
    id: d.id,
    title: d.title,
    statement: d.statement,
    ruleKind: d.ruleKind,
    owner: d.owner?.displayName || null,
    ownerAccountId: d.owner?.accountId || null,
    decidedAt: d.decidedAt || null,
    source: d.source || null,
    status: d.status,
    supersededBy: d.supersededBy || null,
  };
}

/**
 * @param {string} text  ticket summary + description, a page, or a coding agent's plan
 * @param {object[]} decisions  stored decisions (any status)
 * @param {{project?: string, paths?: string[]}} ctx
 */
export function checkText(rawText, decisions, ctx = {}) {
  const truncated = String(rawText || '').length > MAX_TEXT;
  const text = String(rawText || '').slice(0, MAX_TEXT);
  const all = tokenize(text);
  const content = contentTokens(all);
  const textVec = termVector(content);
  const idf = idfFor(decisions);

  const conflicts = [];
  const related = [];
  const compliant = [];

  for (const d of decisions) {
    if (!inScope(d, ctx)) continue;
    const evidence = [];
    const softEvidence = [];
    const exHits = exceptionHits(all, d.exceptions);
    for (const trig of d.triggers || []) {
      if (evidence.length >= (ctx.maxEvidence || MAX_EVIDENCE)) break;
      for (const hit of findTrigger(content, trig)) {
        if (evidence.length >= (ctx.maxEvidence || MAX_EVIDENCE)) break;
        const start = content[hit.from].start;
        const end = content[hit.to].end;
        const quote = excerpt(text, start, end);
        const negator = isNegated(all, content, hit);
        const exception = negator ? null : nearException(all, content, hit, exHits, 8, ctx.cueSameLine === true);
        if (negator || exception) softEvidence.push({ trigger: trig, quote, reason: negator ? `preceded by "${negator}"` : `near "${exception}"` });
        else evidence.push({ trigger: trig, quote, start, end });
      }
    }
    // "Applies to" topics: work in the decision's area that shows no explicit violation gets a reminder, never a
    // conflict (a require rule like "migrations must set lock_timeout" applies to every migration ticket).
    const topicEvidence = [];
    if (d.status === 'active' && !evidence.length && !softEvidence.length) {
      for (const trig of d.topics || []) {
        for (const hit of findTrigger(content, trig)) {
          if (topicEvidence.length >= 2) break;
          if (isNegated(all, content, hit)) continue;
          topicEvidence.push({ quote: excerpt(text, content[hit.from].start, content[hit.to].end) });
        }
      }
    }
    const similarity = cosine(termVector(contentTokens(tokenize(decisionText(d)))), textVec, idf);
    const subjectHit = d.subject ? findPhrase(content, d.subject, 1).length > 0 : false;
    const entry = { decision: summarize(d), similarity: Math.round(similarity * 100) / 100 };

    if (d.status === 'active' && evidence.length && d.ruleKind !== 'prefer') {
      conflicts.push({ ...entry, evidence: dedupe(evidence) });
    } else if (d.status === 'active' && evidence.length) {
      related.push({ ...entry, evidence: dedupe(evidence), note: `Deviates from the preferred approach in ${d.id}; allowed, but say why.` });
    } else if (d.status !== 'active' && evidence.length) {
      related.push({ ...entry, evidence: dedupe(evidence), note: `Matches ${d.id}, which is ${d.status}${d.supersededBy ? ` (superseded by ${d.supersededBy})` : ''}.` });
    } else if (topicEvidence.length) {
      related.push({ ...entry, evidence: dedupe(topicEvidence), reminder: true, note: `${d.id} applies here: ${d.statement}` });
    } else if (softEvidence.length) {
      compliant.push({ ...entry, evidence: dedupe(softEvidence), note: 'Mentions the decision but appears to comply with it.' });
    } else if (similarity >= RELATED_THRESHOLD || subjectHit) {
      related.push({ ...entry, evidence: [], note: subjectHit ? `Touches "${d.subject}".` : 'Topically related.' });
    }
  }

  conflicts.sort((a, b) => b.evidence.length - a.evidence.length || b.similarity - a.similarity);
  related.sort((a, b) => b.similarity - a.similarity);
  const verdict = conflicts.length ? 'conflict' : related.length || compliant.length ? 'related' : 'clear';
  return {
    verdict,
    conflicts,
    related: related.slice(0, 5),
    compliant: compliant.slice(0, 5),
    decisionsChecked: decisions.filter((d) => inScope(d, ctx)).length,
    truncated,
  };
}

function dedupe(evidence) {
  const seen = new Set();
  return evidence.filter((e) => {
    const k = e.quote.before + '|' + e.quote.match + '|' + e.quote.after;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Free-text search over decisions (for "what have we decided about X?").
export function searchDecisions(query, decisions, { includeInactive = false, limit = 10 } = {}) {
  const qv = termVector(contentTokens(tokenize(query || '')));
  const idf = idfFor(decisions);
  const qTerms = new Set(phraseTokens(query || ''));
  return decisions
    .filter((d) => includeInactive || d.status === 'active')
    .map((d) => {
      const score = cosine(termVector(contentTokens(tokenize(decisionText(d)))), qv, idf);
      const idHit = new RegExp(`\\b${d.id}\\b`, 'i').test(query || '');
      return { decision: summarize(d), score: idHit ? 1 : Math.round(score * 100) / 100 };
    })
    .filter((r) => r.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
