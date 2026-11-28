'use strict';
/* 이평선 밀집 스캐너 – 아이폰용 PWA (데이터: data/meta.json, data/stocks.json, data/c/{code}.json) */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const APP_VERSION = 'v2 · 주의종목';
const LS_F = 'mas.filters.v1', LS_W = 'mas.watch.v1', LS_SORT = 'mas.sort.v1', LS_RANGE = 'mas.range.v1';
const MA_COLORS = ['#f5c542', '#ff6b9a', '#4cc9f0', '#a08cff', '#7bd389', '#ff9f43', '#d0d0d0'];
const UP = '#ff4d5e', DOWN = '#3d8bff';
const UNIVERSE_KEYS = ['markets', 'exPref', 'exSpac', 'exEtf', 'exMgmt', 'minTv', 'minCap', 'exWarn', 'wvStages'];
const WAVE = {
  S: { name: 'S파동 하락', lv: 1, desc: '완전정배열 꼭지 후 5일선이 240일선 하향 이탈 · 60일선까지 단기 반등 가능' },
  S2: { name: 'S파동 반등', lv: 1, desc: '60일선 저항 구간 · S저점을 깨면 M파동 하락' },
  M: { name: 'M파동 하락', lv: 2, desc: '60일선 저항 후 S저점 이탈 · 2~3개월 뒤 M파동 저점 형성' },
  M2: { name: 'M파동 반등', lv: 2, desc: '240일선 저항 구간 · 다시 밀리면 L파동(완전역배열) 하락' },
  L: { name: 'L파동 하락', lv: 3, desc: '240일선 저항 후 재하락 · 등간격 완전역배열까지 하락 위험' },
  R: { name: '완전역배열', lv: 4, desc: '완전역배열 도달 · 이후 완전정배열 회복까지 장기(최소 1년) 소요' },
};
const WAVE_ORDER = ['L', 'M2', 'M', 'S2', 'S', 'R'];

const DEFAULTS = {
  markets: ['KOSPI', 'KOSDAQ'], exPref: true, exSpac: true, exEtf: true, exMgmt: true, minTv: 10, minCap: 0,
  convOn: true, convMax: 5, convDays: 0, convNarrow: false,
  pos: 'any', bkDays: 5, trend: 'any', align: 'any', alignDays: 10,
  gcOn: false, gcPairs: null, gcDays: 5, vr: 0, preset: 'conv',
  exWarn: false, wvStages: ['S', 'S2', 'M', 'M2', 'L', 'R'],
  pzOn: false, pzStage: 'any', pzGc: 200, pzFlat: 2, pzGap: 3, pzPk: 3, pz240: true,
};
const PRESETS = [
  { id: 'conv', name: '밀집 전체', set: { convMax: 5 } },
  { id: 'pz', name: '퍼펙트존', set: { convOn: false, pzOn: true } },
  { id: 'early', name: '수렴 진행 중', set: { convMax: 6, convNarrow: true } },
  { id: 'long', name: '장기 밀집', set: { convMax: 4, convDays: 20 } },
  { id: 'brk', name: '밀집 후 돌파', set: { convMax: 7, pos: 'breakout', bkDays: 5, vr: 1.5 } },
  { id: 'align', name: '정배열 진입', set: { convMax: 10, align: 'new', alignDays: 10 } },
  { id: 'gc', name: '골든크로스', set: { convMax: 8, gcOn: true, gcDays: 5 } },
  { id: 'all', name: '조건 해제', set: { convOn: false } },
];

const S = {
  meta: null, stocks: [], byCode: new Map(), charts: new Map(),
  F: loadJSON(LS_F, null) || clone(DEFAULTS),
  sort: localStorage.getItem(LS_SORT) || 'sp',
  range: +(localStorage.getItem(LS_RANGE) || 120),
  watch: new Set(loadJSON(LS_W, [])),
  tab: 'scan', q: '', shown: 150, cur: null, view: [],
};
S.F = { ...clone(DEFAULTS), ...S.F };

