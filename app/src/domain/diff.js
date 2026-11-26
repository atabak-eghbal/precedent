// Checks a unified diff against decisions, hunk by hunk.
// - New side: unchanged context + added lines are matched together (so `payload = JSON.stringify(cart)` above an
//   added `localStorage.setItem('checkout', payload)` still pairs), but only matches that end on an added line count.
// - Old side: removed lines are read as "Removed: <code>", so deleting a forbidden thing reads as compliance while
//   deleting something a decision protects conflicts. A removed route definition reads as "Removed route endpoint",
//   unless the same route path is added back in the file (a refactor, not a removal).
// - Each file is checked with its own path (path scopes apply), text is chunked under the matcher's cap, and anything
//   not scanned is reported as truncated. Evidence points at file:line.
import { checkText } from './matcher.js';
import { MAX_TEXT } from './text.js';
import { createHash } from 'crypto';

export const MAX_DIFF = 400000;
const CHUNK = MAX_TEXT - 1000;
const ROUTE = /(?:\.route\(\s*['"`]([^'"`]+)['"`]\s*\)\s*\.\s*(get|post|put|patch|delete|all)\b)|(?:\b(?:router|app|api|server|fastify|express)\s*\.\s*(get|post|put|patch|delete|del|route|all)\s*\(\s*['"`]([^'"`]+)['"`])|(?:@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*)?['"]([^'"]+)['"])|(?:@\w+\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"])/i;

// Fingerprint of a diff that survives copy and paste: trailing spaces and trailing blank lines are ignored. The commit
// guard computes the same value from `git diff --cached`, so a receipt only unlocks the exact diff that was checked.
export function diffFingerprint(diff) {
  const lines = String(diff || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

// "GET /v1/customers": method and path, so changing the method of a route counts as removing the old one.
const CHAINED = /\.route\(\s*['"`]([^'"`]+)['"`]\s*\)\s*\.\s*(get|post|put|patch|delete|all)\b/i;
export const routePath = (code) => {
  const c = String(code || '').match(CHAINED);
  if (c) return `${c[2].toUpperCase()} ${c[1]}`; // app.route('/x').get(...): the method comes after the path
  const m = String(code || '').match(ROUTE);
  if (!m) return null;
  if (m[1]) return `${m[2].toUpperCase()} ${m[1]}`; // app.route('/x').get(...)
  const method = (m[3] || m[5] || m[7] || 'any').toUpperCase();
  return `${method} ${m[4] || m[6] || m[8]}`;
};

export function parseDiff(diff) {
  const files = [];
  let cur = null;
  let hunk = null;
  let newLine = 0;
  let oldLine = 0;
  const raw = String(diff || '');
  const truncated = raw.length > MAX_DIFF;
  const ensureFile = () => {
    if (!cur) {
      cur = { path: null, hunks: [] };
      files.push(cur);
    }
  };
  for (const line of raw.slice(0, MAX_DIFF).replace(/\r/g, '').split('\n')) {
    if (line.startsWith('diff --git')) {
      const m = line.match(/ b\/(.+)$/);
      cur = { path: m ? m[1] : null, hunks: [] };
      files.push(cur);
      hunk = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      ensureFile();
      const p = line.slice(4).trim().replace(/^b\//, '');
      if (p !== '/dev/null') cur.path = p;
      continue;
    }
    if (line.startsWith('--- ')) {
      ensureFile();
      const p = line.slice(4).trim().replace(/^a\//, '');
      if (!cur.path && p !== '/dev/null') cur.path = p; // deleted file: keep its old path
      continue;
    }
    if (/^(index |new file|deleted file|similarity |rename |old mode|new mode)/.test(line)) continue;
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      ensureFile();
      oldLine = Number(h[1]);
      newLine = Number(h[2]);
      hunk = { lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('+')) hunk.lines.push({ kind: '+', n: newLine++, text: line.slice(1) });
    else if (line.startsWith('-')) hunk.lines.push({ kind: '-', n: oldLine++, text: line.slice(1) });
    else if (line.startsWith(' ') || line === '') hunk.lines.push({ kind: ' ', n: newLine++, old: oldLine++, text: line.slice(1) });
  }
  // A bare snippet with no diff headers: every line is added code in an unnamed file.
  if (!files.length && raw.trim()) {
    const lines = raw.slice(0, MAX_DIFF).split('\n').map((text, i) => ({ kind: '+', n: i + 1, text }));
    return { files: [{ path: null, hunks: [{ lines }] }], truncated };
  }
  return { files: files.filter((f) => f.hunks.some((hk) => hk.lines.some((l) => l.kind !== ' '))), truncated };
}

// Cuts a line longer than the matcher's cap into pieces (same line number), so nothing is silently skipped.
function pieces(l) {
  if (l.shown.length <= CHUNK - 200) return [l];
  const out = [];
  for (let i = 0; i < l.shown.length; i += CHUNK - 400) out.push({ ...l, shown: l.shown.slice(Math.max(0, i - 200), i + CHUNK - 400) });
  return out;
}

// Code is not prose: statement ends and operators (; ! ?) must not act as sentence breaks between adjacent lines.
// Same-length replacement keeps offsets, so file:line evidence stays exact.
const asCode = (t) => t.replace(/[;!?]/g, ' ');
const asCodeText = asCode;

// Groups lines into texts under the cap, remembering each line's offset for file:line evidence.
function chunks(lines) {
  const out = [];
  let cur = { lines: [], offsets: [], text: '' };
  for (const l of lines.flatMap(pieces)) {
    if (cur.text.length + l.shown.length + 1 > CHUNK && cur.lines.length) {
      out.push(cur);
      cur = { lines: [], offsets: [], text: '' };
    }
    cur.offsets.push(cur.text.length);
    cur.lines.push(l);
    cur.text += asCode(l.shown) + '\u2028';
  }
  if (cur.lines.length) out.push(cur);
  return out;
}

export function checkDiff(diff, decisions, ctx = {}) {
  const { files, truncated } = parseDiff(diff);
  const byDecision = new Map();
  const compliant = new Map();
  let linesChecked = 0;

  const run = (f, lines, kind) => {
    for (const c of chunks(lines)) {
      const lineAt = (pos) => {
        let k = 0;
        while (k + 1 < c.offsets.length && c.offsets[k + 1] <= pos) k++;
        return c.lines[k];
      };
      // No evidence cap here: unchanged context may hold many matches before the changed line that matters.
      const r = checkText(c.text, decisions, { ...ctx, paths: f.path ? [f.path] : ctx.paths, maxEvidence: 1000, cueSameLine: true });
      for (const hit of r.conflicts) {
        for (const e of hit.evidence) {
          // A match counts when it touches a changed line; evidence points at the last changed line it touches.
          const first = c.lines.indexOf(lineAt(e.start ?? 0));
          const last = c.lines.indexOf(lineAt(Math.max(0, (e.end ?? e.start ?? 1) - 1)));
          // ...and the changed line must hold part of the match (not just sit between its parts, like a debug flag).
          const words = new Set(String(e.trigger || e.quote.match).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
          // camelCase counts too: customerEmail holds "email"
          const holds = (ln) => String(ln.shown).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).some((w) => words.has(w) || [...words].some((x) => x.length > 4 && w.includes(x)));
          let l = null;
          for (let k = last; k >= first && k >= 0; k--) if (c.lines[k].changed && holds(c.lines[k])) { l = c.lines[k]; break; }
          if (!l) continue; // matches entirely on unchanged context are not this change's doing
          const entry = byDecision.get(hit.decision.id) || { decision: hit.decision, evidence: [] };
          if (!entry.evidence.some((x) => x.file === f.path && x.line === l.n && x.kind === kind) && entry.evidence.length < 5) {
            entry.evidence.push({ file: f.path, line: l.n, kind, code: l.text.trim().slice(0, 200), match: e.quote.match });
          }
          byDecision.set(hit.decision.id, entry);
        }
      }
      for (const x of r.compliant) compliant.set(x.decision.id, x.decision);
    }
  };

  for (const f of files) {
    const addedRoutes = new Set();
    for (const hk of f.hunks) for (const l of hk.lines) if (l.kind === '+' && routePath(l.text)) addedRoutes.add(routePath(l.text));
    const addedText = f.hunks.flatMap((hk) => hk.lines.filter((l) => l.kind === '+').map((l) => l.text)).join('\n');
    // A route is kept when its method and path are added back, or (reformatted across lines) its path string is.
    const routeKept = (route) => {
      if (addedRoutes.has(route)) return true;
      const [method, ...rest] = route.split(' ');
      const path = rest.join(' ');
      // Same path added with a different method (GET -> POST) is a removal of the old route, not a reformat.
      const otherMethod = [...addedRoutes].some((r) => r.endsWith(` ${path}`) && !r.startsWith(`${method} `) && method !== 'ANY' && !r.startsWith('ANY '));
      return !otherMethod && addedText.includes(path);
    };
    for (const hk of f.hunks) {
      linesChecked += hk.lines.filter((l) => l.kind !== ' ').length;
      // A commented-out line is not code: it stays as context but is never blamed.
      const isComment = (t) => /^\s*(\/\/|#|\*|\/\*|<!--)/.test(t);
      const newSide = hk.lines.filter((l) => l.kind !== '-').map((l) => ({ ...l, changed: l.kind === '+' && !isComment(l.text), shown: l.text }));
      const removedRun = (l) => {
        // A route call split over lines: join this removed line with the next two removed lines to find it.
        const idx = hk.lines.indexOf(l);
        return hk.lines.slice(idx, idx + 3).filter((x) => x.kind === '-').map((x) => x.text.trim()).join(' ');
      };
      const oldSide = hk.lines
        .filter((l) => l.kind !== '+')
        .map((l) => {
          if (l.kind === ' ') return { ...l, n: l.old, changed: false, shown: l.text };
          const idx = hk.lines.indexOf(l);
          const opener = hk.lines.slice(Math.max(0, idx - 2), idx).some((x) => /\b(router|app|api|server)\s*\.\s*(get|post|put|patch|delete|route)\s*\(\s*$/.test(x.text));
          const barePath = (l.text.match(/['"`](\/[^'"`\s]+)['"`]/) || [])[1];
          const route =
            routePath(l.text) ||
            (/\b(router|app|api|server)\s*\.\s*(get|post|put|patch|delete|route)\s*\(\s*$/.test(l.text) ? routePath(removedRun(l)) : null) ||
            (opener && barePath ? `ANY ${barePath}` : null); // the path line of a multi-line route call
          if (route && routeKept(route)) return { ...l, changed: false, shown: l.text }; // route kept: a refactor
          return { ...l, changed: true, shown: route ? `Removed route endpoint ${route}: ${l.text}` : `Removed: ${l.text}` };
        });
      if (newSide.some((l) => l.changed)) run(f, newSide, 'added');
      if (oldSide.some((l) => l.changed)) run(f, oldSide, 'removed');
      // A removed line that carried a decision's compliance cue (e.g. idempotencyKey) is a removed safeguard when the
      // code left behind still matches the decision without it.
      const squash = (t) => String(t).toLowerCase().replace(/[^a-z0-9]/g, '');
      for (const l of hk.lines.filter((x) => x.kind === '-')) {
        const sq = squash(l.text);
        for (const d of decisions) {
          if (d.status !== 'active' || byDecision.has(d.id)) continue;
          if (!(d.exceptions || []).some((ex) => squash(ex).length >= 6 && sq.includes(squash(ex)))) continue;
          const after = asCodeText(newSide.map((x) => x.shown).join(' '));
          const r = checkText(after, [d], { ...ctx, paths: f.path ? [f.path] : ctx.paths });
          if (r.conflicts.length) {
            byDecision.set(d.id, { decision: r.conflicts[0].decision, evidence: [{ file: f.path, line: l.n, kind: 'removed safeguard', code: l.text.trim().slice(0, 200), match: r.conflicts[0].evidence[0]?.quote.match }] });
          }
        }
      }
    }
  }

  const intent = ctx.intent ? checkText(ctx.intent, decisions, ctx) : null;
  const intentConflicts = intent ? intent.conflicts.map((c) => ({ decision: c.decision, evidence: c.evidence.map((e) => `${e.quote.before}[${e.quote.match}]${e.quote.after}`) })) : [];
  const conflicts = [...byDecision.values()];
  // A stated intent that goes against a decision is a conflict too, even when the code alone does not show it.
  const verdict = conflicts.length || intentConflicts.length ? 'conflict' : compliant.size || intent?.verdict === 'related' ? 'related' : 'clear';
  return {
    verdict,
    conflicts,
    compliant: [...compliant.values()].filter((d) => !byDecision.has(d.id)),
    intentConflicts,
    filesChecked: files.length,
    linesChecked,
    truncated,
  };
}
