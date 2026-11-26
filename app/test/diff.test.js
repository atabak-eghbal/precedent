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
  const [f] = parseDiff(DIFF).files;
  assert.equal(f.path, 'web/src/cart/persist.ts');
  assert.deepEqual(f.hunks[0].lines.filter((l) => l.kind === '+').map((l) => l.n), [11, 12]);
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

test('removing a forbidden thing complies; removing a protected v1 endpoint conflicts', () => {
  const removeLs = `--- a/web/cart.ts\n+++ b/web/cart.ts\n@@ -3,2 +3,1 @@\n-  localStorage.setItem('cart', JSON.stringify(cart));\n   return cart;\n`;
  assert.notEqual(checkDiff(removeLs, SEED_DECISIONS).verdict, 'conflict');
  const removeV1 = `--- a/api/routes.ts\n+++ b/api/routes.ts\n@@ -10,2 +10,1 @@\n-// v1 endpoint: GET /v1/customers/search\n-router.get('/v1/customers/search', searchCustomers);\n   export default router;\n`;
  const r = checkDiff(removeV1, SEED_DECISIONS);
  assert.equal(r.verdict, 'conflict');
  assert.equal(r.conflicts[0].decision.id, 'DEC-4');
  assert.equal(r.conflicts[0].evidence[0].kind, 'removed');
});

test('a conflicting intent makes the verdict a conflict', () => {
  const d = `--- a/x.ts\n+++ b/x.ts\n@@ -1 +1,2 @@\n+export const ok = 1;\n`;
  assert.equal(checkDiff(d, SEED_DECISIONS, { intent: 'Store the guest cart in localStorage' }).verdict, 'conflict');
});

test('a violation deep in a long file is still found', () => {
  const filler = Array.from({ length: 6000 }, (_, i) => `+const v${i} = ${i};`).join('\n');
  const d = `--- a/big.ts\n+++ b/big.ts\n@@ -0,0 +1,6001 @@\n${filler}\n+localStorage.setItem('cart', JSON.stringify(cart));\n`;
  const r = checkDiff(d, SEED_DECISIONS);
  assert.equal(r.verdict, 'conflict');
  assert.equal(r.conflicts[0].evidence[0].line, 6001);
});

test('a bare route deletion conflicts with the v1 decision; a handler refactor does not', () => {
  const del = `--- a/api/routes.ts\n+++ b/api/routes.ts\n@@ -10,3 +10,2 @@\n import x from './x';\n-router.get('/v1/customers/search', searchCustomers);\n export default router;\n`;
  assert.equal(checkDiff(del, SEED_DECISIONS).verdict, 'conflict');
  const refactor = `--- a/api/routes.ts\n+++ b/api/routes.ts\n@@ -10,2 +10,2 @@\n-app.route('/v1/customers').get(oldHandler);\n+app.route('/v1/customers').get(newHandler);\n`;
  assert.notEqual(checkDiff(refactor, SEED_DECISIONS).verdict, 'conflict');
});

test('context lines pair with added lines, but unchanged violations are not blamed', () => {
  const d = `--- a/web/checkout.ts\n+++ b/web/checkout.ts\n@@ -3,2 +3,3 @@\n   const payload = JSON.stringify(cart);\n+  localStorage.setItem('checkout', payload);\n   return payload;\n`;
  assert.equal(checkDiff(d, SEED_DECISIONS).verdict, 'conflict');
  const untouched = `--- a/web/checkout.ts\n+++ b/web/checkout.ts\n@@ -3,2 +3,3 @@\n   localStorage.setItem('cart', JSON.stringify(cart));\n+  const version = 2;\n   return payload;\n`;
  assert.notEqual(checkDiff(untouched, SEED_DECISIONS).verdict, 'conflict');
});

test('a single oversized line is still scanned', () => {
  const line = 'x'.repeat(51000) + ' localStorage.setItem(\'cart\', JSON.stringify(cart));';
  const d = `--- a/gen.js\n+++ b/gen.js\n@@ -0,0 +1 @@\n+${line}\n`;
  assert.equal(checkDiff(d, SEED_DECISIONS).verdict, 'conflict');
});

