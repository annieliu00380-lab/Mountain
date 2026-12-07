// core.js：儲存、資料清理、山頭比對、GPX 解析、合併（不碰畫面）
const STORAGE_RECORDS_KEY = 'annies_mountain_climb_records_v1';
const STORAGE_TITLE_KEY = 'annies_mountain_journal_title_v1';
const DEFAULT_JOURNAL_TITLE = '安妮的爬山紀錄與台灣山頭點亮手札';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const PEAK_NAMES = new Set(TAIWAN_PEAKS.map((p) => p.name));

window.hikeRecords = []; // 含「已刪除」標記的紀錄，畫面一律用 visibleRecords()
let memoryRecordsFallback = [];
let lastSaveOk = true;
const photosDirty = new Set(); // 照片有變動、需要寫入 IndexedDB 的紀錄 id
let photosReady = false, photoIdbFailed = false;

// ---- 工具 ----
// 修正 1：用本地時間產生日期，避免台灣凌晨變成前一天
function localDateStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function num(v, d = 0) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function newId() { return `climb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`; }
function visibleRecords() { return (window.hikeRecords || []).filter((r) => !r.deleted); }

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  const t = (x) => (x * Math.PI) / 180, R = 6371;
  const dLat = t(lat2 - lat1), dLon = t(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(t(lat1)) * Math.cos(t(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ---- 山頭比對（修正 8、9、10）----
function peakResult(p) {
  return { matchedPeakName: p.name, category: p.category, peakElevation: p.elevation, peakCoord: { lat: p.lat, lon: p.lon, ele: p.elevation } };
}
function matchPeak(rawName, pts) {
  const name = String(rawName || '').trim();
  if (name) {
    const exact = TAIWAN_PEAKS.find((p) => p.name === name);
    if (exact) return peakResult(exact);
    if (name.length >= 2) {
      // 修正 8：至少 2 字；只有「唯一」候選才自動採用，避免「山」「大山」亂命中
      const cands = TAIWAN_PEAKS.filter((p) => p.name.split('／').some((n) => n.includes(name) || name.includes(n)) && p.name.split('／').some((n) => n.length >= 2));
      if (cands.length === 1) return peakResult(cands[0]);
    }
  }
  if (Array.isArray(pts) && pts.length) {
    // 修正 9：門檻縮為 1 公里（七星山與大屯山相距約 3.4 公里）
    let best = null, bestD = Infinity;
    for (const peak of TAIWAN_PEAKS) {
      for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 400))) {
        const d = haversineDistanceKm(pts[i].lat, pts[i].lon, peak.lat, peak.lon);
        if (d < bestD) { bestD = d; best = peak; }
      }
    }
    if (best && bestD <= 2.0) return peakResult(best);
  }
  return { matchedPeakName: name || '未命名山頭', category: null, peakElevation: null, peakCoord: null };
}

// ---- 資料清理（修正 11、12）----
function sanitizeRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const str = (v, n) => String(v ?? '').slice(0, n);
  const pts = (Array.isArray(r.points) ? r.points : [])
    .map((p) => ({ lat: Number(p?.lat), lon: Number(p?.lon), ele: p?.ele == null || !Number.isFinite(Number(p.ele)) ? null : Number(p.ele) }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
  const pc = r.peakCoord && Number.isFinite(Number(r.peakCoord.lat)) && Number.isFinite(Number(r.peakCoord.lon))
    ? { lat: Number(r.peakCoord.lat), lon: Number(r.peakCoord.lon), ele: r.peakCoord.ele == null ? null : num(r.peakCoord.ele, null) } : null;
  const rec = {
    id: ID_RE.test(String(r.id || '')) ? String(r.id) : newId(),
    mountainName: str(r.mountainName, 80),
    matchedPeakName: str(r.matchedPeakName, 80),
    category: str(r.category, 20),
    peakElevation: r.peakElevation == null ? null : num(r.peakElevation, null),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) ? r.date : localDateStr(),
    companions: str(r.companions, 200),
    notes: str(r.notes, 5000),
    distanceKm: num(r.distanceKm), elevationGainM: num(r.elevationGainM),
    photos: (Array.isArray(r.photos) ? r.photos : []).filter((u) => typeof u === 'string' && PHOTO_RE.test(u)).slice(0, 3),
    peakCoord: pc, points: pts.length > 800 ? pts.filter((_, i) => i % Math.ceil(pts.length / 800) === 0 || i === pts.length - 1) : pts,
    updatedAt: num(r.updatedAt, 0),
    deleted: r.deleted === true,
    peakLocked: r.peakLocked === true,
    photoSync: r.photoSync === true,
    myPeak: r.myPeak === true,
    litPeaks: Array.isArray(r.litPeaks) ? [...new Set(r.litPeaks.filter((n) => typeof n === 'string' && n).map((n) => n.slice(0, 80)))].slice(0, 40) : [],
  };
  if (!rec.mountainName && !rec.deleted) return null;
  // 修正 10：山頭只在這裡決定一次，之後畫面只讀 matchedPeakName
  if (!rec.matchedPeakName) {
    const m = matchPeak(rec.mountainName, rec.points);
    rec.matchedPeakName = m.matchedPeakName;
    if (!rec.category) rec.category = m.category || '中級山';
    if (!rec.peakCoord) rec.peakCoord = m.peakCoord;
  }
  // 舊紀錄重新比對一次（使用者手動指定過的不動）
  if (!rec.deleted && !rec.peakLocked && !PEAK_NAMES.has(rec.matchedPeakName)) {
    const m2 = matchPeak(rec.mountainName, rec.points);
    if (PEAK_NAMES.has(m2.matchedPeakName)) { rec.matchedPeakName = m2.matchedPeakName; rec.category = m2.category; rec.peakElevation = m2.peakElevation; rec.peakCoord = m2.peakCoord; }
  }
  // 舊紀錄：用已存軌跡重新分析走過哪些山頭（只採用海拔相符者）
  if (!rec.deleted && !Array.isArray(r.litPeaks) && !rec.peakLocked && rec.points.length > 1) rec.litPeaks = detectPeaks(rec.points).filter((d) => d.eleOk).map((d) => d.name);
  if (!rec.deleted && !rec.peakCoord && rec.points.length > 1) rec.peakCoord = farthestFromStart(rec.points);
  return rec;
}

