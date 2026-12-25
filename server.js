const express = require('express');
const path = require('path');
const fs = require('fs');
const { initializeApp } = require('firebase-admin/app');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');

const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);

const adminApp = initializeApp({
  projectId: firebaseConfig.projectId,
});
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));

const ALLOWED_ORIGINS = new Set([
  'https://trungpham99hn-oss.github.io',
  'https://trung-quoc-2027-478352870330.asia-south1.run.app',
  'https://trung-quoc-2027-2fv47mos4q-el.a.run.app',
  'http://localhost:8080',
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

const MEMBER_NAMES = {
  thanh: 'Thanh',
  nghia: 'Nghĩa',
  trung: 'Trung',
  trang: 'Trang',
  huy: 'Huy',
  huyen: 'Huyền',
};
const VALID_TICKET_KEYS = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8']);

// Lightweight per-IP rate limiter for write endpoints (60 writes / minute)
const rateBuckets = new Map();
function checkRateLimit(req, res, next) {
  const ip = String(req.ip || 'unknown');
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > 60000) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(ip, bucket);
  }
  bucket.count++;
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now - v.start > 60000) rateBuckets.delete(k);
    }
  }
  if (bucket.count > 60) {
    return res.status(429).json({ error: 'Thao tác quá nhanh, vui lòng thử lại sau vài giây.' });
  }
  next();
}

function sanitizeCheckedMap(raw, maxEntries, allowedKeysSet) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= maxEntries) break;
    if (typeof k !== 'string' || k.length === 0 || k.length > 64) continue;
    if (allowedKeysSet && !allowedKeysSet.has(k)) continue;
    if (typeof v !== 'boolean') continue;
    out[k] = v;
    count++;
  }
  return out;
}

function sanitizeCustomItems(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const it of raw) {
    if (out.length >= 30) break;
    if (!it || typeof it.id !== 'string' || typeof it.text !== 'string') continue;
    const id = it.id.trim().slice(0, 40);
    const text = it.text.trim().slice(0, 120);
    if (!id || !text || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, text });
  }
  return out;
}

function sanitizeEditorName(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().slice(0, 40);
  return cleaned || fallback;
}

function serializeTimestamp(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  return null;
}

app.get('/healthz', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/checklists', async (_req, res) => {
  try {
    const memberIds = Object.keys(MEMBER_NAMES);
    const memberRefs = memberIds.map((id) => db.collection('memberChecklists').doc(id));
    const ticketRef = db.collection('groupChecklists').doc('tickets');
    const snaps = await db.getAll(...memberRefs, ticketRef);

    const members = {};
    memberIds.forEach((id, idx) => {
      const snap = snaps[idx];
      if (snap.exists) {
        const d = snap.data();
        members[id] = {
          memberName: d.memberName || MEMBER_NAMES[id],
          checked: d.checked || {},
          customItems: Array.isArray(d.customItems) ? d.customItems : [],
          updatedByName: d.updatedByName || MEMBER_NAMES[id],
          updatedAt: serializeTimestamp(d.updatedAt),
        };
      } else {
        members[id] = {
          memberName: MEMBER_NAMES[id],
          checked: {},
          customItems: [],
          updatedByName: '',
          updatedAt: null,
        };
      }
    });

    const ticketSnap = snaps[memberIds.length];
    const tickets = ticketSnap.exists
      ? {
          checked: ticketSnap.data().checked || {},
          updatedByName: ticketSnap.data().updatedByName || '',
          updatedAt: serializeTimestamp(ticketSnap.data().updatedAt),
        }
      : { checked: {}, updatedByName: '', updatedAt: null };

    res.status(200).json({ members, tickets });
  } catch (err) {
    console.error('GET /api/checklists error:', err);
    res.status(500).json({ error: 'Không tải được dữ liệu checklist.' });
  }
});

app.post('/api/checklists/member/:memberId', checkRateLimit, async (req, res) => {
  const memberId = String(req.params.memberId || '').toLowerCase();
  const canonicalName = MEMBER_NAMES[memberId];
  if (!canonicalName) {
    return res.status(400).json({ error: 'Thành viên không hợp lệ.' });
  }
  const checked = sanitizeCheckedMap(req.body?.checked, 60, null);
  const customItems = sanitizeCustomItems(req.body?.customItems);
  const updatedByName = sanitizeEditorName(req.body?.updatedByName, canonicalName);

  try {
    const docRef = db.collection('memberChecklists').doc(memberId);
    await docRef.set({
      memberName: canonicalName,
      checked,
      customItems,
      updatedByName,
      updatedAt: FieldValue.serverTimestamp(),
    });
    res.status(200).json({
      ok: true,
      memberId,
      memberName: canonicalName,
      updatedByName,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error(`POST /api/checklists/member/${memberId} error:`, err);
    res.status(500).json({ error: 'Không lưu được checklist thành viên.' });
  }
});

app.post('/api/checklists/tickets', checkRateLimit, async (req, res) => {
  const checked = sanitizeCheckedMap(req.body?.checked, 9, VALID_TICKET_KEYS);
  const updatedByName = sanitizeEditorName(req.body?.updatedByName, 'Thành viên đoàn');

  try {
    const docRef = db.collection('groupChecklists').doc('tickets');
    await docRef.set({
      checked,
      updatedByName,
      updatedAt: FieldValue.serverTimestamp(),
    });
    res.status(200).json({
      ok: true,
      updatedByName,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('POST /api/checklists/tickets error:', err);
    res.status(500).json({ error: 'Không lưu được checklist vé và xe.' });
  }
});

app.use('/images', express.static(path.join(__dirname, 'images'), {
  maxAge: '7d',
  immutable: true,
}));

app.get('/firebase-sync.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'firebase-sync.js'));
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/index.html', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
