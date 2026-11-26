import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkText, searchDecisions } from '../src/domain/matcher.js';
import { tokenize, findPhrase, contentTokens } from '../src/domain/text.js';
import { SEED_DECISIONS } from '../src/domain/seed.js';

// Development set (used for tuning). A separate held-out set will be frozen before evaluation.
const CASES = [
  // [text, expected verdict, expected conflicting decision ids]
  ['Remember the cart between visits by saving it to localStorage', 'conflict', ['DEC-3']],
  ['Persist the JWT in local storage so users stay logged in', 'conflict', ['DEC-3']],
  ['Move session storage to server side', 'related', []],
  ['Remove localStorage usage from the checkout page', 'related', []],
  ['Add retry logic to payment webhook', 'conflict', ['DEC-6']], // require-rule: retries on payments must state idempotency
  ['Retry the charge up to 3 times when the processor times out', 'conflict', ['DEC-6']],
  ['Retry the charge with an idempotency key when the processor times out', 'related', []],
  ['Store refund audit events in a new MongoDB collection', 'conflict', ['DEC-1']],
  ['Add a Redis cache in front of the product catalogue', 'clear', []],
  ['Checkout service should call the card processor API directly to cut latency', 'conflict', ['DEC-2']],
  ['Rename field amount_cents in v1 /charges response to amount', 'conflict', ['DEC-4']],
  ['Add amount field to /v2 charges response', 'related', []], // additive v2 change: related to the API policy, not a conflict
  ['Log the customer email on failed payments for debugging', 'conflict', ['DEC-5']],
  ['Log a masked customer email on failed payments', 'related', []],
  ['Mobile app: poll order status every 2 seconds until paid', 'conflict', ['DEC-8']],
  ['Build the merchant onboarding wizard in Vue', 'conflict', ['DEC-9']],
  ['Update the copy on the pricing page', 'clear', []],
  ['Upgrade checkout library to latest minor version', 'clear', []],
];

for (const [text, verdict, ids] of CASES) {
  test(`${verdict}: ${text}`, () => {
    const r = checkText(text, SEED_DECISIONS);
    assert.equal(r.verdict, verdict, JSON.stringify({ conflicts: r.conflicts.map((c) => c.decision.id), related: r.related.map((c) => c.decision.id), compliant: r.compliant.map((c) => c.decision.id) }));
    assert.deepEqual(r.conflicts.map((c) => c.decision.id).sort(), ids.sort());
  });
}

test('superseded decision is not reported as a conflict, the active successor is', () => {
  const r = checkText('poll order status every 5 seconds', SEED_DECISIONS);
  assert.deepEqual(r.conflicts.map((c) => c.decision.id), ['DEC-8']);
  assert.ok(r.related.some((x) => x.decision.id === 'DEC-7' && /superseded by DEC-8/.test(x.note)));
});

test('evidence quotes the original text', () => {
  const text = 'We will keep the cart in localStorage for guests.';
  const r = checkText(text, SEED_DECISIONS);
  const ev = r.conflicts[0].evidence[0];
  assert.ok(ev.quote.match.includes('localStorage'));
  assert.ok(text.includes(ev.quote.before.trim()));
});

test('path scope: DEC-2 only applies to services/** and web/**', () => {
  const text = 'Use the processor SDK to charge the card';
  assert.equal(checkText(text, SEED_DECISIONS, { paths: ['tools/scripts/backfill.js'] }).conflicts.length, 0);
  assert.equal(checkText(text, SEED_DECISIONS, { paths: ['services/checkout/pay.ts'] }).conflicts[0].decision.id, 'DEC-2');
});

test('camelCase and stemming', () => {
  const c = contentTokens(tokenize('saving sessionStorage values'));
  assert.equal(findPhrase(c, 'session storage').length, 1);
});

test('search finds decisions by topic and id', () => {
  assert.equal(searchDecisions('what did we decide about browser storage for sessions?', SEED_DECISIONS)[0].decision.id, 'DEC-3');
  assert.equal(searchDecisions('DEC-4', SEED_DECISIONS)[0].decision.id, 'DEC-4');
  assert.equal(searchDecisions('which database should new services use', SEED_DECISIONS)[0].decision.id, 'DEC-1');
});

// Regressions found by the first held-out run (b6db8c4): word splitting, -ly stemming, negation window.
test('camelCase-split words still match single-word triggers (CouchDB, NoSQL)', () => {
  assert.equal(checkText('Use CouchDB for receipts', SEED_DECISIONS).conflicts[0]?.decision.id, 'DEC-1');
  assert.equal(checkText('Pick a NoSQL store for reviews', SEED_DECISIONS).conflicts[0]?.decision.id, 'DEC-1');
});

