import { firebaseConfig } from './firebase-config.js';
import { categoryTotals, pendingCount, reconcile, matchImport } from './ledger.mjs';

export function renderInsights(expenses, format) {
  const chart = document.getElementById('categories');
  const totals = categoryTotals(expenses);
  const maximum = Math.max(1, ...totals.map(([, value]) => Math.abs(value)));
  chart.replaceChildren();
  if (!totals.length) chart.textContent = 'No expenses this period.';
  for (const [category, value] of totals) {
    const label = document.createElement('div');
    label.className = 'category-label';
    const amount = document.createElement('strong');
    amount.textContent = format(value);
    label.append(category, amount);
    const track = document.createElement('div');
    track.className = 'progress-track';
    const bar = document.createElement('div');
    bar.className = 'progress-fill';
    bar.style.width = Math.abs(value) / maximum * 100 + '%';
    track.append(bar);
    chart.append(label, track);
  }
}

export function setupSync(getState, apply, status, format) {
  const button = document.getElementById('sync-button');
  const message = document.getElementById('sync-status');
  const summary = document.getElementById('sync-summary');
  let cloud;
  let busy = false;

  function refresh() {
    const state = getState();
    const last = state.lastSync ? new Date(state.lastSync).toLocaleString() : 'Never';
    summary.textContent = 'Last sync · ' + last + '  ·  Pending changes ' + pendingCount(state);
    button.textContent = cloud && !cloud.signedIn() ? 'Sign in with Google and sync' : 'Sync';
  }

  function resolve(local, remote, deleting) {
    const title = local.name || 'Starting budget';
    const here = deleting ? 'Deleted' : format(local.amountCents);
    const there = remote ? format(remote.amountCents) : 'Deleted';
    return confirm([title + ' changed on both devices.', 'This device · ' + here,
      'Cloud · ' + there, 'OK keeps this device. Cancel uses the cloud version.'].join('\n'));
  }

  button.onclick = async () => {
    if (busy) return;
    if (!firebaseConfig) {
      status(message, 'Firebase setup is pending. Your entries are saved on this device.', true);
      return;
    }
    busy = true;
    button.disabled = true;
    try {
      if (!cloud) {
        status(message, 'Connecting…', false);
        const module = await import('./cloud.js');
        await module.ready;
        cloud = module;
        if (!cloud.signedIn()) {
          status(message, 'Tap below to sign in on this device.', false);
          return;
        }
      }
      // Keep the popup directly inside a user gesture on Safari.
      if (!cloud.signedIn()) await cloud.signIn();
      status(message, 'Syncing…', false);
      let sent;
      const result = await cloud.synchronize(null, resolve, records => {
        const current = structuredClone(getState());
        if (!current.syncStarted && !current.lastSync) {
          matchImport(current, records);
          current.syncStarted = true;
          apply(current);
        }
        sent = structuredClone(current);
        return sent;
      });
      apply(reconcile(sent, getState(), result));
      status(message, 'Sync complete.', false);
    } catch (error) {
      if (error.code === 'permission-denied') {
        await cloud.disconnect();
        status(message, 'Access denied. Check the Google account and Firestore rules.', true);
      } else if (error.code?.startsWith('auth/')) {
        status(message, 'Sign-in failed (' + error.code + '). Allow pop-ups and retry here.', true);
      } else {
        status(message, 'Sync incomplete. ' + error.message, true);
      }
    } finally {
      busy = false;
      button.disabled = false;
      refresh();
    }
  };
  return refresh;
}