/* ---------------- 유틸 ---------------- */
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function loadJSON(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 무시 */ } }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = x => x == null ? '—' : Math.round(x).toLocaleString('ko-KR');
const pct = (x, d = 2) => x == null ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(d)}%`;
const cls = x => x == null || x === 0 ? 'flat' : x > 0 ? 'up' : 'down';
const eok = x => x == null ? '—' : x >= 10000 ? `${(x / 10000).toFixed(1)}조` : `${Math.round(x).toLocaleString('ko-KR')}억`;
const durTxt = s => `${s._dur}일${s._dur >= s.sh.length ? '+' : ''}`;
const ago = d => d === 0 ? '오늘' : `${d}일 전`;
const pairs = () => { const p = S.meta.periods; return p.slice(0, -1).map((a, i) => `${a}_${p[i + 1]}`); };
const plabel = k => k.replace('_', '/');
function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 1800);
}
async function getJSON(url, opt) { const r = await fetch(url, opt); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json(); }

/* ---------------- 데이터 ---------------- */
async function load(force = false) {
  $('#asof').textContent = '불러오는 중…';
  try {
    const opt = { cache: force ? 'reload' : 'no-cache' };
    const [meta, stocks] = await Promise.all([getJSON('data/meta.json', opt), getJSON('data/stocks.json', opt)]);
    S.meta = meta; S.stocks = stocks; S.byCode = new Map(stocks.map(s => [s.c, s])); S.charts.clear();
    if (!Array.isArray(S.F.gcPairs)) S.F.gcPairs = pairs().slice(0, 2);
    const src = meta.source === 'DEMO' ? '데모 데이터' : `업데이트 ${meta.generated}`;
    $('#asof').textContent = `기준일 ${meta.asof} · ${meta.count.toLocaleString('ko-KR')}종목 · ${src}`;
    $('#periodsLabel').textContent = meta.periods.join('·') + '일선';
    $('#longLabel').textContent = `(${meta.periods[meta.periods.length - 1]}일선)`;
    $('#gcPairs').innerHTML = pairs().map(k => `<button class="chip" data-v="${k}">${plabel(k)}</button>`).join('');
    if (force) toast('최신 데이터로 갱신했습니다');
  } catch (e) {
    console.error(e);
    $('#asof').textContent = '데이터를 불러오지 못했습니다 · ↻ 눌러 재시도';
  }
  syncFilterUI(); renderList();
}

function durOf(s, th) {
  let n = 0;
  for (let i = s.sh.length - 1; i >= 0; i--) { const v = s.sh[i]; if (v != null && v <= th) n++; else break; }
  return n;
}

function pzState(s, F) {  // null = 해당 없음, 'wait' = 눌림 구간, 'turn' = 상승 전환
  const z = s.pz; if (!z || z.gc == null) return null;
  if (z.gc > F.pzGc || Math.abs(z.s60) > F.pzFlat || Math.abs(z.gap) > F.pzGap || !(z.pk >= F.pzPk)) return null;
  if (F.pz240 && !(z.s240 >= 0)) return null;
  return z.s20 > 0 && z.p20 > 0 ? 'turn' : 'wait';
}

function universeOK(s, F) {
  if (!F.markets.includes(s.m)) return false;
  if ((F.exPref && s.pref) || (F.exSpac && s.spac) || (F.exEtf && s.etf) || (F.exMgmt && s.mgmt)) return false;
  if (F.minTv && !(s.tv >= F.minTv)) return false;
  if (F.minCap && s.cap != null && !(s.cap >= F.minCap)) return false;
  return true;
}

function passes(s, F) {
  if (!universeOK(s, F)) return false;
  if (F.exWarn && s.wv) return false;
  if (F.convOn) {
    if (s.sp == null || s.sp > F.convMax) return false;
    if (F.convDays && s._dur < F.convDays) return false;
    if (F.convNarrow) {
      const h = s.sh, a = h[h.length - 1], b = h[h.length - 21];
      if (a == null || b == null || !(a < b)) return false;
    }
  }
  if (F.pos === 'above' && !(s.vt >= 0)) return false;
  if (F.pos === 'breakout' && !(s.bk != null && s.bk < F.bkDays)) return false;
  if (F.trend === 'up' && !(s.sl > 0)) return false;
  if (F.trend === 'flat' && !(s.sl >= -0.5)) return false;
  if (F.align === 'now' && !s.al) return false;
  if (F.align === 'new' && !(s.al && s.ad <= F.alignDays)) return false;
  if (F.gcOn && !F.gcPairs.some(k => s.g[k] != null && s.g[k] < F.gcDays)) return false;
  if (F.vr && !(s.vr >= F.vr)) return false;
  if (F.pzOn) { const z = pzState(s, F); if (!z || (F.pzStage !== 'any' && z !== F.pzStage)) return false; }
  return true;
}

const SORTS = {
  sp: [s => s.sp, 1], dur: [s => s._dur, -1], bk: [s => s.bk, 1], tv: [s => s.tv, -1],
  ch: [s => s.ch, -1], vr: [s => s.vr, -1], cap: [s => s.cap, -1], pz: [s => s.pz ? Math.abs(s.pz.gap) : null, 1],
};
function sortList(arr) {
  const [f, dir] = SORTS[S.sort] || SORTS.sp;
  return arr.sort((a, b) => {
    const x = f(a), y = f(b);
    if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
    return (x - y) * dir || (a.sp ?? 99) - (b.sp ?? 99);
  });
}

function compute() {
  const F = S.F, th = F.convMax;
  for (const s of S.stocks) s._dur = durOf(s, th);
  const q = S.q.trim().toLowerCase();
  let arr, label;
  if (q) {
    arr = S.stocks.filter(s => s.n.toLowerCase().includes(q) || s.c.startsWith(q));
    label = `검색 결과 <b>${arr.length}</b>종목 (조건 무시)`;
  } else if (S.tab === 'warn') {
    arr = S.stocks.filter(s => s.wv && F.wvStages.includes(s.wv.st) && universeOK(s, F));
    label = `주의종목 <b>${arr.length.toLocaleString('ko-KR')}</b> (대상 종목 조건만 적용)`;
    arr.sort((a, b) => WAVE_ORDER.indexOf(a.wv.st) - WAVE_ORDER.indexOf(b.wv.st) || a.wv.ev - b.wv.ev);
    S.view = arr; return label;
  } else if (S.tab === 'watch') {
    arr = S.stocks.filter(s => S.watch.has(s.c));
    label = `관심종목 <b>${arr.length}</b>`;
  } else {
    arr = S.stocks.filter(s => passes(s, F));
    label = `조건 충족 <b>${arr.length.toLocaleString('ko-KR')}</b> / ${S.stocks.length.toLocaleString('ko-KR')}종목`;
  }
  S.view = sortList(arr);
  return label;
}

/* ---------------- 목록 ---------------- */
function spark(sh, th) {
  const v = sh.filter(x => x != null); if (v.length < 2) return '';
  const W = 110, H = 28; let mn = Math.min(...v, th), mx = Math.max(...v, th); if (mx - mn < 1e-6) mx = mn + 1;
  const y = x => (H - 2 - (x - mn) / (mx - mn) * (H - 4)).toFixed(1);
  const pts = []; sh.forEach((x, i) => { if (x != null) pts.push(`${(i / (sh.length - 1) * W).toFixed(1)},${y(x)}`); });
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">` +
    `<line x1="0" x2="${W}" y1="${y(th)}" y2="${y(th)}" stroke="#3fcf8e" stroke-opacity=".55" stroke-dasharray="3 3"/>` +
    `<polyline fill="none" stroke="#8fb3ff" stroke-width="1.6" points="${pts.join(' ')}"/></svg>`;
}