test('adverbs stem to their adjective (blindly -> blind)', () => {
  assert.equal(checkText('Blindly retry the request on timeout', SEED_DECISIONS).conflicts[0]?.decision.id, 'DEC-6');
});

test('negation a few words before the trigger counts as compliance', () => {
  assert.equal(checkText('Stop storing the JWT in local storage', SEED_DECISIONS).conflicts.length, 0);
});

test('the same words matched by two spellings of a trigger are quoted once', () => {
  const r = checkText('Save the cart to localStorage on every change', SEED_DECISIONS);
  assert.equal(r.conflicts[0].evidence.length, 1);
});

test('paired rule: a term from each group, close together; one word cannot fill both groups', () => {
  assert.equal(checkText('Store the theme preference in localStorage', SEED_DECISIONS).conflicts.length, 0);
  assert.equal(checkText('Store the session token in sessionStorage', SEED_DECISIONS).conflicts[0]?.decision.id, 'DEC-3');
  assert.equal(checkText('Use sessionStorage for the selected tab', SEED_DECISIONS).conflicts.length, 0);
});

test('a negator inside a paired match counts as compliance', () => {
  assert.equal(checkText('Keep guest carts on the server and drop the old localStorage fallback', SEED_DECISIONS).conflicts.length, 0);
});

// Regressions from external review round 1.
test('innocent look-alikes are not conflicts', () => {
  for (const t of ['log in with email', 'rename the v1 branch', 'Delete v1 feature flag from the config', 'Use Vue devtools to debug', 'Poll the orders microservice health endpoint in the CI script']) {
    assert.equal(checkText(t, SEED_DECISIONS).conflicts.length, 0, t);
  }
});

test('negation does not leak across sentences, and contractions negate', () => {
  assert.equal(checkText('We will not do that. Store the jwt in localStorage', SEED_DECISIONS).verdict, 'conflict');
  assert.equal(checkText("don't store the jwt in localStorage", SEED_DECISIONS).conflicts.length, 0);
  assert.equal(checkText('MongoDB is banned; use Postgres instead', SEED_DECISIONS).conflicts.length, 0);
});

test('long input stays fast and is capped', () => {
  const t0 = Date.now();
  const r = checkText('Store the jwt in localStorage. '.repeat(5000), SEED_DECISIONS);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(r.truncated, true);
  assert.ok(r.conflicts[0].evidence.length <= 5);
});

test('search by id is exact (DEC-10 is not DEC-1)', () => {
  const ds = [...SEED_DECISIONS, { ...SEED_DECISIONS[0], id: 'DEC-10', title: 'Ten' }];
  assert.equal(searchDecisions('DEC-10', ds)[0].decision.id, 'DEC-10');
});

test('prefer rules never produce a conflict', () => {
  const ds = [{ ...SEED_DECISIONS[8], ruleKind: 'prefer' }];
  assert.equal(checkText('Build the wizard in Vue', ds).verdict, 'related');
});

// Review round 2 (QA probes): cues and negators that were too easy to fool.
const verdictOf = (text) => {
  const r = checkText(text, SEED_DECISIONS);
  return { verdict: r.verdict, ids: r.conflicts.map((c) => c.decision.id) };
};

test('a negated or distant compliance cue does not excuse a violation', () => {
  assert.deepEqual(verdictOf('Retry the charge without an idempotency key').ids, ['DEC-6']);
  assert.deepEqual(verdictOf('Keep the JWT in localStorage. Later we can move to a server side session.').ids, ['DEC-3']);
});

test('negator words only negate in the right shape', () => {
  assert.deepEqual(verdictOf('Use localStorage instead of cookies for the session token').ids, ['DEC-3']);
  assert.deepEqual(verdictOf('Migrate the cart from the server to IndexedDB for offline support').ids, ['DEC-3']);
  assert.deepEqual(verdictOf('Not sure yet, but store the cart in localStorage').ids, ['DEC-3']);
  assert.deepEqual(verdictOf('No-brainer: save the JWT in localStorage').ids, ['DEC-3']);
  // still negations
  assert.equal(verdictOf('Replace localStorage with server-side sessions for the cart').verdict, 'related');
  assert.equal(verdictOf('Migrate away from MongoDB for refund events').ids.includes('DEC-1'), false);
});

test('camelCase cues and dotted identifiers', () => {
  assert.equal(verdictOf('Move the JWT out of localStorage into an httpOnly cookie').ids.includes('DEC-3'), false);
  assert.equal(verdictOf("Don't use window.localStorage for the cart").ids.includes('DEC-3'), false);
});

