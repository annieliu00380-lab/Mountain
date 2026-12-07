// sync.js：Firebase Google 登入 + Firestore 同步（ES Module，需用 <script type="module" src="sync.js"> 載入）
// 照片只留本機，不上傳；其餘紀錄上傳到 users/{uid}/hikes/{id}
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, onSnapshot,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyDdm02ERZYqg8-AD1qRiOgba4zQnwpkb30',
  authDomain: 'moutain-b3527.firebaseapp.com',
  projectId: 'moutain-b3527',
  storageBucket: 'moutain-b3527.firebasestorage.app',
  messagingSenderId: '3387035123',
  appId: '1:3387035123:web:207acb82c386fbc9685686',
};

const MAX_DOC_BYTES = 900 * 1024; // Firestore 單筆上限約 1 MB
const state = { user: null, unsub: null, cloudById: new Map() };
const emit = (fn, ...args) => { try { if (typeof window[fn] === 'function') window[fn](...args); } catch (e) { console.error(e); } };

function isInAppBrowser() {
  return /Line\/|FBAN|FBAV|Instagram|MicroMessenger|; wv\)/i.test(navigator.userAgent);
}

// 上傳前：去掉照片、控制大小
function toCloudDoc(rec) {
  let d = { ...rec }; // 照片已是小縮圖，一併上傳
  const size = (x) => new Blob([JSON.stringify(x)]).size;
  if (size(d) > MAX_DOC_BYTES && Array.isArray(d.points) && d.points.length > 400) {
    const step = Math.ceil(d.points.length / 400);
    d = { ...d, points: d.points.filter((_, i) => i % step === 0 || i === d.points.length - 1) };
  }
  if (size(d) > MAX_DOC_BYTES) d = { ...d, photos: [] };
  if (size(d) > MAX_DOC_BYTES) d = { ...d, points: [] };
  return d;
}

let app, auth, db;
try {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  console.error('Firebase 初始化失敗', e);
  emit('onCloudStatus', '雲端同步無法啟用，目前使用本機模式');
}

function hikesCol(uid) { return collection(db, 'users', uid, 'hikes'); }

function startListening(user) {
  stopListening();
  state.unsub = onSnapshot(
    hikesCol(user.uid),
    { includeMetadataChanges: true }, // 沒有這個，伺服器確認連線時不會通知，狀態會一直卡在「離線」
    (snap) => {
      const list = [];
      state.cloudById.clear();
      snap.forEach((d) => { const data = d.data(); list.push(data); state.cloudById.set(d.id, data); });
      emit('onCloudRecords', list); // app.js 會與本機合併並重畫
      emit('onCloudStatus', snap.metadata.fromCache ? (navigator.onLine ? '已登入，正在連線雲端…' : '已登入（離線，恢復連線後會自動同步）') : `已同步（雲端 ${list.filter((d) => !d.deleted).length} 筆）`);
    },
    (err) => {
      console.error('Firestore 監聽失敗', err);
      emit('onCloudStatus', '同步失敗：請確認安全規則已發布、網域已授權');
    }
  );
}
function stopListening() { if (state.unsub) { state.unsub(); state.unsub = null; } state.cloudById.clear(); }

// 把本機較新或雲端沒有的紀錄推上去
async function pushRecords(list) {
  if (!state.user || !db) return 0;
  let n = 0;
  for (const rec of list) {
    const cloud = state.cloudById.get(rec.id);
    if (cloud && Number(cloud.updatedAt || 0) >= Number(rec.updatedAt || 0)) continue;
    try { await setDoc(doc(db, 'users', state.user.uid, 'hikes', rec.id), toCloudDoc(rec)); n++; }
    catch (e) { console.error('上傳失敗', rec.id, e); emit('onCloudStatus', '部分紀錄上傳失敗，稍後會再試'); }
  }
  return n;
}

async function signInGoogle() {
  if (!auth) throw new Error('雲端同步尚未就緒');
  if (isInAppBrowser()) throw new Error('INAPP');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) {
      await signInWithRedirect(auth, provider);
    } else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      throw e;
    }
  }
}

async function signOutUser() { if (auth) await signOut(auth); }

if (auth) {
  getRedirectResult(auth).catch((e) => console.warn('redirect 登入結果', e));
  onAuthStateChanged(auth, (user) => {
    state.user = user || null;
    emit('onCloudAuth', user ? { uid: user.uid, name: user.displayName || '', email: user.email || '' } : null);
    if (user) { emit('onCloudStatus', '已登入，同步中…'); startListening(user); }
    else { stopListening(); emit('onCloudStatus', '未登入（僅本機儲存）'); }
  });
}

window.cloudSync = {
  available: !!auth,
  isInAppBrowser,
  isSignedIn: () => !!state.user,
  signIn: signInGoogle,
  signOut: signOutUser,
  pushRecords, // app.js 在儲存、刪除、合併後呼叫
};
window.dispatchEvent(new Event('cloudsync-ready'));
