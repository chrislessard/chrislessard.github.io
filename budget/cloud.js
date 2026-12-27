import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js';
import { collection, doc, getDocs, getFirestore, runTransaction } from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-firestore-lite.js';
import { firebaseConfig } from './firebase-config.js';
import { plan } from './ledger.mjs';

const app = initializeApp(firebaseConfig, 'budget');
const auth = getAuth(app);
export const ready = auth.authStateReady();
export const signedIn = () => !!auth.currentUser;
export const signIn = () => signInWithPopup(auth, new GoogleAuthProvider());
export const disconnect = () => signOut(auth);

export async function synchronize(sent, resolve, prepare) {
  if (auth.currentUser?.uid !== '5wBSM2415WU7LxakRQvctkf6Lsk2') {
    await disconnect();
    throw new Error('Sync is reserved for the owner. You can continue using Budget on this device.');
  }
  const db = getFirestore(app);
  const path = collection(db, 'budget', auth.currentUser.uid, 'records');
  const snapshot = await getDocs(path);
  const cloud = new Map();
  for (const document of snapshot.docs) {
    const row = document.data();
    if (row.id !== document.id || !row.version || !Number.isSafeInteger(row.amountCents) ||
        (row.id !== 'budget' && (typeof row.name !== 'string' || !Number.isFinite(Date.parse(row.createdAt))))) {
      throw new Error('Invalid cloud record. Sync stopped before changing any data.');
    }
    cloud.set(row.id, row);
  }
  if (prepare) sent = prepare(cloud);
  const writes = plan(sent, cloud, resolve);
  if (writes.length) {
    await runTransaction(db, async transaction => {
      const refs = writes.map(write => doc(path, write.id));
      const latest = await Promise.all(refs.map(ref => transaction.get(ref)));
      for (const [index, write] of writes.entries()) {
        if (latest[index].data()?.version !== write.expected) {
          throw new Error('Another device updated this budget. Please sync again.');
        }
        if (write.data) transaction.set(refs[index], write.data);
        else transaction.delete(refs[index]);
      }
    });
    for (const write of writes) {
      if (write.data) cloud.set(write.id, write.data);
      else cloud.delete(write.id);
    }
  }
  return cloud;
}