// 修正 2：只計算存在於收錄清單的山頭
function getLitPeakNamesSet() {
  const s = new Set();
  for (const r of visibleRecords()) { if (PEAK_NAMES.has(r.matchedPeakName)) s.add(r.matchedPeakName); (r.litPeaks || []).forEach((n) => { if (PEAK_NAMES.has(n)) s.add(n); }); }
  return s;
}

// ---- 本機儲存（修正 4）----
function loadRecordsFromStorage() {
  let list = [];
  try {
    const raw = localStorage.getItem(STORAGE_RECORDS_KEY);
    list = raw ? JSON.parse(raw) : memoryRecordsFallback;
  } catch (e) { console.warn('讀取本機紀錄失敗', e); list = memoryRecordsFallback; }
  window.hikeRecords = (Array.isArray(list) ? list : []).map(sanitizeRecord).filter(Boolean);
  memoryRecordsFallback = [...window.hikeRecords];
}
// 回傳 true/false，由呼叫端決定要顯示成功或警告
function saveRecordsToStorage() {
  memoryRecordsFallback = [...window.hikeRecords];
  for (const id of photosDirty) { const r = window.hikeRecords.find((x) => x.id === id); idbPut(id, r && !r.deleted ? r.photos : []).then((ok) => { if (!ok) photoIdbFailed = true; }); }
  photosDirty.clear();
  const slim = photosReady && !photoIdbFailed; // 照片改存 IndexedDB，localStorage 只放精簡紀錄
  try {
    localStorage.setItem(STORAGE_RECORDS_KEY, JSON.stringify(slim ? window.hikeRecords.map((r) => ({ ...r, photos: [] })) : window.hikeRecords));
    lastSaveOk = true;
  } catch (e) { console.warn('寫入 localStorage 失敗', e); lastSaveOk = false; }
  return lastSaveOk;
}

// ---- 合併（修正 11：以 updatedAt 較新者為準；刪除用標記）----
function mergeRecordLists(localList, incomingList) {
  const map = new Map(localList.map((r) => [r.id, r]));
  let changed = 0;
  for (const raw of incomingList) {
    const inc = sanitizeRecord(raw);
    if (!inc) continue;
    const cur = map.get(inc.id);
    if (!cur) { map.set(inc.id, inc); if (inc.photos.length) photosDirty.add(inc.id); changed++; continue; }
    if (inc.updatedAt > cur.updatedAt) {
      map.set(inc.id, { ...inc, photos: inc.photoSync ? inc.photos : (inc.photos.length ? inc.photos : cur.photos) });
      if (inc.photoSync || inc.photos.length) photosDirty.add(inc.id);
      changed++;
    }
  }
  const merged = [...map.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.updatedAt - a.updatedAt);
  return { merged, changed };
}

