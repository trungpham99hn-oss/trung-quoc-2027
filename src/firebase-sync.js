import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  collection,
  doc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const auth = getAuth(app);

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function getStandaloneUrl() {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

function isEmbeddedIframe() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

async function ensureSignedIn(onPopupFallback) {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return null;
  }
  if (auth.currentUser) {
    return auth.currentUser;
  }
  try {
    const result = await signInWithPopup(auth, new GoogleAuthProvider());
    return result.user;
  } catch (err) {
    const code = err?.code || '';
    if (
      isEmbeddedIframe() ||
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      if (typeof onPopupFallback === 'function') {
        onPopupFallback(getStandaloneUrl(), code);
      }
    }
    throw err;
  }
}

function getShortUserName(user) {
  if (!user) return '';
  if (user.displayName && user.displayName.trim()) {
    return user.displayName.trim().slice(0, 80);
  }
  if (user.email) {
    return user.email.split('@')[0].slice(0, 80);
  }
  return 'Thành viên';
}

function sanitizeCheckedMap(raw, maxEntries) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= maxEntries) break;
    if (typeof k === 'string' && k.length > 0 && k.length <= 64 && typeof v === 'boolean') {
      out[k] = v;
      count++;
    }
  }
  return out;
}

function sanitizeCustomItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((it) => it && typeof it.id === 'string' && typeof it.text === 'string')
    .slice(0, 30)
    .map((it) => ({
      id: it.id.slice(0, 40),
      text: it.text.trim().slice(0, 120),
    }))
    .filter((it) => it.id.length > 0 && it.text.length > 0);
}

window.TripCloudSync = {
  isEmbeddedIframe,
  getStandaloneUrl,
  getCurrentUser() {
    return auth.currentUser;
  },
  onAuthChange(cb) {
    return onAuthStateChanged(auth, (user) => cb(user));
  },
  async signIn(onPopupFallback) {
    return ensureSignedIn(onPopupFallback);
  },
  async signOutUser() {
    await signOut(auth);
  },
  subscribeMemberChecklists(onData, onError) {
    const memberIds = ['thanh', 'nghia', 'trung', 'trang', 'huy', 'huyen'];
    const docsById = {};
    let loadedCount = 0;
    const seen = new Set();
    const unsubs = memberIds.map((memberId) =>
      onSnapshot(
        doc(db, 'memberChecklists', memberId),
        (docSnap) => {
          docsById[memberId] = docSnap.exists() ? docSnap.data() : null;
          if (!seen.has(memberId)) {
            seen.add(memberId);
            loadedCount++;
          }
          if (loadedCount >= memberIds.length) {
            onData({ ...docsById });
          }
        },
        (err) => {
          if (typeof onError === 'function') onError(err);
          try {
            handleFirestoreError(err, OperationType.GET, `memberChecklists/${memberId}`);
          } catch {
            // Structured FirestoreErrorInfo already logged
          }
        }
      )
    );
    return () => unsubs.forEach((u) => u());
  },
  subscribeTicketChecklist(onData, onError) {
    const docRef = doc(db, 'groupChecklists', 'tickets');
    return onSnapshot(
      docRef,
      (snap) => {
        onData(snap.exists() ? snap.data() : null);
      },
      (err) => {
        if (typeof onError === 'function') onError(err);
        try {
          handleFirestoreError(err, OperationType.GET, 'groupChecklists/tickets');
        } catch {
          // Structured FirestoreErrorInfo already logged
        }
      }
    );
  },
  async saveMemberChecklist(memberId, memberName, checked, customItems, existingOwnerId, onPopupFallback) {
    const user = await ensureSignedIn(onPopupFallback);
    if (!user) return false;
    const path = `memberChecklists/${memberId}`;
    const payload = {
      ownerId: existingOwnerId || user.uid,
      memberName: String(memberName).slice(0, 20),
      checked: sanitizeCheckedMap(checked, 60),
      customItems: sanitizeCustomItems(customItems),
      updatedByUid: user.uid,
      updatedByName: getShortUserName(user),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'memberChecklists', memberId), payload);
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  },
  async saveTicketChecklist(checked, existingOwnerId, onPopupFallback) {
    const user = await ensureSignedIn(onPopupFallback);
    if (!user) return false;
    const path = 'groupChecklists/tickets';
    const payload = {
      ownerId: existingOwnerId || user.uid,
      checked: sanitizeCheckedMap(checked, 20),
      updatedByUid: user.uid,
      updatedByName: getShortUserName(user),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'groupChecklists', 'tickets'), payload);
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  },
};