function badges(s) {
  const F = S.F, b = [], pz = pzState(s, F);
  if (s.wv) b.push(`<span class="b wv${WAVE[s.wv.st].lv}">⚠ ${WAVE[s.wv.st].name} ${s.wv.ev === 0 ? '오늘' : s.wv.ev + '일째'}</span>`);
  if (pz) b.push(`<span class="b pz">퍼펙트존 ${pz === 'turn' ? '↗상승 전환' : '눌림'}</span>`);
  if (s.sp != null) b.push(`<span class="b ${s.sp <= F.convMax ? 'conv' : ''}">밀집 ${s.sp.toFixed(1)}%</span>`);
  if (s._dur > 0) b.push(`<span class="b conv">지속 ${durTxt(s)}</span>`);
  if (s.bk != null && s.bk <= 20) b.push(`<span class="b brk">상단돌파 ${ago(s.bk)}</span>`);
  if (s.al) b.push(`<span class="b al">정배열 ${s.ad}일째</span>`);
  Object.entries(s.g).filter(([, d]) => d != null && d <= 10).sort((a, c) => a[1] - c[1]).slice(0, 2)
    .forEach(([k, d]) => b.push(`<span class="b gc">GC ${plabel(k)} ${ago(d)}</span>`));
  if (s.vr >= 1.5) b.push(`<span class="b brk">거래량 ${s.vr.toFixed(1)}배</span>`);
  b.push(`<span class="b">대금 ${eok(s.tv)}</span>`);
  if (s.cap != null) b.push(`<span class="b">시총 ${eok(s.cap)}</span>`);
  return b.join('');
}

function card(s) {
  return `<article class="card" data-c="${s.c}">
  <div class="r1"><div class="nm">${esc(s.n)}<span class="cd">${s.c} · ${s.m === 'KOSPI' ? '코스피' : '코스닥'}</span></div>
  <button class="star ${S.watch.has(s.c) ? 'on' : ''}" data-star="${s.c}" aria-label="관심종목">★</button></div>
  <div class="r2"><div class="px">${nf(s.px)}원 <span class="${cls(s.ch)}">${pct(s.ch)}</span></div>${spark(s.sh, S.F.convMax)}</div>
  <div class="badges">${badges(s)}</div></article>`;
}