// ---- GPX 解析（修正 6、7）----
function parseGpxXml(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('GPX XML 格式無法解析');
  let nodes = [...doc.getElementsByTagName('trkpt')];
  if (!nodes.length) nodes = [...doc.getElementsByTagName('rtept')];
  if (!nodes.length) nodes = [...doc.getElementsByTagName('wpt')];
  const all = [];
  for (const n of nodes) {
    const lat = parseFloat(n.getAttribute('lat')), lon = parseFloat(n.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const e = n.getElementsByTagName('ele')[0];
    const ele = e ? parseFloat(e.textContent) : NaN;
    all.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null });
  }
  if (!all.length) throw new Error('GPX 檔案中找不到有效的座標點');
  const tn = nodes[0].getElementsByTagName('time')[0] || doc.querySelector('metadata > time');
  const t0 = tn ? new Date(tn.textContent.trim()) : null;
  const startDate = t0 && !isNaN(t0) ? localDateStr(t0) : ''; // 出發時間轉成當地日期

  // 先用完整點位算統計，再抽樣供畫線與儲存
  let dist = 0, gain = 0, hi = null, lastEle = null;
  for (let i = 0; i < all.length; i++) {
    if (i) dist += haversineDistanceKm(all[i - 1].lat, all[i - 1].lon, all[i].lat, all[i].lon);
    const e = all[i].ele;
    if (e !== null) {
      if (lastEle !== null && e - lastEle >= 3) { gain += e - lastEle; lastEle = e; } // 3 公尺門檻，過濾雜訊
      else if (lastEle === null || e < lastEle) lastEle = e;
      if (!hi || e > hi.ele) hi = all[i];
    }
  }
  const step = all.length > 600 ? Math.ceil(all.length / 600) : 1;
  const points = all.filter((_, i) => i % step === 0 || i === all.length - 1)
    .map((p) => ({ lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), ele: p.ele === null ? null : Math.round(p.ele) }));
  const nm = doc.querySelector('trk > name') || doc.querySelector('metadata > name');
  return {
    suggestedName: nm?.textContent?.trim() || '',
    points, startDate, detected: detectPeaks(all), distanceKm: +dist.toFixed(2), elevationGainM: Math.round(gain),
    // 沒有海拔資料時，以離登山口最遠的點當山頭位置（估計值）
    peakCoord: hi ? { lat: hi.lat, lon: hi.lon, ele: hi.ele } : farthestFromStart(points),
  };
}

function farthestFromStart(pts) {
  if (!pts || pts.length < 2) return null;
  let best = pts[0], bd = -1;
  for (const p of pts) { const d = haversineDistanceKm(pts[0].lat, pts[0].lon, p.lat, p.lon); if (d > bd) { bd = d; best = p; } }
  return { lat: best.lat, lon: best.lon, ele: best.ele ?? null };
}
// 已點亮統計：收錄 + 自訂
function litSummary() {
  const names = new Set(visibleRecords().flatMap((r) => [r.matchedPeakName, ...(r.litPeaks || [])]).filter(Boolean));
  let c = 0; names.forEach((n) => { if (PEAK_NAMES.has(n)) c++; });
  return { total: names.size, collected: c, custom: names.size - c };
}

// ---- 照片本機儲存：IndexedDB ----
function idb() { return new Promise((res, rej) => { const q = indexedDB.open('hiking-photos-v1', 1); q.onupgradeneeded = () => q.result.createObjectStore('p', { keyPath: 'id' }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function idbGet(id) { try { const db = await idb(); return await new Promise((res) => { const r = db.transaction('p').objectStore('p').get(id); r.onsuccess = () => res(r.result?.photos || []); r.onerror = () => res([]); }); } catch (_) { return []; } }
async function idbPut(id, photos) { try { const db = await idb(); return await new Promise((res) => { const t = db.transaction('p', 'readwrite'); photos.length ? t.objectStore('p').put({ id, photos }) : t.objectStore('p').delete(id); t.oncomplete = () => res(true); t.onerror = () => res(false); }); } catch (_) { return false; } }

// ---- 軌跡走過哪些山頭：軌跡離山頭 ≤300 公尺；有海拔時，海拔差 ≤120 公尺才視為「相符」----
function detectPeaks(points, radiusKm = 0.3) {
  const out = [];
  for (const p of [...TAIWAN_PEAKS, ...myPeaks()]) {
    let best = Infinity, ele = null;
    for (const q of points) {
      if (Math.abs(q.lat - p.lat) > 0.01 || Math.abs(q.lon - p.lon) > 0.01) continue; // 粗篩，加快速度
      const d = haversineDistanceKm(q.lat, q.lon, p.lat, p.lon);
      if (d < best) { best = d; ele = q.ele; }
    }
    if (best <= radiusKm) out.push({ name: p.name, distM: Math.round(best * 1000), ele: ele == null ? null : Math.round(ele), eleOk: ele == null || !p.elevation || Math.abs(ele - p.elevation) <= 120 });
  }
  return out.sort((a, b) => a.distM - b.distM);
}

// 「我的山頭」：由紀錄中標記 myPeak 的最高點產生，隨紀錄一起同步
function myPeaks() {
  const m = new Map();
  for (const r of visibleRecords()) {
    if (r.myPeak && r.peakCoord && r.matchedPeakName && !PEAK_NAMES.has(r.matchedPeakName) && !m.has(r.matchedPeakName))
      m.set(r.matchedPeakName, { name: r.matchedPeakName, category: r.category || '中級山', elevation: Math.round(r.peakCoord.ele || 0), lat: r.peakCoord.lat, lon: r.peakCoord.lon });
  }
  return [...m.values()];
}
// 隱私：削掉軌跡頭尾各約 200 公尺
function trimTrack(pts, km = 0.2) {
  if (!pts || pts.length < 4) return pts || [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversineDistanceKm(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon));
  const tot = cum[cum.length - 1]; if (tot < km * 4) return pts;
  const out = pts.filter((_, i) => cum[i] >= km && cum[i] <= tot - km);
  return out.length > 1 ? out : pts;
}
