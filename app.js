// app.js：畫面邏輯（地圖、山頭列表、紀念冊、表單、備份、同步代碼、登入按鈕）
// 需先載入 data.js、core.js
// 「清除本機資料」會在重新載入時，於其他程式開始前先清掉本機紀錄與照片（雲端資料不動）
try {
  if (localStorage.getItem('__wipe__') === '1') {
    Object.keys(localStorage).forEach((k) => { if (k.startsWith('annies_')) localStorage.removeItem(k); });
    indexedDB.deleteDatabase('hiking-photos-v1'); localStorage.removeItem('__wipe__');
  }
} catch (_) {}
let dateTouched = false, draftGpx = null, draftPhotos = [], showUnlit = false, peakFilter = 'all';
let map = null, peakLayer = null, trackLayer = null, pendingDeleteId = null;
const recLayers = new Map();
const $ = (id) => document.getElementById(id);

// ---------- 提示訊息（改為堆疊，警告不會被成功訊息蓋掉）----------
function showToast(msg, type = 'info') {
  const box = $('toastContainer'); if (!box) return;
  const colors = { success: 'bg-forest text-white border-forestDark', warning: 'bg-amber-600 text-white border-amber-700', error: 'bg-red-600 text-white border-red-700', info: 'bg-ink text-white border-stone-700' };
  const t = document.createElement('div');
  t.className = `toast-enter px-4 py-3 rounded-2xl border shadow-lg text-xs sm:text-sm font-medium ${colors[type] || colors.info}`;
  t.textContent = msg;
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), type === 'warning' || type === 'error' ? 6500 : 3600);
}

// ---------- 手札抬頭 ----------
function loadJournalTitle() {
  let t = DEFAULT_JOURNAL_TITLE;
  try { t = (localStorage.getItem(STORAGE_TITLE_KEY) || '').trim() || t; } catch (_) {}
  applyTitle(t);
}
function applyTitle(t) { const s = (t || '').trim() || DEFAULT_JOURNAL_TITLE; document.title = s; const h = $('journalTitleHeading'); if (h) h.textContent = s; }
function editJournalTitle() { const i = $('journalTitleInput'); $('journalTitleEditorRow').classList.replace('hidden', 'flex'); i.value = $('journalTitleHeading').textContent.trim(); i.focus(); i.select(); }
function cancelEditJournalTitle() { $('journalTitleEditorRow').classList.replace('flex', 'hidden'); }
function handleJournalTitleKeydown(e) { if (e.key === 'Enter') { e.preventDefault(); saveJournalTitle(); } else if (e.key === 'Escape') cancelEditJournalTitle(); }
function saveJournalTitle() {
  const t = ($('journalTitleInput').value || '').trim() || DEFAULT_JOURNAL_TITLE;
  try { localStorage.setItem(STORAGE_TITLE_KEY, t); } catch (_) {}
  applyTitle(t); cancelEditJournalTitle(); showToast(`已更新手札抬頭為「${t}」`, 'success');
}

// ---------- 儲存與雲端 ----------
function pushCloud() { if (window.cloudSync?.isSignedIn()) window.cloudSync.pushRecords(window.hikeRecords); }
function persist(okMsg) {
  const ok = saveRecordsToStorage();
  const n = visibleRecords().length;
  $('localSaveStatusHint').textContent = ok ? `💾 ${okMsg || `已存至本機（共 ${n} 筆）`}` : '💾 本機空間受限，已暫存於目前分頁，請匯出備份';
  $('statStorageStatus').textContent = ok ? `本機已儲存 ${n} 筆` : '本機空間受限，建議匯出備份';
  if (!ok) showToast(window.cloudSync?.isSignedIn() ? '本機空間不足，但已登入，紀錄會上傳雲端備份，不影響資料安全' : '本機儲存空間已滿或受限，這筆紀錄尚未寫入本機，請先匯出備份', 'warning');
  pushCloud();
  return ok;
}
window.onCloudRecords = (list) => {
  const { merged, changed } = mergeRecordLists(window.hikeRecords, list);
  if (changed) { window.hikeRecords = merged; saveRecordsToStorage(); renderAll(); }
  pushCloud();
};
window.onCloudStatus = (t) => { const e = $('cloudStatus'); if (e) e.textContent = t; };
window.onCloudAuth = (u) => {
  const b = $('authBtn'), l = $('authLabel');
  if (b) b.textContent = u ? '🚪 登出' : '🔐 Google 登入同步';
  if (l) l.textContent = u ? `已登入：${u.name || u.email}` : '未登入（僅本機儲存）';
  if (u) pushCloud();
};
async function toggleAuth() {
  if (!window.cloudSync?.available) return showToast('雲端同步尚未就緒，請確認網路後重新整理', 'warning');
  try {
    if (window.cloudSync.isSignedIn()) { await window.cloudSync.signOut(); showToast('已登出，本機紀錄仍保留', 'info'); }
    else await window.cloudSync.signIn();
  } catch (e) {
    if (e.message === 'INAPP') showToast('此瀏覽器無法使用 Google 登入，請改用 Safari 或 Chrome 開啟本頁', 'warning');
    else showToast(`登入失敗：${e.code || e.message}`, 'error');
  }
}