let rafId = 0;
function renderList() { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(renderNow); }
function renderPresets() {
  if (S.tab === 'warn') {
    $('#presets').innerHTML = WAVE_ORDER.map(k => `<button class="chip ${S.F.wvStages.includes(k) ? 'on' : ''}" data-wv="${k}">${WAVE[k].name}</button>`).join('') +
      `<button class="chip" id="btnExport">CSV 내보내기</button>`;
  } else {
    $('#presets').innerHTML = PRESETS.map(p => `<button class="chip ${p.id === S.F.preset ? 'on' : ''}" data-p="${p.id}">${p.name}</button>`).join('') +
      `<button class="chip" id="btnExport">CSV 내보내기</button>`;
  }
}
function renderNow() {
  if (!S.meta) { $('#list').innerHTML = ''; $('#summary').textContent = ''; return; }
  const label = compute();
  $('#summary').innerHTML = label;
  $('#sort').classList.toggle('hidden', S.tab === 'warn');
  $('#btnApply').textContent = `결과 보기 (${S.view.length.toLocaleString('ko-KR')})`;
  $('#watchCount').textContent = S.watch.size ? `(${S.watch.size})` : '';
  const list = S.view.slice(0, S.shown);
  let html = list.map(card).join('');
  if (S.view.length > S.shown) html += `<button class="btn ghost more" id="btnMore">더 보기 (${S.view.length - S.shown}종목 남음)</button>`;
  if (!S.view.length) {
    html = `<div class="empty">${S.tab === 'watch' && !S.q ? '카드의 ★을 눌러 관심종목을 추가하세요.' : '조건에 맞는 종목이 없습니다.<br>밀집도 기준을 넓히거나 조건을 줄여 보세요.'}</div>`;
  }
  $('#list').innerHTML = html;
  renderPresets();
}

/* ---------------- 조건 UI ---------------- */
function activeCount() {
  const F = S.F; let n = 0;
  if (F.convOn) n++; if (F.pos !== 'any') n++; if (F.trend !== 'any') n++;
  if (F.align !== 'any') n++; if (F.gcOn) n++; if (F.vr) n++; if (F.pzOn) n++;
  return n;
}
const OUT = {
  convMax: v => `${v}% 이하`, convDays: v => v ? `${v}일 이상` : '조건 없음',
  bkDays: v => `최근 ${v}거래일 이내`, pzGc: v => `${v}거래일 이내`, pzFlat: v => `±${v}% 이내`,
  pzGap: v => `±${v}% 이내`, pzPk: v => v ? `${v}% 이상` : '조건 없음', alignDays: v => `최근 ${v}거래일 이내`, gcDays: v => `최근 ${v}거래일 이내`,
};
function syncFilterUI() {
  const F = S.F;
  $$('[data-multi]').forEach(g => $$('[data-v]', g).forEach(b => b.classList.toggle('on', (F[g.dataset.multi] || []).includes(b.dataset.v))));
  $$('[data-bool]').forEach(b => b.classList.toggle('on', !!F[b.dataset.bool]));
  $$('[data-single]').forEach(g => $$('[data-v]', g).forEach(b => b.classList.toggle('on', String(F[g.dataset.single]) === b.dataset.v)));
  $$('[data-range]').forEach(r => { r.value = F[r.dataset.range]; });
  $$('[data-out]').forEach(o => { const k = o.dataset.out; o.textContent = OUT[k] ? OUT[k](F[k]) : F[k]; });
  $$('[data-switch]').forEach(c => { c.checked = !!F[c.dataset.switch]; });
  $$('[data-check]').forEach(c => { c.checked = !!F[c.dataset.check]; });
  $$('[data-dep]').forEach(d => d.classList.toggle('dim', !F[d.dataset.dep]));
  $$('[data-show]').forEach(d => { const [k, v] = d.dataset.show.split('='); d.classList.toggle('hidden', String(F[k]) !== v); });
  const n = activeCount(); $('#filterBadge').textContent = n ? `· ${n}` : '';
}
function changed() { S.F.preset = null; S.shown = 150; saveJSON(LS_F, S.F); syncFilterUI(); renderList(); }

function bindFilterUI() {
  $$('[data-multi]').forEach(g => g.addEventListener('click', e => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    const k = g.dataset.multi, set = new Set(S.F[k] || []);
    set.has(b.dataset.v) ? set.delete(b.dataset.v) : set.add(b.dataset.v);
    S.F[k] = [...set]; changed();
  }));
  $$('[data-bool]').forEach(b => b.addEventListener('click', () => { S.F[b.dataset.bool] = !S.F[b.dataset.bool]; changed(); }));
  $$('[data-single]').forEach(g => g.addEventListener('click', e => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    S.F[g.dataset.single] = 'num' in g.dataset ? +b.dataset.v : b.dataset.v; changed();
  }));
  $$('[data-range]').forEach(r => r.addEventListener('input', () => { S.F[r.dataset.range] = +r.value; changed(); }));
  $$('[data-switch],[data-check]').forEach(c => c.addEventListener('change', () => {
    S.F[c.dataset.switch || c.dataset.check] = c.checked; changed();
  }));
  $('#btnResetFilter').addEventListener('click', () => {
    S.F = clone(DEFAULTS); S.F.gcPairs = S.meta ? pairs().slice(0, 2) : null; changed(); S.F.preset = 'conv';
    saveJSON(LS_F, S.F); renderList();
  });
}