test('more diff semantics: spans touching a changed line, route methods, removed safeguards, no evidence cap', () => {
  const span = `--- a/web/cart.ts\n+++ b/web/cart.ts\n@@ -3,3 +3,3 @@\n-  await api.put(\n+  localStorage.setItem(\n     'cart', JSON.stringify(cart));\n`;
  assert.equal(checkDiff(span, SEED_DECISIONS).verdict, 'conflict');
  const method = `--- a/api/routes.ts\n+++ b/api/routes.ts\n@@ -1,1 +1,1 @@\n-router.get('/v1/customers', listCustomers);\n+router.post('/v1/customers', createCustomer);\n`;
  assert.equal(checkDiff(method, SEED_DECISIONS).verdict, 'conflict');
  const safeguard = `--- a/pay/retry.ts\n+++ b/pay/retry.ts\n@@ -1,4 +1,3 @@\n // retry the charge when the processor times out\n retryPayment({ amount,\n-  idempotencyKey: orderId,\n });\n`;
  assert.equal(checkDiff(safeguard, SEED_DECISIONS).verdict, 'conflict');
  const ctx = Array.from({ length: 6 }, (_, i) => ` logger.info('customer email ' + c${i}.email);`).join('\n');
  const cap = `--- a/log.ts\n+++ b/log.ts\n@@ -1,6 +1,7 @@\n${ctx}\n+logger.info(customer.email);\n`;
  const r = checkDiff(cap, SEED_DECISIONS);
  assert.equal(r.verdict, 'conflict');
  assert.equal(r.conflicts[0].evidence[0].line, 7);
});

test('round 4 diff probes', () => {
  const chained = `--- a/api.ts\n+++ b/api.ts\n@@ -1 +1 @@\n-app.route('/v1/customers').get(handler);\n+app.route('/v1/customers').post(handler);\n`;
  assert.equal(checkDiff(chained, SEED_DECISIONS).verdict, 'conflict');
  const debug = `--- a/c.ts\n+++ b/c.ts\n@@ -1,3 +1,3 @@\n const payload = JSON.stringify(cart);\n-const debug = false;\n+const debug = true;\n localStorage.setItem('cart', payload);\n`;
  assert.notEqual(checkDiff(debug, SEED_DECISIONS).verdict, 'conflict');
  const nextLineCue = `--- a/c.ts\n+++ b/c.ts\n@@ -1 +1,3 @@\n+localStorage.setItem('cart', JSON.stringify(cart));\n+backend.sendMetrics();\n`;
  assert.equal(checkDiff(nextLineCue, SEED_DECISIONS).verdict, 'conflict');
  const multiline = `--- a/r.ts\n+++ b/r.ts\n@@ -1,4 +1,1 @@\n-router.get(\n-  '/v1/customers',\n-  handler);\n export default router;\n`;
  assert.equal(checkDiff(multiline, SEED_DECISIONS).verdict, 'conflict');
});

test('round 5 diff probes', () => {
  const camel = `--- a/l.ts\n+++ b/l.ts\n@@ -1,3 +1,3 @@\n logger.info(\n-  customerId,\n+  customerEmail,\n );\n`;
  assert.equal(checkDiff(camel, SEED_DECISIONS).verdict, 'conflict');
  const v1path = `--- a/r.ts\n+++ b/r.ts\n@@ -1,3 +1,3 @@\n router.get(\n-  '/v1/customers',\n+  '/v2/customers',\n   handler);\n`;
  assert.equal(checkDiff(v1path, SEED_DECISIONS).verdict, 'conflict');
  const reformat = `--- a/r.ts\n+++ b/r.ts\n@@ -1 +1,3 @@\n-router.get('/v1/customers', handler);\n+router.get(\n+  '/v1/customers',\n+  handler);\n`;
  assert.notEqual(checkDiff(reformat, SEED_DECISIONS).verdict, 'conflict');
  const comment = `--- a/c.ts\n+++ b/c.ts\n@@ -1 +1,2 @@\n+// localStorage.setItem('cart', JSON.stringify(cart));\n`;
  assert.notEqual(checkDiff(comment, SEED_DECISIONS).verdict, 'conflict');
});
