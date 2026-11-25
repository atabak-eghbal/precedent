// Text normalisation for deterministic matching: tokens keep their character offsets so evidence can be quoted.

const STOPWORDS = new Set(
  'a an the and or of to in on for with by at as is are be been was were it its this that these those from into we our you your i me my they them their he she his her should would could can will shall may might must do does did have has had so if then than there here which who whom what when where why how all any each also just about over under up down out new'.split(
    ' ',
  ),
);

// Words that, shortly before a trigger, mean the text moves away from the thing (compliance, not violation).
const NEGATORS = new Set(
  'no not never without avoid avoiding remove removing removed stop stopping drop dropping deprecate deprecating eliminate eliminating replace replacing replaced instead migrate migrating away ban banning forbid prevent preventing disable disabling rid'.split(
    ' ',
  ),
);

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
export function tokenize(text) {
  const out = [];
  if (!text) return out;
  const re = /[A-Za-z0-9]+/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const word = m[0];
    const parts = word.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
    let offset = m.index;
    for (const part of parts) {
      const lower = part.toLowerCase();
      out.push({ raw: part, norm: stem(lower), lower, start: offset, end: offset + part.length, stop: STOPWORDS.has(lower) });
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
function consume(content, i, ptok) {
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

// A negator shortly before the match, or inside a paired match ("keep carts on the server and drop the localStorage
// fallback"), means the text moves away from the thing.
export function isNegated(allTokens, contentList, hit, window = 6) {
  const idx = allTokens.indexOf(contentList[hit.from]);
  const end = allTokens.indexOf(contentList[hit.to]);
  // Words that are part of the matched terms themselves ("drop" in "drop ... v1", "No" in "NoSQL") are not negators.
  const own = new Set();
  for (const [a, b] of hit.parts || [[hit.from, hit.to]]) for (let k = a; k <= b; k++) own.add(allTokens.indexOf(contentList[k]));
  for (let i = Math.max(0, idx - window); i < end; i++) {
    if (!own.has(i) && NEGATORS.has(allTokens[i].lower)) return allTokens[i].raw;
  }
  return null;
}

export function excerpt(text, start, end, pad = 60) {
  const s = Math.max(0, start - pad);
  const e = Math.min(text.length, end + pad);
  const before = text.slice(s, start).replace(/\s+/g, ' ');
  const match = text.slice(start, end).replace(/\s+/g, ' ');
  const after = text.slice(end, e).replace(/\s+/g, ' ');
  return { before: (s > 0 ? '…' : '') + before, match, after: after + (e < text.length ? '…' : '') };
}