// ---------- GPX 與照片 ----------
function handleGpxFileChange(ev) {
  const f = ev.target.files?.[0]; if (!f) return;
  const r = new FileReader();
  r.onload = (e) => {
    try {
      const p = parseGpxXml(String(e.target.result || ''));
      draftGpx = p; $('clearGpxBtn').classList.remove('hidden');
      $('gpxSummaryBox').innerHTML = `已載入 <strong class="text-forest">${escapeHtml(f.name)}</strong>（${p.points.length} 點、約 <strong>${p.distanceKm} km</strong>、總爬升 <strong>${p.elevationGainM} m</strong>）`;
      const n = $('mountainNameInput'), ok = p.detected.filter((d) => d.eleOk).map((d) => d.name);
      if (!n.value.trim()) n.value = ok.length ? ok.join('、') : (p.suggestedName || '');
      let box = $('detectedPeaksBox'); if (!box) { box = document.createElement('div'); box.id = 'detectedPeaksBox'; box.className = 'text-xs space-y-1 pt-1'; $('gpxSummaryBox').after(box); }
      box.innerHTML = p.detected.length
        ? '<div class="font-semibold text-forest">偵測到軌跡經過（請確認要點亮的山頭）：</div>' + p.detected.map((d) => `<label class="flex items-center gap-2"><input type="checkbox" value="${escapeHtml(d.name)}" ${d.eleOk ? 'checked' : ''} /><span>${escapeHtml(d.name)}　距離約 ${d.distM} m${d.ele === null ? '（無海拔，請確認）' : d.eleOk ? '' : `（軌跡海拔 ${d.ele} m 與山頭不符）`}</span></label>`).join('')
        : '<div class="text-muted">軌跡附近沒有偵測到收錄山頭，將以山岳名稱／最遠點當自訂山頭。</div>';
      box.insertAdjacentHTML('beforeend', '<label class="flex items-center gap-2 pt-1"><input id="trimChk" type="checkbox" checked /><span>🔒 隱私：儲存時削掉軌跡頭尾各約 200 公尺（統計與偵測仍用完整軌跡）</span></label><label class="flex items-center gap-2"><input id="myPeakChk" type="checkbox" /><span>⭐ 把軌跡最高點存成「我的山頭」（以山岳名稱命名，之後的 GPX 會自動偵測）</span></label>');
      const di = $('hikeDateInput'); let dmsg = '';
      if (p.startDate && !dateTouched) { di.value = p.startDate; dmsg = `，日期已帶入 ${p.startDate}`; }
      showToast(`已解析 GPX 軌跡：${p.distanceKm} 公里${dmsg}`, 'success');
    } catch (err) { showToast(`GPX 匯入失敗：${err.message}`, 'error'); }
  };
  r.readAsText(f);
}
function clearDraftGpx() { const b = $('detectedPeaksBox'); if (b) b.innerHTML = ''; draftGpx = null; $('gpxFileInput').value = ''; $('clearGpxBtn').classList.add('hidden'); $('gpxSummaryBox').textContent = '尚未匯入 GPX 軌跡；若不匯入也可直接填寫山岳名稱點亮山頭。'; }
function compressImage(file, maxW = 480, q = 0.6) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const s = img.width > maxW ? maxW / img.width : 1, c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
        const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); // 透明 PNG 填白底
        x.drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', q));
      };
      img.onerror = () => rej(new Error('無法讀取圖片')); img.src = String(e.target.result || '');
    };
    r.onerror = () => rej(new Error('讀取照片失敗')); r.readAsDataURL(file);
  });
}
async function handlePhotoFilesChange(ev) {
  const files = [...(ev.target.files || [])].slice(0, 3); if (!files.length) return;
  try {
    draftPhotos = []; for (const f of files) draftPhotos.push({ name: f.name, url: await compressImage(f) });
    renderDraftPhotos(); $('clearPhotosBtn').classList.remove('hidden'); showToast(`已準備 ${draftPhotos.length} 張縮圖照片（登入後會同步）`, 'success');
  } catch (e) { showToast('照片處理失敗，請換一張圖片再試', 'error'); }
}
function renderDraftPhotos() {
  $('draftPhotosPreview').innerHTML = draftPhotos.map((p) => `<div class="relative aspect-square rounded-xl overflow-hidden border border-borderTone bg-warmBg"><img src="${p.url}" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover" /></div>`).join('');
}
function clearDraftPhotos() { draftPhotos = []; $('photoFileInput').value = ''; $('clearPhotosBtn').classList.add('hidden'); renderDraftPhotos(); }
function resetClimbForm() { $('climbRecordForm').reset(); $('hikeDateInput').value = localDateStr(); dateTouched = false; clearDraftGpx(); clearDraftPhotos(); }

