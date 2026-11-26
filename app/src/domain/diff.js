// Checks a unified diff against decisions. Added lines are checked as code; removed lines are checked as
// "Removed: <code>", so deleting a forbidden thing reads as compliance (negation) while deleting something a decision
// protects ("never remove /v1 endpoints") still conflicts. Each file is checked with its own path (path scopes apply),
// long files are checked in chunks, and evidence points at file:line.
import { checkText } from './matcher.js';
import { MAX_TEXT } from './text.js';
import { createHash } from 'crypto';

// Fingerprint of a diff that survives copy and paste: trailing spaces and trailing blank lines are ignored. The commit
// guard computes the same value from `git diff --cached`, so a receipt only unlocks the exact diff that was checked.
export function diffFingerprint(diff) {
  const lines = String(diff || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

export const MAX_DIFF = 400000;
const CHUNK = MAX_TEXT - 1000;

export function parseDiff(diff) {
  const files = [];
  let cur = null;
  let newLine = 0;
  let oldLine = 0;
  const raw = String(diff || '');
  const truncated = raw.length > MAX_DIFF;
  for (const line of raw.slice(0, MAX_DIFF).split('\n')) {
    if (line.startsWith('diff --git')) {
      const m = line.match(/ b\/(.+)$/);
      cur = { path: m ? m[1] : null, added: [], removed: [] };
      files.push(cur);
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim().replace(/^b\//, '');
      if (!cur) {
        cur = { path: null, added: [], removed: [] };
        files.push(cur);
      }
      if (p !== '/dev/null') cur.path = p;
      continue;
    }
    if (line.startsWith('--- ')) {
      const p = line.slice(4).trim().replace(/^a\//, '');
      if (!cur) {
        cur = { path: null, added: [], removed: [] };
        files.push(cur);
      }
      if (!cur.path && p !== '/dev/null') cur.path = p; // deleted file: keep its old path
      continue;
    }
    if (line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')) continue;
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      oldLine = Number(h[1]);
      newLine = Number(h[2]);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+')) cur.added.push({ n: newLine++, text: line.slice(1) });
    else if (line.startsWith('-')) cur.removed.push({ n: oldLine++, text: line.slice(1) });
    else {
      newLine++;
      oldLine++;
    }
  }
  // A bare snippet with no diff headers: treat every line as added code in an unnamed file.
  if (!files.length && raw.trim()) {
    return { files: [{ path: null, added: raw.slice(0, MAX_DIFF).split('\n').map((text, i) => ({ n: i + 1, text })), removed: [] }], truncated };
  }
  return { files: files.filter((f) => f.added.length || f.removed.length), truncated };
}

// Splits lines into chunks under the matcher's text cap, keeping each line's offset for file:line evidence.
function chunks(lines, prefix = '') {
  const out = [];
  let cur = { lines: [], offsets: [], text: '' };
  for (const l of lines) {
    const t = prefix + l.text;
    if (cur.text.length + t.length + 1 > CHUNK && cur.lines.length) {
      out.push(cur);
      cur = { lines: [], offsets: [], text: '' };
    }
    cur.offsets.push(cur.text.length);
    cur.lines.push(l);
    cur.text += t + '\n';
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
    for (const c of chunks(lines, kind === 'removed' ? 'Removed: ' : '')) {
      const lineAt = (pos) => {
        let k = 0;
        while (k + 1 < c.offsets.length && c.offsets[k + 1] <= pos) k++;
        return c.lines[k];
      };
      const r = checkText(c.text, decisions, { ...ctx, paths: f.path ? [f.path] : ctx.paths });
      for (const hit of r.conflicts) {
        const entry = byDecision.get(hit.decision.id) || { decision: hit.decision, evidence: [] };
        for (const e of hit.evidence) {
          // The line where the match ends is the code line ("cart" in a comment above, then localStorage.setItem).
          const l = lineAt(Math.max(0, (e.end ?? e.start ?? 1) - 1));
          if (entry.evidence.some((x) => x.file === f.path && x.line === l.n && x.kind === kind)) continue;
          if (entry.evidence.length < 5) entry.evidence.push({ file: f.path, line: l.n, kind, code: l.text.trim().slice(0, 200), match: e.quote.match });
        }
        byDecision.set(hit.decision.id, entry);
      }
      for (const x of r.compliant) compliant.set(x.decision.id, x.decision);
    }
  };
  for (const f of files) {
    linesChecked += f.added.length + f.removed.length;
    run(f, f.added, 'added');
    run(f, f.removed, 'removed');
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
