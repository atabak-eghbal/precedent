// Checks a unified diff against decisions: only added lines count, each file is checked with its own path (so path
// scopes apply), and evidence points at file:line. Removed lines never conflict (removing a violation complies).
import { checkText } from './matcher.js';

export const MAX_DIFF = 200000;

export function parseDiff(diff) {
  const files = [];
  let cur = null;
  let line = 0;
  for (const raw of String(diff || '').slice(0, MAX_DIFF).split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim().replace(/^b\//, '');
      cur = p === '/dev/null' ? null : { path: p, added: [] };
      if (cur) files.push(cur);
      continue;
    }
    if (raw.startsWith('--- ') || raw.startsWith('diff --git') || raw.startsWith('index ')) continue;
    const h = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) {
      line = Number(h[1]);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith('+')) cur.added.push({ n: line++, text: raw.slice(1) });
    else if (raw.startsWith('-')) continue;
    else line++;
  }
  // A bare snippet with no diff headers: treat every line as added code in an unnamed file.
  if (!files.length && String(diff || '').trim()) {
    return [{ path: null, added: String(diff).slice(0, MAX_DIFF).split('\n').map((text, i) => ({ n: i + 1, text })) }];
  }
  return files.filter((f) => f.added.length);
}

export function checkDiff(diff, decisions, ctx = {}) {
  const files = parseDiff(diff);
  const byDecision = new Map();
  const compliant = new Map();
  let linesChecked = 0;
  for (const f of files) {
    const text = f.added.map((l) => l.text).join('\n');
    linesChecked += f.added.length;
    const offsets = [];
    let pos = 0;
    for (const l of f.added) {
      offsets.push(pos);
      pos += l.text.length + 1;
    }
    const lineAt = (start) => {
      let k = 0;
      while (k + 1 < offsets.length && offsets[k + 1] <= start) k++;
      return f.added[k];
    };
    const r = checkText(text, decisions, { ...ctx, paths: f.path ? [f.path] : ctx.paths });
    for (const c of r.conflicts) {
      const entry = byDecision.get(c.decision.id) || { decision: c.decision, evidence: [] };
      for (const e of c.evidence) {
        // The line where the match ends is the code line ("cart" in a comment above, then localStorage.setItem).
        const l = lineAt(Math.max(0, (e.end ?? e.start ?? 1) - 1));
        if (entry.evidence.some((x) => x.file === f.path && x.line === l.n)) continue;
        if (entry.evidence.length < 5) entry.evidence.push({ file: f.path, line: l.n, code: l.text.trim().slice(0, 200), match: e.quote.match });
      }
      byDecision.set(c.decision.id, entry);
    }
    for (const c of r.compliant) if (!byDecision.has(c.decision.id)) compliant.set(c.decision.id, c.decision);
  }
  const intent = ctx.intent ? checkText(ctx.intent, decisions, ctx) : null;
  const conflicts = [...byDecision.values()];
  return {
    verdict: conflicts.length ? 'conflict' : compliant.size || intent?.verdict === 'related' ? 'related' : 'clear',
    conflicts,
    compliant: [...compliant.values()].filter((d) => !byDecision.has(d.id)),
    intentConflicts: intent ? intent.conflicts.map((c) => ({ decision: c.decision, evidence: c.evidence.map((e) => `${e.quote.before}[${e.quote.match}]${e.quote.after}`) })) : [],
    filesChecked: files.length,
    linesChecked,
  };
}