function handleClimbFormSubmit() {
  try {
    const name = $('mountainNameInput').value.trim();
    if (!name) { showToast('請先填寫「山岳名稱」再按儲存', 'warning'); return $('mountainNameInput').focus(); }
    const m = matchPeak(name, draftGpx?.points || []);
    const lp = [...new Set([...document.querySelectorAll('#detectedPeaksBox input:checked')].map((i) => i.value).concat(PEAK_NAMES.has(m.matchedPeakName) ? [m.matchedPeakName] : []))];
    const P0 = !PEAK_NAMES.has(m.matchedPeakName) && lp.length ? TAIWAN_PEAKS.find((x) => x.name === lp[0]) : null;
    const trimOn = !!draftGpx && !!document.getElementById('trimChk')?.checked;
    const myPk = !!draftGpx && !!document.getElementById('myPeakChk')?.checked && !PEAK_NAMES.has(name) && !!draftGpx.peakCoord;
    const lat = Number($('manualLatInput').value), lon = Number($('manualLonInput').value);
    const okManual = $('manualLatInput').value !== '' && $('manualLonInput').value !== '' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    const peakCoord = (P0 ? { lat: P0.lat, lon: P0.lon, ele: P0.elevation } : null) || m.peakCoord || draftGpx?.peakCoord || (okManual ? { lat, lon, ele: null } : null);
    const rec = sanitizeRecord({
      id: newId(), mountainName: name, litPeaks: lp, matchedPeakName: P0 ? P0.name : m.matchedPeakName,
      category: P0 ? P0.category : (m.category || $('mountainCategorySelect').value),
      peakElevation: m.peakElevation ?? draftGpx?.peakCoord?.ele ?? null,
      date: $('hikeDateInput').value || localDateStr(), companions: $('companionsInput').value.trim(), notes: $('notesInput').value.trim(),
      distanceKm: draftGpx?.distanceKm || 0, elevationGainM: draftGpx?.elevationGainM || 0,
      photos: draftPhotos.map((p) => p.url), peakCoord, points: trimOn ? trimTrack(draftGpx.points) : (draftGpx?.points || []), myPeak: myPk, photoSync: true, updatedAt: Date.now(),
    });
    photosDirty.add(rec.id); window.hikeRecords.unshift(rec);
    const ok = persist(`已儲存「${name}」至本機（共 ${visibleRecords().length} 筆）`);
    renderAll(); resetClimbForm(); focusRecord(rec.id, true);
    const kind = PEAK_NAMES.has(rec.matchedPeakName) ? `比對到收錄山頭：${rec.matchedPeakName}` : '自訂山頭';
    if (ok) showToast(`已儲存並點亮「${name}」（${kind}）！`, 'success');
  } catch (e) { showToast(`儲存失敗：${e.message || '請檢查欄位內容'}`, 'error'); }
}

// ---------- 刪除（頁面內確認，不用 confirm()）----------
function askDelete(id) {
  const r = window.hikeRecords.find((x) => x.id === id); if (!r) return;
  pendingDeleteId = id; $('confirmDeleteText').textContent = `確定要刪除「${r.mountainName}」（${r.date}）嗎？登入同步時其他裝置也會一併刪除。`;
  $('confirmDeleteModal').classList.replace('hidden', 'flex');
}
function closeDeleteModal() { pendingDeleteId = null; $('confirmDeleteModal').classList.replace('flex', 'hidden'); }
function confirmDelete() {
  const r = window.hikeRecords.find((x) => x.id === pendingDeleteId); if (!r) return closeDeleteModal();
  Object.assign(r, { deleted: true, updatedAt: Date.now(), photos: [], points: [], notes: '' }); photosDirty.add(r.id); // 標記刪除，避免同步時復活
  closeDeleteModal(); persist(`已刪除紀錄（剩餘 ${visibleRecords().length} 筆）`); renderAll(); showToast(`已刪除「${r.mountainName}」`, 'info');
}

