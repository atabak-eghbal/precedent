// Text normalisation for deterministic matching: tokens keep their character offsets so evidence can be quoted.

const STOPWORDS = new Set(
  'a an the and or of to in on for with by at as is are be been was were it its this that these those from into we our you your i me my they them their he she his her should would could can will shall may might must do does did have has had so if then than there here which who whom what when where why how all any each also just about over under up down out new'.split(
    ' ',
  ),
);

// Words that, shortly before a trigger, mean the text moves away from the thing (compliance, not violation).
const NEGATORS = new Set(
  'no not never without avoid avoiding remove removing removed stop stopping drop dropping deprecate deprecating eliminate eliminating replace replacing replaced instead migrate migrating away ban banned banning forbid forbidden prohibit prohibited prevent preventing disable disabling rid don doesn didn won shouldn mustn isn aren cannot decommission decommissioning decommissioned retire retiring retired sunset sunsetting'.split(
    ' ',
  ),
);

// Words that start a new clause: a compliance cue after them qualifies a different action.
const CLAUSE_WORDS = new Set(['then', 'but', 'however', 'whereas', 'afterwards']);
// Finer scope for cues and negation only: "log the email and redact the password". Pairs may span "and".
const SCOPE_WORDS = new Set([...CLAUSE_WORDS, 'and', 'until']); // "...in localStorage until the backend is ready"

const POST_NEGATORS = new Set('banned forbidden prohibited deprecated disallowed not removed'.split(' '));

export function stem(word) {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ly')) return w.slice(0, -2);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('es') && /(ss|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1); // rename / renamed / renaming -> renam
  return w;
}

// Returns [{ raw, norm, start, end, stop }]. Splits camelCase ("localStorage" -> local, storage) and on punctuation.
// Each token also carries its index `i` in the full token list and its sentence number `sent` (split at . ! ? ; and
// line breaks), so negation never leaks across sentences and lookups stay linear.
export const MAX_TEXT = 50000;

export function tokenize(text) {
  const out = [];
  if (!text) return out;
  const re = /[A-Za-z0-9]+/g;
  let m;
  let sent = 0;
  let line = 0;
  let clause = 0;
  let scope = 0;
  let prevEnd = 0;
  Object.defineProperty(out, '__text', { value: text, enumerable: false });
  while ((m = re.exec(text)) !== null) {
    // A dot only ends a sentence before whitespace: "window.localStorage", "v1.2" and "app.js" stay one sentence.
    const gap = text.slice(prevEnd, m.index);
    if (gap.includes('\u2028')) line++; // line break inside code that is not a sentence break (diff text)
    if (/[!?;\n]/.test(gap) || /\.\s/.test(gap)) {
      sent++;
      clause++;
      scope++;
    } else {
      if (CLAUSE_WORDS.has(m[0].toLowerCase())) clause++;
      if (SCOPE_WORDS.has(m[0].toLowerCase())) scope++;
    } // "log the email, then redact the password"
    if (gap.includes('\n')) line++;
    prevEnd = m.index + m[0].length;
    const word = m[0];
    const parts = word.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
    let offset = m.index;
    for (const part of parts) {
      const lower = part.toLowerCase();
      out.push({ raw: part, norm: stem(lower), lower, start: offset, end: offset + part.length, stop: STOPWORDS.has(lower), i: out.length, sent, line, clause, scope });
      offset += part.length;
    }
  }
  return out;
}

export function contentTokens(tokens) {
  return tokens.filter((t) => !t.stop);
}

export function phraseTokens(phrase) {
  return contentTokens(tokenize(phrase)).map((t) => t.norm);
}

// How many text tokens starting at i spell the phrase token: 1 for a direct match, 2-3 when camelCase or spacing split
// one word ("CouchDB" -> couch db vs "couchdb", "NoSQL" -> no sql vs "nosql"). 0 when no match.
export function consume(content, i, ptok) {
  if (content[i].norm === ptok) return 1;
  let joined = content[i].lower;
  for (let n = 2; n <= 3 && i + n - 1 < content.length; n++) {
    joined += content[i + n - 1].lower;
    if (joined === ptok || stem(joined) === ptok) return n;
  }
  return 0;
}

// Find occurrences of a phrase (content tokens, in order, allowing up to `slack` extra content tokens between them).
export function findPhrase(content, phrase, slack = 1) {
  const p = phraseTokens(phrase);
  if (p.length === 0) return [];
  const hits = [];
  for (let i = 0; i < content.length; i++) {
    const first = consume(content, i, p[0]);
    if (!first) continue;
    let j = i + first - 1;
    let k = 1;
    let gaps = 0;
    while (k < p.length && j + 1 < content.length) {
      const n = consume(content, j + 1, p[k]);
      if (n) {
        j += n;
        k++;
      } else {
        j++;
        if (++gaps > slack * (p.length - 1)) break;
      }
    }
    if (k === p.length) hits.push({ from: i, to: j });
  }
  return hits;
}

