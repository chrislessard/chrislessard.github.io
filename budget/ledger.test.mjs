import test from 'node:test';
import assert from 'node:assert/strict';
import { change, remove, pendingCount, plan, reconcile, categoryTotals } from './ledger.mjs';

function empty() {
  return { expenses: [], deletedIds: [], budgetCents: 200000, budgetSync: {} };
}

function add(state, amountCents = 500) {
  const item = { id: crypto.randomUUID(), amountCents, name: 'Coffee', createdAt: new Date().toISOString() };
  change(item);
  state.expenses.push(item);
  return item;
}

function commit(sent, cloud, resolve = () => assert.fail('Unexpected conflict')) {
  for (const { id, data } of plan(sent, cloud, resolve)) {
    if (data) cloud.set(id, data);
    else cloud.delete(id);
  }
}

test('two devices merge independent additions and repeated sync is a no-op', () => {
  const cloud = new Map();
  const phone = empty();
  const laptop = empty();
  add(phone);
  add(laptop);
  commit(phone, cloud);
  commit(laptop, cloud);
  const result = reconcile(phone, phone, cloud);
  assert.equal(result.expenses.length, 2);
  assert.equal(pendingCount(result), 0);
  assert.deepEqual(plan(result, cloud), []);
});

test('lost upload acknowledgement, retry and deletion', () => {
  const state = empty();
  const item = add(state);
  const cloud = new Map();
  commit(state, cloud);
  assert.equal(pendingCount(state), 1);
  assert.deepEqual(plan(state, cloud), []);
  remove(state, item);
  commit(state, cloud);
  assert.equal(cloud.size, 0);
  assert.equal(pendingCount(reconcile(state, state, cloud)), 0);
});

test('edits and deletions during an upload stay pending', () => {
  const state = empty();
  const a = add(state);
  const b = add(state);
  const sent = structuredClone(state);
  const cloud = new Map();
  commit(sent, cloud);
  a.amountCents = 725;
  change(a);
  remove(state, b);
  const result = reconcile(sent, state, cloud);
  assert.equal(pendingCount(result), 2);
  commit(result, cloud);
  assert.equal(cloud.size, 1);
  assert.equal(cloud.get(a.id).amountCents, 725);
});

test('a clean device accepts agent corrections, categorization and deletes', () => {
  const state = empty();
  const item = add(state);
  const cloud = new Map();
  commit(state, cloud);
  const clean = reconcile(state, state, cloud);
  cloud.set(item.id, { ...cloud.get(item.id), category: 'Cafe', amountCents: 614, version: 'agent' });
  assert.deepEqual(categoryTotals(reconcile(clean, clean, cloud).expenses), [['Cafe', 614]]);
  cloud.clear();
  assert.deepEqual(reconcile(clean, clean, cloud).expenses, []);
});

test('same-record conflicts allow either local or cloud choice', () => {
  const state = empty();
  const item = add(state);
  const cloud = new Map();
  commit(state, cloud);
  const clean = structuredClone(reconcile(state, state, cloud));
  clean.expenses[0].amountCents = 455;
  change(clean.expenses[0]);
  cloud.set(item.id, { ...cloud.get(item.id), version: 'other', amountCents: 600 });
  assert.deepEqual(plan(clean, cloud, () => false), []);
  assert.equal(reconcile(clean, clean, cloud).expenses[0].amountCents, 600);
  commit(clean, cloud, () => true);
  assert.equal(cloud.get(item.id).amountCents, 455);
});

test('starting budget is shared and reimbursements reduce category totals', () => {
  const state = empty();
  state.budgetCents = 90000;
  change(state.budgetSync);
  add(state, 900).category = 'Meals';
  add(state, -300).category = 'Meals';
  const cloud = new Map();
  commit(state, cloud);
  const copy = reconcile(empty(), empty(), cloud);
  assert.equal(copy.budgetCents, 90000);
  assert.deepEqual(categoryTotals(copy.expenses), [['Meals', 600]]);
});

test('a remote change during a local edit still requires conflict resolution', () => {
  const cloud = new Map();
  const first = empty();
  const item = add(first);
  commit(first, cloud);
  const sent = reconcile(first, first, cloud);
  const current = structuredClone(sent);
  current.expenses[0].amountCents = 700;
  change(current.expenses[0]);
  cloud.set(item.id, { ...cloud.get(item.id), amountCents: 800, version: 'remote' });
  const next = reconcile(sent, current, cloud);
  assert.deepEqual(plan(next, cloud, () => false), []);
  assert.equal(plan(next, cloud, () => true).length, 1);
});