function applyPreset(p) {
  const keep = Object.fromEntries(UNIVERSE_KEYS.map(k => [k, S.F[k]]));
  S.F = { ...clone(DEFAULTS), ...keep, ...p.set, preset: p.id };
  S.F.gcPairs = S.meta ? pairs().slice(0, 2) : null;
  S.shown = 150; S.tab = 'scan'; setTab('scan');
  saveJSON(LS_F, S.F); syncFilterUI(); renderList();
}

/* ---------------- 시트 ---------------- */
function openSheet(id) {
  $('#' + id).hidden = false; document.body.style.overflow = 'hidden';
  history.pushState({ sheet: id }, '');
}
function hideSheets() {
  $$('.sheet').forEach(s => { s.hidden = true; }); document.body.style.overflow = '';
  S.cur = null;
}
function closeSheet() { if (history.state && history.state.sheet) history.back(); else hideSheets(); }
window.addEventListener('popstate', hideSheets);

function setTab(t) { S.tab = t; $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); }

function toggleWatch(code) {
  S.watch.has(code) ? S.watch.delete(code) : S.watch.add(code);
  saveJSON(LS_W, [...S.watch]);
  toast(S.watch.has(code) ? '관심종목에 추가했습니다' : '관심종목에서 뺐습니다');
}

/* ---------------- 상세 & 차트 ---------------- */
function sma(a, p) {
  const out = new Array(a.length).fill(null); let sum = 0;
  for (let i = 0; i < a.length; i++) { sum += a[i]; if (i >= p) sum -= a[i - p]; if (i >= p - 1) out[i] = sum / p; }
  return out;
}
function prep(ch) {
  ch.ma = S.meta.periods.map(p => sma(ch.c, p));
  ch.sp = ch.c.map((_, i) => {
    const v = ch.ma.map(m => m[i]); if (v.some(x => x == null)) return null;
    const mx = Math.max(...v), mn = Math.min(...v), avg = v.reduce((a, b) => a + b, 0) / v.length;
    return (mx - mn) / avg * 100;
  });
  return ch;
}
const fmtDate = d => { const s = String(d); return `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6)}`; };

