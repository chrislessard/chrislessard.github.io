// Both expenses and the starting budget have an opaque revision per edit.
// Keeping the proposed revision across retries makes a lost response harmless.
// The original local-only list predates sync metadata. Keep its IDs whenever possible.
export function migrate(state, defaultBudget, formatDate) {
  const seen = new Set();
  for (const item of state.expenses) {
    if (typeof item.id !== 'string' || !item.id || item.id.includes('/') ||
        item.id === 'budget' || seen.has(item.id)) {
      item.id = crypto.randomUUID();
      delete item.version;
    }
    seen.add(item.id);
    if (!item.version && !item.changeId) {
      item.legacyKey = JSON.stringify([formatDate(item.createdAt), item.name, item.amountCents]);
      change(item);
    }
  }
  if (state.budgetCents !== defaultBudget && !state.budgetSync.version && !state.budgetSync.changeId) {
    change(state.budgetSync);
  }
  return state;
}

// Consume each CSV row once. A later edit or deletion belongs to the matched cloud ID.
export function matchImport(state, cloud) {
  const local = [...state.expenses, ...state.deletedIds];
  const existing = new Set(local.map(row => row.id));
  const candidates = new Map();
  for (const row of cloud.values()) {
    if (row.source !== 'budget-csv' || existing.has(row.id)) continue;
    const key = JSON.stringify([row.exportDate, row.name, row.amountCents]);
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push(row);
  }
  for (const item of local) {
    if (!item.legacyKey) continue;
    const match = candidates.get(item.legacyKey)?.pop();
    delete item.legacyKey;
    if (!match || cloud.has(item.id)) continue;
    item.id = match.id;
    item.version = match.version;
    if (item.pending) continue;
    const amount = item.amountCents;
    Object.assign(item, match);
    item.dirty = amount !== match.amountCents;
    item.amountCents = amount;
    if (!item.dirty) delete item.changeId;
  }
}

export function change(record) {
  record.dirty = true;
  record.changeId = crypto.randomUUID();
}

export function remove(state, item) {
  if (state.syncStarted !== false || state.lastSync || item.version || item.legacyKey) {
    state.deletedIds.push({ id: item.id, version: item.version, pending: item.changeId,
      name: item.name, legacyKey: item.legacyKey });
  }
  state.expenses = state.expenses.filter(row => row.id !== item.id);
}

export function records(state) {
  return [...state.expenses, { id: 'budget', amountCents: state.budgetCents, ...state.budgetSync }];
}

export function pendingCount(state) {
  return records(state).filter(row => row.dirty).length + state.deletedIds.length;
}

export function plan(state, cloud, resolve) {
  const writes = [];
  for (const row of records(state)) {
    if (!row.dirty) continue;
    const remote = cloud.get(row.id);
    if (remote?.version === row.changeId) continue;
    if (remote?.version !== row.version && !resolve(row, remote)) continue;
    const { dirty, changeId, ...data } = row;
    writes.push({ id: row.id, expected: remote?.version, data: { ...data, version: changeId } });
  }
  for (const deletion of state.deletedIds) {
    const remote = cloud.get(deletion.id);
    if (!remote) continue;
    if (remote.version !== deletion.version && remote.version !== deletion.pending &&
        !resolve(deletion, remote, true)) continue;
    writes.push({ id: deletion.id, expected: remote.version, data: null });
  }
  return writes;
}

// Rebase edits made while the request was in flight on the acknowledged version.
export function reconcile(sent, current, cloud) {
  const original = new Map(records(sent).map(row => [row.id, row]));
  const merged = new Map(cloud);
  function acknowledgedVersion(id) {
    const previous = original.get(id);
    const version = cloud.get(id)?.version;
    // A different remote revision still needs a conflict check on the next sync.
    return previous?.changeId === version ? version : previous?.version;
  }
  const sentDeletes = new Set(sent.deletedIds.map(row => row.id));
  const deletedIds = current.deletedIds.filter(row => !sentDeletes.has(row.id)).map(row => {
    merged.delete(row.id);
    return { ...row, version: acknowledgedVersion(row.id) };
  });
  for (const row of records(current)) {
    if (row.dirty && row.changeId !== original.get(row.id)?.changeId) {
      merged.set(row.id, { ...row, version: acknowledgedVersion(row.id) });
    }
  }
  const budget = merged.get('budget');
  merged.delete('budget');
  return {
    budgetCents: budget?.amountCents ?? current.budgetCents,
    budgetSync: budget ? { version: budget.version, dirty: !!budget.dirty, changeId: budget.changeId } : {},
    expenses: [...merged.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    deletedIds,
    lastSync: new Date().toISOString()
  };
}

export function categoryTotals(expenses) {
  const totals = new Map();
  for (const item of expenses) {
    const category = item.category || 'Uncategorized';
    totals.set(category, (totals.get(category) || 0) + item.amountCents);
  }
  return [...totals].sort((a, b) => b[1] - a[1]);
}
