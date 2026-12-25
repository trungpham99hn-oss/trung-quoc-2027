import { initializeApp } from 'firebase/app';
import { doc, getFirestore, onSnapshot } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

const CLOUD_RUN_ORIGIN = 'https://trung-quoc-2027-478352870330.asia-south1.run.app';
const MEMBER_IDS = ['thanh', 'nghia', 'trung', 'trang', 'huy', 'huyen'];

function getApiBase() {
  const host = window.location.hostname;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.run.app') ||
    host.endsWith('.cloud.run')
  ) {
    return '';
  }
  return CLOUD_RUN_ORIGIN;
}

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: { userId: null },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
}

async function fetchSnapshotViaApi() {
  const res = await fetch(`${getApiBase()}/api/checklists`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

window.TripCloudSync = {
  async refreshAll() {
    return fetchSnapshotViaApi();
  },
  subscribeMemberChecklists(onData, onError) {
    const docsById = {};
    let loadedCount = 0;
    const seen = new Set();

    // Instant HTTP hydration in parallel with real-time Firestore listeners
    fetchSnapshotViaApi()
      .then((data) => {
        if (data && data.members && loadedCount < MEMBER_IDS.length) {
          onData(data.members);
        }
      })
      .catch(() => {
        // Real-time listeners will still deliver data
      });

    const unsubs = MEMBER_IDS.map((memberId) =>
      onSnapshot(
        doc(db, 'memberChecklists', memberId),
        (docSnap) => {
          docsById[memberId] = docSnap.exists() ? docSnap.data() : null;
          if (!seen.has(memberId)) {
            seen.add(memberId);
            loadedCount++;
          }
          if (loadedCount >= MEMBER_IDS.length) {
            onData({ ...docsById });
          }
        },
        (err) => {
          handleFirestoreError(err, 'get', `memberChecklists/${memberId}`);
          if (typeof onError === 'function') onError(err);
        }
      )
    );
    return () => unsubs.forEach((u) => u());
  },
  subscribeTicketChecklist(onData, onError) {
    let delivered = false;
    fetchSnapshotViaApi()
      .then((data) => {
        if (data && data.tickets && !delivered) {
          onData(data.tickets);
        }
      })
      .catch(() => {
        // Real-time listener will deliver data
      });

    return onSnapshot(
      doc(db, 'groupChecklists', 'tickets'),
      (snap) => {
        delivered = true;
        onData(snap.exists() ? snap.data() : null);
      },
      (err) => {
        handleFirestoreError(err, 'get', 'groupChecklists/tickets');
        if (typeof onError === 'function') onError(err);
      }
    );
  },
  async saveMemberChecklist(memberId, memberName, checked, customItems, updatedByName) {
    const res = await fetch(`${getApiBase()}/api/checklists/member/${encodeURIComponent(memberId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberName,
        checked,
        customItems,
        updatedByName: updatedByName || memberName,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    return res.json();
  },
  async saveTicketChecklist(checked, updatedByName) {
    const res = await fetch(`${getApiBase()}/api/checklists/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        checked,
        updatedByName: updatedByName || 'Thành viên đoàn',
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    return res.json();
  },
};