// Words that look like negators but are not, given the next word: "no-brainer", "not sure", "not only".
const FALSE_NEGATION = { no: new Set(['brainer', 'doubt', 'problem', 'worries', 'matter']), not: new Set(['sure', 'only', 'just', 'yet']) };
// Verbs whose direction matters: "migrate X to IndexedDB" moves toward the thing, "migrate off X" moves away.
const DIRECTIONAL = new Set(['migrate', 'migrating', 'replace', 'replacing', 'replaced', 'away']);
const TOWARD = new Set(['to', 'into', 'onto', 'with']);

function negates(allTokens, i, idx, end, own) {
  const t = allTokens[i];
  const next = allTokens[i + 1]?.lower;
  if (FALSE_NEGATION[t.lower]?.has(next)) return false;
  // "instead" negates only as "instead of <the thing>", never "<the thing> instead of cookies".
  if (t.lower === 'instead') return next === 'of' && i < idx;
  if (DIRECTIONAL.has(t.lower)) {
    // A "to/into/with" between the verb and the matched words, right before one of them, means moving toward it.
    for (let k = i + 1; k <= end; k++) {
      if (TOWARD.has(allTokens[k].lower) && [k + 1, k + 2, k + 3].some((j) => own.has(j))) return false;
    }
  }
  return true;
}

// "Do not change Postgres, add MongoDB": the negation covers what came before the comma. "Do not, under any
// circumstances, store...": nothing before the comma, so it reaches on. "No, store the cart...": an interjection.
function closedByComma(allTokens, i, idx) {
  if (i >= idx) return false;
  const after = text_between(allTokens, i, i + 1);
  if (allTokens[i].lower === 'no' && /,/.test(after)) return true;
  if (/,/.test(after)) return false; // "do not, under any circumstances, ..." opens a parenthetical
  let words = 0;
  for (let k = i + 1; k < idx; k++) {
    if (/,/.test(text_between(allTokens, k - 1, k)) && words > 0) return true;
    if (!allTokens[k].stop) words++;
  }
  return /,/.test(text_between(allTokens, idx - 1, idx)) && words > 0;
}

// A negator shortly before the match, or inside a paired match ("keep carts on the server and drop the localStorage
// fallback"), means the text moves away from the thing.
export function isNegated(allTokens, contentList, hit, window = 6) {
  const idx = contentList[hit.from].i;
  const end = contentList[hit.to].i;
  const sent = contentList[hit.from].sent;
  const clause = contentList[hit.from].scope;
  // Words that are part of the matched terms themselves ("drop" in "drop ... v1", "No" in "NoSQL") are not negators.
  const own = new Set();
  for (const [a, b] of hit.parts || [[hit.from, hit.to]]) for (let k = a; k <= b; k++) own.add(contentList[k].i);
  for (let i = Math.max(0, idx - window); i < end; i++) {
    const t = allTokens[i];
    if ((t.sent !== sent || t.scope !== clause) && i < idx) continue; // "do not change Postgres, but add MongoDB"
    if (!own.has(i) && NEGATORS.has(t.lower) && negates(allTokens, i, idx, end, own) && !closedByComma(allTokens, i, idx)) return t.raw;
  }
  // Passive negation right after the match, same sentence: "MongoDB is banned", "localStorage is not allowed".
  for (let i = end + 1; i <= Math.min(allTokens.length - 1, end + 3); i++) {
    const t = allTokens[i];
    if (t.sent !== sent) break;
    // "log the customer email, not the password" / "log email and not passwords": a comma or a new scope before "not"
    // starts a contrast about something else.
    if (/,/.test(text_between(allTokens, end, i))) break;
    if (t.scope !== allTokens[end].scope) break;
    if (POST_NEGATORS.has(t.lower)) return t.raw;
  }
  return null;
}

const flat = (t) => t.replace(/[ \t]*\n+\s*/g, ' · ').replace(/\s+/g, ' ');

// The raw characters between two tokens, from their offsets (tokens keep start/end; the text itself is not stored).
function text_between(allTokens, a, b) {
  return allTokens.__text ? allTokens.__text.slice(allTokens[a].end, allTokens[b].start) : '';
}

export function isNegator(word) {
  return NEGATORS.has(word);
}

export function excerpt(text, start, end, pad = 60) {
  let s = Math.max(0, start - pad);
  let e = Math.min(text.length, end + pad);
  // Snap to word boundaries so a quote never starts or ends mid-word.
  if (s > 0) {
    const ws = text.slice(s, start).search(/\s/);
    s = ws === -1 ? start : s + ws + 1;
  }
  if (e < text.length) {
    const tail = text.slice(end, e);
    const ws = tail.search(/\s\S*$/);
    e = ws === -1 ? end : end + ws;
  }
  const before = flat(text.slice(s, start));
  const match = flat(text.slice(start, end));
  const after = flat(text.slice(end, e));
  return { before: (s > 0 ? '…' : '') + before, match, after: after + (e < text.length ? '…' : '') };
}
