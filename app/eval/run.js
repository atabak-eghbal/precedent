// Evaluate the matcher on a frozen case file. Usage: node eval/run.js eval/heldout.json
// Prints per-case results and conflict precision/recall with Wilson 95% intervals; writes eval/results-<name>.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { basename } from 'node:path';
import { checkText } from '../src/domain/matcher.js';
import { SEED_DECISIONS } from '../src/domain/seed.js';

const file = process.argv[2] || 'eval/heldout.json';
const { cases } = JSON.parse(readFileSync(file, 'utf8'));

function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}

let tp = 0, fp = 0, fn = 0, tn = 0, idExact = 0, conflictCases = 0;
const rows = cases.map((c) => {
  const r = checkText(c.text, SEED_DECISIONS);
  const got = r.conflicts.map((x) => x.decision.id).sort();
  const predicted = got.length > 0;
  const actual = c.expect === 'conflict';
  if (predicted && actual) tp++;
  else if (predicted && !actual) fp++;
  else if (!predicted && actual) fn++;
  else tn++;
  if (actual) {
    conflictCases++;
    if (JSON.stringify(got) === JSON.stringify([...c.ids].sort())) idExact++;
  }
  const ok = predicted === actual && (!actual || JSON.stringify(got) === JSON.stringify([...c.ids].sort()));
  return { ok, text: c.text, expect: c.expect, ids: c.ids, got, verdict: r.verdict };
});

for (const r of rows) console.log(`${r.ok ? 'OK  ' : 'MISS'} expect=${r.expect}${r.ids.length ? ' ' + r.ids.join(',') : ''} got=${r.verdict}${r.got.length ? ' ' + r.got.join(',') : ''} | ${r.text}`);

const precision = tp / (tp + fp || 1);
const recall = tp / (tp + fn || 1);
const pci = wilson(tp, tp + fp).map((x) => x.toFixed(2));
const rci = wilson(tp, tp + fn).map((x) => x.toFixed(2));
let commit = 'unknown';
try {
  commit = execSync('git rev-parse --short HEAD').toString().trim();
} catch {}
const summary = {
  file,
  commit,
  n: cases.length,
  tp, fp, fn, tn,
  precision: +precision.toFixed(3),
  precisionCI95: pci,
  recall: +recall.toFixed(3),
  recallCI95: rci,
  exactDecisionIds: `${idExact}/${conflictCases}`,
  allCorrect: `${rows.filter((r) => r.ok).length}/${rows.length}`,
};
console.log('\n' + JSON.stringify(summary, null, 2));
writeFileSync(`eval/results-${basename(file, '.json')}.json`, JSON.stringify({ summary, rows }, null, 2));