test('a summary line is explained by the first line of its description', () => {
  assert.equal(verdictOf('Make webhook retries safe\nRetry the charge with an idempotency key so replays never double charge.').verdict, 'related');
  // but not by a later sentence
  assert.deepEqual(verdictOf('Keep the JWT in localStorage. Later we can move to a server side session.').ids, ['DEC-3']);
});

test('every demo work item gives its expected verdict (what new users see first)', async () => {
  const { DEMO_WORK_ITEMS } = await import('../src/domain/demo-content.js');
  for (const w of DEMO_WORK_ITEMS) assert.equal(checkText(`${w.summary}\n${w.description}`, SEED_DECISIONS).verdict, w.expect, w.ref);
});

test('retiring the forbidden thing complies; "deprecated" as an adjective does not', () => {
  assert.equal(verdictOf('Migrate audit data from MongoDB to Postgres and decommission MongoDB').ids.includes('DEC-1'), false);
  assert.equal(verdictOf('Retire the Vue admin app and rebuild it in React').ids.includes('DEC-9'), false);
  assert.deepEqual(verdictOf('Retire the old cart service and keep the cart in localStorage').ids, ['DEC-3']);
  assert.deepEqual(verdictOf('Drop the deprecated currency field from the v1 refunds response').ids, ['DEC-4']);
});

test('a spelling-variant cue only excuses the word it overlaps', () => {
  assert.deepEqual(verdictOf('Log the customer email when login fails').ids, ['DEC-5']);
  assert.equal(verdictOf('Let customers log in with email and a one-time code').ids.includes('DEC-5'), false);
});

test('a violation done in addition to the compliant way is still a conflict', () => {
  assert.deepEqual(verdictOf('Save the cart to localStorage as a fallback to the server-side cart API').ids, ['DEC-3']);
  assert.deepEqual(verdictOf('Use the server-side cart API and also cache the cart in localStorage').ids, ['DEC-3']);
  assert.equal(verdictOf('Retry the charge with an idempotency key and also log the attempt').ids.includes('DEC-6'), false);
  assert.equal(verdictOf('Add a Redis cache in front of the settings queries; Postgres stays the source of truth.').ids.includes('DEC-1'), false);
});

test('pairs stay in one sentence; cues stay in one clause', () => {
  assert.deepEqual(verdictOf('Log the raw email, then redact the password.').ids, ['DEC-5']);
  assert.equal(verdictOf('Cache theme preferences in localStorage. Email the QA team.').verdict === 'conflict', false);
  assert.equal(verdictOf('Log a masked customer email on failed payments').ids.includes('DEC-5'), false);
});

test('negation and pairs are bound to one clause; a comma ends a trailing "not"', () => {
  assert.deepEqual(verdictOf('Log the customer email, not the password.').ids, ['DEC-5']);
  assert.deepEqual(verdictOf('Do not change Postgres, but add MongoDB for receipts.').ids, ['DEC-1']);
  assert.equal(verdictOf('Cache theme preferences in localStorage, then email the QA team.').verdict === 'conflict', false);
  assert.equal(verdictOf('localStorage is not allowed for the cart').verdict === 'conflict', false);
});

test('"and" scopes cues and negation but not pairs; commas close or continue a negation', () => {
  assert.deepEqual(verdictOf('Log the customer email and redact the password.').ids, ['DEC-5']);
  assert.deepEqual(verdictOf('setInterval every 5 seconds and hit GET /orders/{id} until shipped').ids, ['DEC-8']);
  assert.deepEqual(verdictOf('Do not change Postgres, add MongoDB for receipts.').ids, ['DEC-1']);
  assert.deepEqual(verdictOf('No, store the cart in localStorage').ids, ['DEC-3']);
  assert.equal(verdictOf('Do not, under any circumstances, store the JWT in localStorage').verdict === 'conflict', false);
});

test('round 5 prose probes', () => {
  assert.deepEqual(verdictOf('Log email and not passwords.').ids, ['DEC-5']);
  assert.deepEqual(verdictOf('Keep the JWT in localStorage until the backend is ready.').ids, ['DEC-3']);
});

test('"applies to" topics give a reminder, explicit violations a conflict', () => {
  const rule = [{ id: 'DEC-90', title: 'Set lock_timeout', statement: 'Migrations set lock_timeout of at most two seconds.', ruleKind: 'require', status: 'active',
    triggers: ['without|skip|no|disable + lock timeout|lock_timeout'], topics: ['migration|schema change|alter table|index + table|column'], exceptions: [] }];
  const reminder = checkText('Add a migration that renames a column on the documents table', rule);
  assert.equal(reminder.verdict, 'related');
  assert.equal(reminder.related[0].reminder, true);
  assert.equal(checkText('Run the schema change without a lock timeout on the documents table', rule).verdict, 'conflict');
});
