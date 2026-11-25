import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDiff, parseDiff } from '../src/domain/diff.js';
import { SEED_DECISIONS } from '../src/domain/seed.js';

const DIFF = `diff --git a/web/src/cart/persist.ts b/web/src/cart/persist.ts
--- a/web/src/cart/persist.ts
+++ b/web/src/cart/persist.ts
@@ -10,3 +10,5 @@ export function saveCart(cart: Cart) {
   const payload = serialize(cart);
-  await api.put('/cart', payload);
+  // keep the cart between visits
+  localStorage.setItem('cart', JSON.stringify(cart));
 }
`;

test('parses added lines with their new line numbers', () => {
  const [f] = parseDiff(DIFF);
  assert.equal(f.path, 'web/src/cart/persist.ts');
  assert.deepEqual(f.added.map((l) => l.n), [11, 12]);
});

test('flags added code with file:line evidence on the code line', () => {
  const r = checkDiff(DIFF, SEED_DECISIONS);
  assert.equal(r.verdict, 'conflict');
  const ev = r.conflicts.find((c) => c.decision.id === 'DEC-3').evidence[0];
  assert.equal(ev.file, 'web/src/cart/persist.ts');
  assert.equal(ev.line, 12);
  assert.match(ev.code, /localStorage\.setItem/);
});

test('removed lines never conflict', () => {
  const fix = `--- a/web/src/cart/persist.ts\n+++ b/web/src/cart/persist.ts\n@@ -10,2 +10,2 @@\n-  localStorage.setItem('cart', JSON.stringify(cart));\n+  await api.put('/cart', payload);\n`;
  assert.notEqual(checkDiff(fix, SEED_DECISIONS).verdict, 'conflict');
});

test('path scopes apply per file', () => {
  const scoped = [{ ...SEED_DECISIONS.find((d) => d.id === 'DEC-1'), scope: { paths: ['services/**'] } }];
  const inScope = `--- a/services/x.ts\n+++ b/services/x.ts\n@@ -1 +1,2 @@\n+import { MongoClient } from 'mongodb';\n`;
  const outScope = `--- a/tools/x.ts\n+++ b/tools/x.ts\n@@ -1 +1,2 @@\n+import { MongoClient } from 'mongodb';\n`;
  assert.equal(checkDiff(inScope, scoped).verdict, 'conflict');
  assert.equal(checkDiff(outScope, scoped).verdict, 'clear');
});