async function openDetail(code) {
  const s = S.byCode.get(code); if (!s) return;
  s._dur = durOf(s, S.F.convMax);
  $('#dName').textContent = `${s.n} (${s.c})`;
  $('#dStar').classList.toggle('on', S.watch.has(code)); $('#dStar').dataset.c = code;
  $('#dPx').textContent = `${nf(s.px)}원`;
  $('#dCh').className = cls(s.ch); $('#dCh').textContent = pct(s.ch);
  $('#dDate').textContent = `${s.d} 종가`;
  $('#dNaver').href = `https://m.stock.naver.com/domestic/stock/${code}/total`;
  $('#dNaverChart').href = `https://finance.naver.com/item/fchart.naver?code=${code}`;
  $('#legend').innerHTML = S.meta.periods.map((p, i) => `<span><i style="background:${MA_COLORS[i]}"></i>${p}일</span>`).join('');
  const h = s.sh, d20 = h[h.length - 1] != null && h[h.length - 21] != null ? h[h.length - 1] - h[h.length - 21] : null;
  const gcs = Object.entries(s.g).filter(([, d]) => d != null).sort((a, b) => a[1] - b[1]).map(([k, d]) => `${plabel(k)} ${ago(d)}`);
  const kv = [
    ['밀집도', s.sp == null ? '—' : `${s.sp.toFixed(2)}%`],
    [`밀집 지속 (${S.F.convMax}% 기준)`, durTxt(s)],
    ['20일 전 대비 밀집도', d20 == null ? '—' : `${d20 > 0 ? '+' : ''}${d20.toFixed(1)}%p`],
    ['최고 이평선 대비 현재가', pct(s.vt)],
    ['밀집 상단 돌파', s.bk == null ? '—' : ago(s.bk)],
    ['정배열', s.al ? `${s.ad}일째` : '아님'],
    [`${S.meta.periods.at(-1)}일선 20일 기울기`, pct(s.sl)],
    ['거래량 배수(20일 평균 대비)', s.vr == null ? '—' : `${s.vr.toFixed(2)}배`],
    ['20일 평균 거래대금', eok(s.tv)],
    ['시가총액', eok(s.cap)],
  ];
  let warnHtml = '';
  if (s.wv) {
    const w = s.wv, W = WAVE[w.st];
    warnHtml = `<div class="kv warn wv${W.lv}" style="grid-column:1/-1"><div class="k">⚠ 주의종목 · ${esc(W.name)} (${w.ev === 0 ? '오늘' : w.ev + '일째'})</div>` +
      `<div class="v" style="font-size:13.5px;font-weight:500">${esc(W.desc)}</div>` +
      `<div class="k" style="margin-top:4px">완전정배열 꼭지 ${w.pk}일 전 · 5/240 이탈 ${w.br}일 전` +
      `${w.sl ? ` · S저점 ${nf(w.sl)}` : ''}${w.ml ? ` · M저점 ${nf(w.ml)}` : ''}</div></div>`;
  }
  if (s.pz) {
    const z = s.pz, st = pzState(s, S.F);
    kv.push(['60/240 골든크로스', z.gc == null ? (z.g6 > 0 ? '오래 전' : '없음') : ago(z.gc)],
      ['60일선 20일 기울기', pct(z.s60)], ['20일선−60일선 간격', pct(z.gap)], ['20일선 5일 기울기', pct(z.s20)],
      ['20일선 최대 이격(120일)', pct(z.pk)], ['퍼펙트존', st === 'turn' ? '해당 · 상승 전환' : st === 'wait' ? '해당 · 눌림 구간' : '아님']);
  }
  $('#dGrid').innerHTML = warnHtml + kv.map(([k, v]) => `<div class="kv"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('') +
    `<div class="kv" style="grid-column:1/-1"><div class="k">골든크로스 (최근 ${120}거래일)</div><div class="v" style="font-size:13.5px">${gcs.length ? esc(gcs.join(' · ')) : '없음'}</div></div>`;
  $$('#dRange button').forEach(b => b.classList.toggle('on', +b.dataset.n === S.range));
  if ($('#detail').hidden) openSheet('detail');
  $('#detail .sheet-body').scrollTop = 0;

  S.cur = { s, ch: S.charts.get(code) || null, hover: null };
  $('#readout').textContent = '차트 불러오는 중…';
  drawDetail();
  if (!S.cur.ch) {
    try {
      const ch = prep(await getJSON(`data/c/${code}.json`));
      S.charts.set(code, ch);
      if (S.cur && S.cur.s.c === code) { S.cur.ch = ch; $('#readout').textContent = '차트를 터치하면 일자별 값이 표시됩니다.'; drawDetail(); }
    } catch (e) { $('#readout').textContent = '차트 데이터를 불러오지 못했습니다.'; }
  } else { $('#readout').textContent = '차트를 터치하면 일자별 값이 표시됩니다.'; }
}

function setupCanvas(cv, cssH) {
  const dpr = Math.min(window.devicePixelRatio || 1, 3), W = cv.clientWidth || 360;
  cv.style.height = cssH + 'px'; cv.width = Math.round(W * dpr); cv.height = Math.round(cssH * dpr);
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, cssH);
  return [ctx, W];
}
function niceNum(x) { return x >= 1000 ? Math.round(x).toLocaleString('ko-KR') : x >= 100 ? x.toFixed(0) : x.toFixed(1); }

function layout(W, n, N) {
  const padR = 54, start = Math.max(0, N - n), cnt = N - start, bw = (W - padR) / cnt;
  return { padR, start, cnt, bw, x: i => (i - start + 0.5) * bw };
}

function drawDetail() {
  const cv = $('#cv'), cv2 = $('#cv2');
  const [ctx, W] = setupCanvas(cv, 320), [c2, W2] = setupCanvas(cv2, 90);
  const cur = S.cur; if (!cur || !cur.ch) return;
  const ch = cur.ch, N = ch.c.length, L = layout(W, S.range, N), { start, bw, x, padR } = L;
  const H = 320, top = 8, volH = 58, dateH = 16, priceH = H - top - volH - dateH - 8;
  let lo = Infinity, hi = -Infinity, vmax = 0;
  for (let i = start; i < N; i++) {
    lo = Math.min(lo, ch.l[i] || ch.c[i]); hi = Math.max(hi, ch.h[i] || ch.c[i]); vmax = Math.max(vmax, ch.v[i]);
    ch.ma.forEach(m => { if (m[i] != null) { lo = Math.min(lo, m[i]); hi = Math.max(hi, m[i]); } });
  }
  const padP = (hi - lo) * 0.06 || hi * 0.02; lo -= padP; hi += padP;
  const y = p => top + (hi - p) / (hi - lo) * priceH;
  const volTop = top + priceH + 8, yv = v => volTop + volH - (vmax ? v / vmax * volH : 0);

  // 그리드 + 가격축
  ctx.font = '10px -apple-system, sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  for (let k = 0; k <= 4; k++) {
    const p = lo + (hi - lo) * k / 4, yy = y(p);
    ctx.strokeStyle = '#1f2633'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
    ctx.fillStyle = '#6f7a8c'; ctx.fillText(niceNum(p), W - padR + 4, yy);
  }
  // 날짜축
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = '#6f7a8c';
  const step = Math.max(1, Math.round(L.cnt / 4));
  for (let i = N - 1 - Math.floor(step / 2); i >= start; i -= step) {
    const s = String(ch.d[i]); ctx.fillText(`${s.slice(2, 4)}.${s.slice(4, 6)}.${s.slice(6)}`, x(i), H - dateH + 2);
  }
  // 캔들 & 거래량
  const cw = Math.max(1, bw * 0.7);
  for (let i = start; i < N; i++) {
    const o = ch.o[i] || ch.c[i], c = ch.c[i], h = ch.h[i] || c, l = ch.l[i] || c, col = c >= o ? UP : DOWN, xx = x(i);
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(xx, y(h)); ctx.lineTo(xx, y(l)); ctx.stroke();
    const y1 = y(Math.max(o, c)), y2 = y(Math.min(o, c));
    ctx.fillRect(xx - cw / 2, y1, cw, Math.max(1, y2 - y1));
    ctx.globalAlpha = 0.45; ctx.fillRect(xx - cw / 2, yv(ch.v[i]), cw, volTop + volH - yv(ch.v[i])); ctx.globalAlpha = 1;
  }
  // 이동평균선
  ch.ma.forEach((m, k) => {
    ctx.strokeStyle = MA_COLORS[k % MA_COLORS.length]; ctx.lineWidth = 1.4; ctx.beginPath(); let pen = false;
    for (let i = start; i < N; i++) { if (m[i] == null) { pen = false; continue; } pen ? ctx.lineTo(x(i), y(m[i])) : ctx.moveTo(x(i), y(m[i])); pen = true; }
    ctx.stroke();
  });
  // 주의종목: S저점·M저점 가이드
  const w = cur.s.wv;
  if (w) {
    [[w.sl, 'S저점', '#f5b942'], [w.ml, 'M저점', '#ff6b6b']].forEach(([v, t, col]) => {
      if (!v || v < lo || v > hi) return;
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(0, y(v)); ctx.lineTo(W - padR, y(v)); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = col; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(t, 4, y(v) - 2);
    });
  }
  // 밀집도 차트
  const th = S.F.convMax;
  let smx = th * 1.3, smn = 0;
  for (let i = start; i < N; i++) if (ch.sp[i] != null) smx = Math.max(smx, ch.sp[i]);
  const H2 = 90, y2 = v => 6 + (smx - v) / (smx - smn) * (H2 - 14);
  c2.font = '10px -apple-system, sans-serif'; c2.textBaseline = 'middle';
  c2.strokeStyle = '#3fcf8e'; c2.globalAlpha = 0.7; c2.setLineDash([4, 4]); c2.beginPath(); c2.moveTo(0, y2(th)); c2.lineTo(W2 - padR, y2(th)); c2.stroke();
  c2.setLineDash([]); c2.globalAlpha = 1;
  c2.fillStyle = '#3fcf8e'; c2.fillText(`${th}%`, W2 - padR + 4, y2(th));
  c2.fillStyle = '#6f7a8c'; c2.fillText(`${smx.toFixed(0)}%`, W2 - padR + 4, y2(smx) + 4);
  c2.fillStyle = 'rgba(63,207,142,.10)'; c2.fillRect(0, y2(th), W2 - padR, y2(0) - y2(th));
  c2.strokeStyle = '#8fb3ff'; c2.lineWidth = 1.5; c2.beginPath(); let pen = false;
  for (let i = start; i < N; i++) { const v = ch.sp[i]; if (v == null) { pen = false; continue; } pen ? c2.lineTo(x(i), y2(v)) : c2.moveTo(x(i), y2(v)); pen = true; }
  c2.stroke();
  // 십자선
  const hv = cur.hover;
  if (hv != null && hv >= start && hv < N) {
    [[ctx, H], [c2, H2]].forEach(([g, hh]) => {
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x(hv), 0); g.lineTo(x(hv), hh); g.stroke();
    });
    ctx.beginPath(); ctx.moveTo(0, y(ch.c[hv])); ctx.lineTo(W - padR, y(ch.c[hv])); ctx.stroke();
    const mas = S.meta.periods.map((p, k) => `<span style="color:${MA_COLORS[k]}">${p}</span> ${ch.ma[k][hv] == null ? '—' : nf(ch.ma[k][hv])}`).join('  ');
    const chg = hv > 0 ? (ch.c[hv] / ch.c[hv - 1] - 1) * 100 : null;
    $('#readout').innerHTML = `<b>${fmtDate(ch.d[hv])}</b>  시 ${nf(ch.o[hv])} 고 ${nf(ch.h[hv])} 저 ${nf(ch.l[hv])} 종 <b>${nf(ch.c[hv])}</b> <span class="${cls(chg)}">${pct(chg)}</span>  거래량 ${nf(ch.v[hv])}<br>${mas}  밀집 <b>${ch.sp[hv] == null ? '—' : ch.sp[hv].toFixed(2) + '%'}</b>`;
  }
}

function bindChart() {
  const onMove = e => {
    if (!S.cur || !S.cur.ch) return;
    const cv = e.currentTarget, r = cv.getBoundingClientRect();
    const L = layout(r.width, S.range, S.cur.ch.c.length);
    const i = Math.min(S.cur.ch.c.length - 1, Math.max(L.start, Math.floor((e.clientX - r.left) / L.bw) + L.start));
    if (i !== S.cur.hover) { S.cur.hover = i; drawDetail(); }
  };
  ['#cv', '#cv2'].forEach(id => { $(id).addEventListener('pointerdown', onMove); $(id).addEventListener('pointermove', onMove); });
  $('#dRange').addEventListener('click', e => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    S.range = +b.dataset.n; localStorage.setItem(LS_RANGE, S.range);
    $$('#dRange button').forEach(x => x.classList.toggle('on', x === b)); drawDetail();
  });
  window.addEventListener('resize', () => { if (S.cur) drawDetail(); });
}

/* ---------------- 내보내기 ---------------- */
function exportCSV() {
  if (!S.view.length) { toast('내보낼 종목이 없습니다'); return; }
  const head = ['종목명', '코드', '시장', '현재가', '등락률(%)', '밀집도(%)', `밀집지속일(${S.F.convMax}%)`, '최고이평선대비(%)',
    '상단돌파(일전)', '정배열일수', '장기선기울기(%)', '거래량배수', '20일평균거래대금(억)', '시가총액(억)', '퍼펙트존', '주의단계', '기준일'];
  const rows = S.view.map(s => [s.n, `'${s.c}`, s.m, s.px, s.ch, s.sp, s._dur, s.vt, s.bk ?? '', s.al ? s.ad : 0, s.sl, s.vr, s.tv, s.cap ?? '', { turn: '상승전환', wait: '눌림' }[pzState(s, S.F)] || '', s.wv ? WAVE[s.wv.st].name : '', s.d]);
  const csv = '﻿' + [head, ...rows].map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const name = `MA밀집_${S.meta.asof}.csv`, blob = new Blob([csv], { type: 'text/csv' });
  const file = new File([blob], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch(() => {});
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
}

/* ---------------- 초기화 ---------------- */
function init() {
  $('#presets').addEventListener('click', e => {
    if (e.target.id === 'btnExport') { exportCSV(); return; }
    const wv = e.target.closest('[data-wv]');
    if (wv) {
      const set = new Set(S.F.wvStages); set.has(wv.dataset.wv) ? set.delete(wv.dataset.wv) : set.add(wv.dataset.wv);
      S.F.wvStages = WAVE_ORDER.filter(k => set.has(k)); saveJSON(LS_F, S.F); renderList(); return;
    }
    const b = e.target.closest('[data-p]'); if (b) applyPreset(PRESETS.find(p => p.id === b.dataset.p));
  });
  $('#sort').value = S.sort;
  $('#sort').addEventListener('change', e => { S.sort = e.target.value; localStorage.setItem(LS_SORT, S.sort); renderList(); });
  $('#q').addEventListener('input', e => { S.q = e.target.value; S.shown = 150; renderList(); });
  $$('.tabs button').forEach(b => b.addEventListener('click', () => { setTab(b.dataset.tab); S.shown = 150; renderList(); window.scrollTo(0, 0); }));
  $('#btnFilter').addEventListener('click', () => openSheet('filterSheet'));
  $$('[data-close]').forEach(b => b.addEventListener('click', closeSheet));
  $('#btnReload').addEventListener('click', async () => {
    try { const r = await navigator.serviceWorker?.getRegistration(); await r?.update(); } catch { /* 무시 */ }
    load(true);
  });
  $('#list').addEventListener('click', e => {
    if (e.target.id === 'btnMore') { S.shown += 150; renderList(); return; }
    const st = e.target.closest('[data-star]');
    if (st) { e.stopPropagation(); toggleWatch(st.dataset.star); renderList(); return; }
    const c = e.target.closest('.card'); if (c) openDetail(c.dataset.c);
  });
  $('#dStar').addEventListener('click', e => {
    const c = e.currentTarget.dataset.c; toggleWatch(c); e.currentTarget.classList.toggle('on', S.watch.has(c)); renderList();
  });
  bindFilterUI(); bindChart();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.meta) refreshIfNew(); });
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }  // 새 버전 적용 시 자동 새로고침
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  }
  $('#appVer').textContent = APP_VERSION;
  load();
}

async function refreshIfNew() {
  try {
    const m = await getJSON('data/meta.json', { cache: 'no-cache' });
    if (m.generated !== S.meta.generated) load(true);
  } catch { /* 오프라인 */ }
}

init();
