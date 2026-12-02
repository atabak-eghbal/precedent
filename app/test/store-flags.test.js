// Flag storage on an in-memory stand-in for Forge KVS.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
const kvs = {
  get: async (k) => (data.has(k) ? structuredClone(data.get(k)) : undefined),
  set: async (k, v) => void data.set(k, structuredClone(v)),
  delete: async (k) => void data.delete(k),
  query() {
    let prefix = '';
    const q = {
      where: (_field, p) => ((prefix = p), q),
      limit: () => q,
      cursor: () => q,
      getMany: async () => ({ results: [...data.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, value: structuredClone(data.get(key)) })) }),
    };
    return q;
  },
};
mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions: { beginsWith: (p) => p } } });
const { getFlags, updateFlags, decisionStats, clearFlags } = await import('../src/store.js');

beforeEach(() => data.clear());

test('concurrent checks of different work items keep every flag', async () => {
  await Promise.all(['PAY-1', 'PAY-2', 'PAY-3', 'PAY-4'].map((k) => updateFlags(k, ['DEC-3'], ['DEC-1', 'DEC-3'])));
  assert.deepEqual((await getFlags('DEC-3')).sort(), ['PAY-1', 'PAY-2', 'PAY-3', 'PAY-4']);
  assert.deepEqual(await getFlags('DEC-1'), []);
});

test('a clean re-check removes only that work item', async () => {
  await updateFlags('PAY-1', ['DEC-3'], ['DEC-3']);
  await updateFlags('PAY-2', ['DEC-3'], ['DEC-3']);
  assert.deepEqual(await updateFlags('PAY-1', [], ['DEC-3']), ['DEC-3']);
  assert.deepEqual(await updateFlags('PAY-1', [], ['DEC-3']), []);
  assert.deepEqual(await getFlags('DEC-3'), ['PAY-2']);
});

test('DEC-1 flags do not include DEC-10 flags', async () => {
  await updateFlags('PAY-1', ['DEC-10'], ['DEC-1', 'DEC-10']);
  assert.deepEqual(await getFlags('DEC-1'), []);
  assert.deepEqual(await getFlags('DEC-10'), ['PAY-1']);
});

test('legacy flag arrays migrate to per-item keys, newest first', async () => {
  data.set('flags:DEC-3', ['PAY-9', 'PAY-8']);
  assert.equal((await decisionStats())['DEC-3'].open, 2);
  assert.deepEqual(await getFlags('DEC-3'), ['PAY-9', 'PAY-8']);
  assert.equal(data.has('flags:DEC-3'), false);
  await updateFlags('PAY-8', [], ['DEC-3']);
  assert.deepEqual(await getFlags('DEC-3'), ['PAY-9']);
  assert.equal((await decisionStats())['DEC-3'].open, 1);
});

test('clearFlags removes legacy and per-item flags', async () => {
  data.set('flags:DEC-2', ['PAY-5']);
  await updateFlags('PAY-1', ['DEC-3'], ['DEC-3']);
  await clearFlags();
  assert.deepEqual([...data.keys()].filter((k) => k.startsWith('flag')), []);
});