// ---------- 地圖 ----------
function worldPx(lat, lon, z) {
  const s = 256 * 2 ** z, sin = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * s, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s };
}
function localTaiwanLayer() {
  const poly = [[25.30, 121.65], [25.15, 121.95], [24.55, 121.85], [24.05, 121.63], [23.35, 121.45], [22.65, 121.02], [22.0, 120.85], [21.9, 120.73], [22.35, 120.6], [22.65, 120.25], [23.15, 120.08], [23.8, 120.18], [24.35, 120.53], [24.9, 120.98], [25.15, 121.42]];
  const ridge = [[24.45, 121.35], [24.14, 121.28], [23.47, 120.96], [22.62, 120.76]];
  const G = L.GridLayer.extend({
    createTile(c) {
      const t = document.createElement('canvas'), sz = this.getTileSize(); t.width = sz.x; t.height = sz.y;
      const x = t.getContext('2d'); x.fillStyle = '#E6F0EC'; x.fillRect(0, 0, sz.x, sz.y);
      x.strokeStyle = 'rgba(47,93,70,.12)'; x.strokeRect(.5, .5, sz.x - 1, sz.y - 1);
      if (c.z < 4) return t;
      const path = (pts) => pts.forEach(([la, lo], i) => { const p = worldPx(la, lo, c.z); const X = p.x - c.x * sz.x, Y = p.y - c.y * sz.y; i ? x.lineTo(X, Y) : x.moveTo(X, Y); });
      x.beginPath(); path(poly); x.closePath(); x.fillStyle = '#F3EFE4'; x.fill(); x.lineWidth = 2; x.strokeStyle = '#6A8E73'; x.stroke();
      x.beginPath(); path(ridge); x.strokeStyle = 'rgba(47,93,70,.35)'; x.setLineDash([5, 5]); x.lineWidth = 1.6; x.stroke(); x.setLineDash([]);
      return t;
    },
  });
  return new G({ opacity: 0.95 });
}
function initMap() {
  if (typeof L === 'undefined' || !$('taiwanMap')) return false;
  if (map) { map.invalidateSize(); return true; }
  map = L.map('taiwanMap', { center: [23.75, 120.96], zoom: 7, scrollWheelZoom: true });
  localTaiwanLayer().addTo(map);
  const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { subdomains: 'abc', maxZoom: 17, attribution: '&copy; OpenStreetMap, SRTM | &copy; OpenTopoMap (CC-BY-SA)' });
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' });
  let sw = false; topo.on('tileerror', () => { if (!sw) { sw = true; map.removeLayer(topo); osm.addTo(map); } });
  topo.addTo(map);
  L.control.layers({ '地形圖': topo, '街道圖': osm }, null, { position: 'topright' }).addTo(map);
  peakLayer = L.layerGroup().addTo(map); trackLayer = L.layerGroup().addTo(map);
  window.addEventListener('resize', () => setTimeout(() => map.invalidateSize(), 120));
  setTimeout(() => map.invalidateSize(), 150);
  return true;
}
const litIcon = (g, n) => L.divIcon({ className: '', html: `<div class="lit-peak-marker" title="${escapeHtml(n)}">${g}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] });
function renderMap() {
  if (!initMap()) return; // 地圖載入失敗時，其餘畫面不受影響
  peakLayer.clearLayers(); trackLayer.clearLayers(); recLayers.clear();
  const lit = getLitPeakNamesSet(), recs = visibleRecords(), shown = new Set();
  for (const p of TAIWAN_PEAKS) {
    const on = lit.has(p.name); if (!on && !showUnlit) continue;
    const icon = on ? litIcon('★', p.name) : L.divIcon({ className: '', html: '<div class="unlit-peak-marker">·</div>', iconSize: [18, 18], iconAnchor: [9, 9] });
    const mk = L.marker([p.lat, p.lon], { icon }).addTo(peakLayer);
    mk.bindPopup(`<div class="text-xs space-y-1 min-w-[150px]"><div class="font-bold text-sm text-gray-900">${escapeHtml(p.name)}</div><div class="text-gray-600">${escapeHtml(p.category)} · 海拔 ${num(p.elevation)}m</div><div class="font-semibold ${on ? 'text-amber-600' : 'text-gray-500'}">${on ? '★ 已點亮山頭' : '○ 尚未點亮'}</div></div>`);
    if (on) recs.filter((r) => r.matchedPeakName === p.name || r.litPeaks.includes(p.name)).forEach((r) => recLayers.set(r.id, [mk]));
  }
  for (const r of recs) {
    const ls = recLayers.get(r.id) || [];
    if (r.points.length > 1) {
      const pl = L.polyline(r.points.map((p) => [p.lat, p.lon]), { color: '#2F5D46', weight: 4, opacity: 0.85 }).addTo(trackLayer);
      pl.bindPopup(`<div class="text-xs space-y-1 min-w-[170px]"><div class="font-bold text-sm text-gray-900">${escapeHtml(r.mountainName)}</div><div class="text-gray-600">日期：${escapeHtml(r.date)}</div><div class="text-gray-700">里程：${num(r.distanceKm)} km · 爬升：${num(r.elevationGainM)} m</div></div>`);
      ls.push(pl);
    }
    // 只有不在收錄清單的自訂山頭才另畫 ⛰，且同名只畫一次（避免與星號重疊）
    if (r.peakCoord && !PEAK_NAMES.has(r.matchedPeakName) && !shown.has(r.matchedPeakName)) {
      shown.add(r.matchedPeakName);
      const mk = L.marker([r.peakCoord.lat, r.peakCoord.lon], { icon: litIcon('⛰', r.mountainName) }).addTo(peakLayer);
      mk.bindPopup(`<div class="text-xs space-y-1 min-w-[170px]"><div class="font-bold text-sm text-gray-900">${escapeHtml(r.mountainName)}</div><div class="text-amber-700 font-medium">${escapeHtml(r.category)} · ${escapeHtml(r.date)}</div>${r.companions ? `<div class="text-gray-600">夥伴：${escapeHtml(r.companions)}</div>` : ''}${r.notes ? `<div class="text-gray-700 pt-1 border-t border-gray-200">${escapeHtml(r.notes)}</div>` : ''}</div>`);
      ls.unshift(mk);
    }
    if (ls.length) recLayers.set(r.id, ls);
  }
}
function renderChips() {
  const lit = getLitPeakNamesSet();
  $('peakChipsContainer').innerHTML = TAIWAN_PEAKS.filter((p) => peakFilter === 'all' || (peakFilter === 'lit') === lit.has(p.name)).map((p) => {
    const on = lit.has(p.name);
    return `<button type="button" data-lat="${p.lat}" data-lon="${p.lon}" data-name="${escapeHtml(p.name)}" class="px-3 py-1.5 rounded-xl text-xs font-medium border transition flex items-center gap-1.5 ${on ? 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100' : 'bg-warmBg/70 text-muted border-borderTone hover:bg-stone-200/60'}"><span>${on ? '★' : '○'}</span><span>${escapeHtml(p.name)}</span><span class="text-[10px] opacity-75">${p.elevation}m</span></button>`;
  }).join('');
}
function setPeakFilter(f) {
  peakFilter = f;
  document.querySelectorAll('.peak-filter-btn').forEach((b) => { b.className = `peak-filter-btn px-2.5 py-1 rounded-lg text-xs font-medium ${b.dataset.peakFilter === f ? 'bg-forest text-white' : 'bg-warmBg text-muted hover:text-ink'}`; });
  renderChips();
}
function toggleAllPeaksLayer() { showUnlit = !showUnlit; $('toggleUnlitPeaksBtn').textContent = showUnlit ? '隱藏未點亮山頭' : '顯示未點亮山頭'; renderMap(); }
function resetMapCamera() { if (initMap()) { map.setView([23.75, 120.96], 7); $('selectedMapFocusLabel').textContent = '目前檢視：全台灣'; } }
function focusPeak(lat, lon, name) { if (initMap()) { map.setView([lat, lon], 12, { animate: true }); $('selectedMapFocusLabel').textContent = `目前定位：${name}`; } }
function focusRecord(id, open) {
  if (!initMap()) return;
  const r = window.hikeRecords.find((x) => x.id === id); if (!r) return;
  if (r.points.length > 1) map.fitBounds(L.latLngBounds(r.points.map((p) => [p.lat, p.lon])), { padding: [36, 36] });
  else if (r.peakCoord) map.setView([r.peakCoord.lat, r.peakCoord.lon], 12, { animate: true });
  const ls = recLayers.get(id); if (open && ls?.[0]?.openPopup) ls[0].openPopup();
  $('selectedMapFocusLabel').textContent = `目前定位：${r.mountainName}`;
}

// ---------- 統計與紀念冊 ----------
function renderStats() {
  const rs = visibleRecords(), total = TAIWAN_PEAKS.length, s = litSummary();
  $('statLitPeaks').textContent = s.total; $('statTotalPeaks').textContent = `座（收錄 ${s.collected}/${total}、自訂 ${s.custom}）`;
  $('statLitProgressBar').style.width = `${Math.round((s.collected / total) * 100)}%`;
  $('statTotalHikes').textContent = rs.length; $('journalCountBadge').textContent = rs.length;
  $('statTotalDistance').textContent = rs.reduce((s, r) => s + num(r.distanceKm), 0).toFixed(1);
  $('statTotalElevation').textContent = Math.round(rs.reduce((s, r) => s + num(r.elevationGainM), 0));
  $('statStorageStatus').textContent = lastSaveOk ? `本機已儲存 ${rs.length} 筆` : '本機空間受限，建議匯出備份';
}
function renderJournal() {
  const kw = ($('journalSearchInput').value || '').trim().toLowerCase();
  const rs = visibleRecords().filter((r) => !kw || `${r.mountainName} ${r.category} ${r.companions} ${r.notes} ${r.date}`.toLowerCase().includes(kw));
  if (!rs.length) { $('journalCardsContainer').innerHTML = '<div class="col-span-full bg-white rounded-3xl p-8 border border-borderTone text-center space-y-2"><div class="text-3xl">🥾</div><div class="text-sm font-semibold text-ink">目前沒有符合的爬山紀念紀錄</div><p class="text-xs text-muted">你可以切換到「山頭地圖與軌跡」新增紀錄，或使用上方「還原備份」匯入既有 JSON 檔。</p></div>'; return; }
  $('journalCardsContainer').innerHTML = rs.map((r) => `
    <article class="bg-white rounded-3xl p-5 border border-borderTone shadow-card flex flex-col justify-between gap-4">
      <div class="space-y-2.5">
        <div class="flex items-start justify-between gap-2"><div><span class="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-forest border border-emerald-200">${escapeHtml(r.category || '登山紀錄')}</span><h3 class="text-lg font-bold text-ink mt-1">${escapeHtml(r.mountainName)}</h3>${r.litPeaks.length ? `<div class="text-xs text-amber-700 mt-0.5">⭐ 點亮：${escapeHtml(r.litPeaks.join('、'))}</div>` : ''}</div><span class="text-xs text-muted shrink-0">${escapeHtml(r.date)}</span></div>
        <div class="flex flex-wrap gap-3 text-xs text-muted">${r.companions ? `<span>👥 ${escapeHtml(r.companions)}</span>` : ''}${r.distanceKm ? `<span>📏 ${num(r.distanceKm)} km</span>` : ''}${r.elevationGainM ? `<span>📈 +${num(r.elevationGainM)} m</span>` : ''}</div>
        ${r.notes ? `<p class="text-xs sm:text-sm text-ink/90 bg-warmBg/70 p-3 rounded-2xl leading-relaxed whitespace-pre-line">${escapeHtml(r.notes)}</p>` : ''}
        ${r.photos.length ? `<div class="grid grid-cols-3 gap-2 mt-3">${r.photos.map((u) => `<div class="aspect-square rounded-xl overflow-hidden border border-borderTone bg-warmBg"><img src="${escapeHtml(u)}" alt="${escapeHtml(r.mountainName)}" data-zoom="1" class="w-full h-full object-cover cursor-zoom-in" /></div>`).join('')}</div>` : ''}
      </div>
      <div class="pt-3 border-t border-borderTone flex flex-wrap items-center justify-between gap-2">
        <button type="button" data-action="map" data-id="${escapeHtml(r.id)}" class="px-3 py-1.5 rounded-xl bg-forest/10 hover:bg-forest/20 text-forest text-xs font-semibold transition">🗺️ 在地圖查看</button>
        <button type="button" data-action="edit" data-id="${escapeHtml(r.id)}" class="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-semibold transition">✏️ 編輯</button>
        <select data-action="assign" data-id="${escapeHtml(r.id)}" class="max-w-[9rem] px-2 py-1.5 rounded-xl border border-borderTone bg-warmBg text-xs text-muted"><option value="">指定山頭…</option>${TAIWAN_PEAKS.map((p) => `<option value="${escapeHtml(p.name)}"${p.name === r.matchedPeakName ? ' selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}</select>
        <button type="button" data-action="delete" data-id="${escapeHtml(r.id)}" class="px-3 py-1.5 rounded-xl text-xs font-medium text-red-600 hover:bg-red-50 transition">刪除</button>
      </div>
    </article>`).join('');
}
function renderAll() { renderStats(); renderChips(); renderJournal(); renderMap(); }
function renderJournalCards() { renderJournal(); }

function switchViewTab(tab) {
  const j = tab === 'journal', on = 'px-4 py-2 rounded-xl text-sm font-semibold bg-forest text-white transition', off = 'px-4 py-2 rounded-xl text-sm font-semibold text-muted hover:text-ink transition';
  $('mapViewSection').classList.toggle('hidden', j); $('journalViewSection').classList.toggle('hidden', !j);
  $('tabBtnJournal').className = j ? on : off; $('tabBtnMap').className = j ? off : on;
  if (j) renderJournal(); else setTimeout(() => { if (initMap()) map.invalidateSize(); }, 50);
}

// ---------- 備份與同步代碼 ----------
function exportBackupJson() {
  try {
    const blob = new Blob([JSON.stringify({ app: 'annies-mountain-climb-journal', version: 2, exportedAt: new Date().toISOString(), records: window.hikeRecords }, null, 2)], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `安妮爬山紀錄備份-${localDateStr()}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast('已匯出 JSON 備份檔，可存至 Google 雲端硬碟或 iCloud 雲碟', 'success');
  } catch (e) { showToast('匯出備份失敗，請稍後再試', 'error'); }
}
function mergeIncoming(list) {
  const { merged, changed } = mergeRecordLists(window.hikeRecords, list);
  window.hikeRecords = merged; persist(`已合併更新至本機（共 ${visibleRecords().length} 筆）`); renderAll(); return changed;
}
function handleImportBackupFile(ev) {
  const f = ev.target.files?.[0]; ev.target.value = ''; if (!f) return;
  const r = new FileReader();
  r.onload = (e) => {
    try {
      const p = JSON.parse(String(e.target.result || '').trim()), list = Array.isArray(p) ? p : p?.records;
      if (!Array.isArray(list)) throw new Error('找不到有效的爬山紀錄陣列');
      showToast(`已還原並合併 ${mergeIncoming(list)} 筆紀錄（較舊的內容不會覆蓋較新的）`, 'success');
    } catch (err) { showToast(`還原失敗：${err.message || '請確認是正確的 JSON 備份檔'}`, 'error'); }
  };
  r.readAsText(f);
}
// ---------- 初始化與事件 ----------
window.addEventListener('DOMContentLoaded', () => {
  try {
    loadJournalTitle();
    $('taiwanPeaksDatalist').innerHTML = TAIWAN_PEAKS.map((p) => `<option value="${escapeHtml(p.name)}"></option>`).join('');
    $('hikeDateInput').value = localDateStr();
    $('hikeDateInput').addEventListener('input', () => { dateTouched = true; });
    $('peakChipsContainer').addEventListener('click', (e) => { const b = e.target.closest('button[data-lat]'); if (b) focusPeak(+b.dataset.lat, +b.dataset.lon, b.dataset.name); });
    $('journalCardsContainer').addEventListener('click', (e) => {
      const z = e.target.closest('img[data-zoom]'); if (z) return zoomPhoto(z.src);
      const b = e.target.closest('button[data-action]'); if (!b) return;
      if (b.dataset.action === 'edit') openEdit(b.dataset.id);
      else if (b.dataset.action === 'delete') askDelete(b.dataset.id);
      else { switchViewTab('map'); setTimeout(() => focusRecord(b.dataset.id, true), 120); }
    });
    $('journalCardsContainer').addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-action="assign"]'); if (!sel) return;
      const r = window.hikeRecords.find((x) => x.id === sel.dataset.id); if (!r) return;
      const p = TAIWAN_PEAKS.find((x) => x.name === sel.value);
      if (p) Object.assign(r, { matchedPeakName: p.name, category: p.category, peakElevation: p.elevation, peakCoord: { lat: p.lat, lon: p.lon, ele: p.elevation }, peakLocked: true, litPeaks: [p.name] });
      else { const m = matchPeak(r.mountainName, r.points); Object.assign(r, { matchedPeakName: m.matchedPeakName, peakLocked: false }); }
      r.updatedAt = Date.now(); persist(`已更新「${r.mountainName}」的山頭`); renderAll();
    });
    $('editPhotoPreview').addEventListener('click', (e) => { const b = e.target.closest('button[data-rm]'); if (b) { editPhotos.splice(+b.dataset.rm, 1); renderEditPhotos(); } });
    loadRecordsFromStorage(); renderAll(); hydratePhotos().then(() => persist()); $('localSaveStatusHint').textContent = '💾 尚未儲存新變更（紀錄存於此裝置瀏覽器，登入後可跨裝置同步）';
  } catch (e) { console.error('初始化失敗', e); showToast('網頁初始化發生錯誤，請重新整理頁面', 'error'); }
});

// ---------- 照片搬家（localStorage → IndexedDB，並縮成小圖）----------
function shrinkDataUrl(url, maxW = 480, q = 0.6) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const s = img.width > maxW ? maxW / img.width : 1, c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL('image/jpeg', q));
    };
    img.onerror = () => res(url); img.src = url;
  });
}
async function hydratePhotos() {
  for (const r of window.hikeRecords) {
    if (r.deleted) continue;
    if (r.photos.length) { // 舊版把照片存在 localStorage：縮小後先寫進 IndexedDB，成功才瘦身
      r.photos = await Promise.all(r.photos.map((u) => shrinkDataUrl(u)));
      if (await idbPut(r.id, r.photos)) { r.updatedAt = Date.now(); r.photoSync = true; } else photoIdbFailed = true;
    } else r.photos = await idbGet(r.id);
  }
  photosReady = true; renderAll();
}

// ---------- 編輯紀錄 ----------
let editId = null, editPhotos = [];
function renderEditPhotos() {
  $('editPhotoPreview').innerHTML = editPhotos.map((u, i) => `<div class="relative aspect-square rounded-xl overflow-hidden border border-borderTone bg-warmBg"><img src="${escapeHtml(u)}" alt="" class="w-full h-full object-cover" /><button type="button" data-rm="${i}" class="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white text-xs">✕</button></div>`).join('');
}
function openEdit(id) {
  const r = window.hikeRecords.find((x) => x.id === id); if (!r) return;
  editId = id; editPhotos = [...r.photos];
  $('editName').value = r.mountainName; $('editDate').value = r.date; $('editCategory').value = r.category || '中級山';
  $('editCompanions').value = r.companions; $('editNotes').value = r.notes;
  $('editPeak').innerHTML = '<option value="">自動比對 / 自訂山頭</option>' + TAIWAN_PEAKS.map((p) => `<option value="${escapeHtml(p.name)}"${r.peakLocked && p.name === r.matchedPeakName ? ' selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
  renderEditPhotos(); $('editModal').classList.replace('hidden', 'flex');
}
function closeEdit() { editId = null; $('editModal').classList.replace('flex', 'hidden'); }
async function editAddPhotos(ev) {
  const fs = [...(ev.target.files || [])].slice(0, 3 - editPhotos.length); ev.target.value = '';
  try { for (const f of fs) editPhotos.push(await compressImage(f)); renderEditPhotos(); } catch (_) { showToast('照片處理失敗，請換一張再試', 'error'); }
}
function saveEdit() {
  const r = window.hikeRecords.find((x) => x.id === editId); if (!r) return closeEdit();
  const name = $('editName').value.trim(); if (!name) return showToast('山岳名稱不可空白', 'warning');
  Object.assign(r, { mountainName: name, date: $('editDate').value || r.date, category: $('editCategory').value, companions: $('editCompanions').value.trim(), notes: $('editNotes').value.trim(), photos: editPhotos.slice(0, 3), photoSync: true });
  const p = TAIWAN_PEAKS.find((x) => x.name === $('editPeak').value);
  if (p) Object.assign(r, { matchedPeakName: p.name, category: p.category, peakElevation: p.elevation, peakCoord: { lat: p.lat, lon: p.lon, ele: p.elevation }, peakLocked: true, litPeaks: [p.name] });
  else { const m = matchPeak(name, r.points); Object.assign(r, { matchedPeakName: m.matchedPeakName, peakLocked: false }); if (m.category) r.category = m.category; if (m.peakCoord) r.peakCoord = m.peakCoord; }
  r.updatedAt = Date.now(); photosDirty.add(r.id);
  persist(`已更新「${name}」`); renderAll(); closeEdit(); showToast(`已儲存「${name}」的修改`, 'success');
}

// ---------- 照片放大、清除本機資料 ----------
function zoomPhoto(src) {
  const o = document.createElement('div');
  o.className = 'fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4 cursor-zoom-out';
  o.innerHTML = '<img alt="" class="max-w-full max-h-[90vh] rounded-2xl" />'; o.firstChild.src = src;
  o.onclick = () => o.remove(); document.body.appendChild(o);
}
function openClearLocal() { $('clearLocalModal').classList.replace('hidden', 'flex'); }
function closeClearLocal() { $('clearLocalModal').classList.replace('flex', 'hidden'); }
async function confirmClearLocal() {
  localStorage.setItem('__wipe__', '1');
  try { await window.cloudSync?.signOut(); } catch (_) {}
  location.reload();
}
