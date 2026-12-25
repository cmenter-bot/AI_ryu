// maru 현장점검 — 신호 없는 현장 대응
// · 화면에 필요한 자료(회차, 양식, 점검)는 받을 때마다 휴대폰(IndexedDB)에 보관하고, 신호가 없으면 보관본을 쓴다.
// · 입력한 값과 찍은 사진은 먼저 휴대폰에 "보낼 일"로 쌓고, 차례로 서버에 보낸다. 신호가 끊기면 멈췄다가 다시 보낸다.
// · 신호 없이 시작한 점검은 임시 번호(t-…)로 만들고, 서버에 만들어지면 진짜 번호로 바꾼다.
// · 보낼 일마다 고유 키를 붙여서, 응답을 못 받아 다시 보내도 서버에는 한 번만 저장된다.
'use strict';

const Offline = (() => {
  const DB_NAME = 'maru-offline';
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('cache', { keyPath: 'key' });
        d.createObjectStore('ops', { keyPath: 'seq', autoIncrement: true });
        d.createObjectStore('ids', { keyPath: 'tmp' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }
  async function store(name, mode = 'readonly') { return (await open()).transaction(name, mode).objectStore(name); }
  const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
  const idb = {
    get: async (s, k) => wrap((await store(s)).get(k)),
    put: async (s, v) => wrap((await store(s, 'readwrite')).put(v)),
    del: async (s, k) => wrap((await store(s, 'readwrite')).delete(k)),
    all: async (s) => wrap((await store(s)).getAll()),
  };

  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const isTmp = (id) => typeof id === 'string' && id.startsWith('t-');
  const isNetErr = (e) => e && (e.status === undefined || e.status === 0 || e.status >= 500 || e.name === 'AbortError');

  // ───── 받아 둔 자료 ─────
  let online = navigator.onLine;
  async function fetchJson(url, ms = 8000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await fetch(url, { credentials: 'same-origin', signal: ctl.signal });
      let data = null;
      try { data = await res.json(); } catch { /* 없음 */ }
      if (!res.ok) { const e = new Error((data && data.error) || `요청 실패 (${res.status})`); e.status = res.status; throw e; }
      return data;
    } finally { clearTimeout(t); }
  }
  // 네트워크 먼저, 안 되면 보관본. { data, cached }
  async function get(url) {
    try {
      const data = await fetchJson(url);
      setOnline(true);
      idb.put('cache', { key: url, data, at: Date.now() }).catch(() => {});
      return { data, cached: false };
    } catch (e) {
      if (!isNetErr(e)) throw e;
      setOnline(false);
      const c = await idb.get('cache', url);
      if (!c) { const err = new Error('신호가 없고, 미리 받아 둔 자료도 없습니다.'); err.offline = true; throw err; }
      return { data: c.data, cached: true, at: c.at };
    }
  }
  const putCache = (key, data) => idb.put('cache', { key, data, at: Date.now() });
  const getCache = async (key) => (await idb.get('cache', key))?.data;

  // ───── 보낼 일 ─────
  const listeners = new Set();
  let counts = { pending: 0, failed: 0 };
  async function recount() {
    const ops = await idb.all('ops');
    counts = { pending: ops.filter((o) => !o.error).length, failed: ops.filter((o) => o.error).length };
    listeners.forEach((fn) => fn({ ...counts, online }));
  }
  function setOnline(v) { if (online !== v) { online = v; listeners.forEach((fn) => fn({ ...counts, online })); } }
  function on(fn) { listeners.add(fn); fn({ ...counts, online }); return () => listeners.delete(fn); }

  async function enqueue(op) {
    op.key = op.key || uid();
    op.at = Date.now();
    op.seq = await idb.put('ops', op);
    await recount();
    flush();
    return op;
  }
  const opsFor = async (insp) => (await idb.all('ops')).filter((o) => String(o.insp) === String(insp));
  async function realId(id) {
    if (!isTmp(id)) return id;
    const m = await idb.get('ids', id);
    return m ? m.real : null;
  }

  // 점검의 항목·칸 번호(sort) → 서버 id
  async function mapIds(inspId, cache) {
    if (!cache.has(inspId)) {
      const d = await fetchJson(`/api/inspections/${inspId}`);
      cache.set(inspId, {
        items: new Map(d.items.map((i) => [i.sort, i.id])),
        slots: new Map(d.slots.map((s) => [s.sort, s.id])),
      });
      putCache(`/api/inspections/${inspId}`, d).catch(() => {});
    }
    return cache.get(inspId);
  }

  async function send(op, cache) {
    const jsonReq = (method, url, body) => api(url, { method, body });
    if (op.type === 'create') {
      const r = await jsonReq('POST', '/api/inspections', { ...op.body, client_key: op.key });
      await idb.put('ids', { tmp: op.insp, real: r.id });
      // 서버 점검을 받아 두고 나서 임시 점검을 지운다 (신호가 다시 끊겨도 열 수 있게)
      try {
        await putCache(`/api/inspections/${r.id}`, await fetchJson(`/api/inspections/${r.id}`));
        await idb.del('cache', `insp:${op.insp}`);
      } catch { /* 받지 못하면 임시 점검을 남겨 둔다 */ }
      return;
    }
    const id = await realId(op.insp);
    if (id == null) throw Object.assign(new Error('먼저 만들 점검이 아직 서버에 없습니다.'), { status: 0 });
    if (op.type === 'insp') return jsonReq('PUT', `/api/inspections/${id}`, op.body);
    if (op.type === 'deleteInsp') return jsonReq('DELETE', `/api/inspections/${id}`).catch((e) => { if (e.status !== 404) throw e; });
    if (op.type === 'deletePhoto') return jsonReq('DELETE', `/api/photos/${op.photoId}`).catch((e) => { if (e.status !== 404) throw e; });
    const ids = await mapIds(id, cache);
    if (op.type === 'item') return jsonReq('PUT', `/api/items/${ids.items.get(op.sort)}`, op.body);
    if (op.type === 'slot') return jsonReq('PUT', `/api/slots/${ids.slots.get(op.sort)}`, op.body);
    if (op.type === 'itemPhoto' || op.type === 'slotPhoto') {
      const target = op.type === 'itemPhoto' ? `/api/items/${ids.items.get(op.sort)}/photos` : `/api/slots/${ids.slots.get(op.sort)}/photos`;
      const fd = new FormData();
      fd.append('photo', op.blob, 'photo.jpg');
      fd.append('client_key', op.key);
      if (op.type === 'slotPhoto') fd.append('replace', '1');
      for (const [k, v] of Object.entries(op.fields || {})) if (v != null) fd.append(k, v);
      return api(target, { method: 'POST', form: fd });
    }
    throw new Error(`알 수 없는 작업: ${op.type}`);
  }

  const sentPhotos = new Map(); // 이번에 보낸 사진: 보낼 일 번호 → 서버 사진 id
  let flushing = null;
  let retryTimer = null;
  function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      const cache = new Map();
      try {
        const ops = (await idb.all('ops')).filter((o) => !o.error).sort((a, b) => a.seq - b.seq);
        for (const op of ops) {
          try {
            if (!(await idb.get('ops', op.seq))) continue;                  // 그사이 취소한 일
            const r = await send(op, cache);
            if (op.type === 'itemPhoto' || op.type === 'slotPhoto') {
              if (await idb.get('ops', op.seq)) sentPhotos.set(op.seq, r.id);
              else await enqueue({ type: 'deletePhoto', insp: op.insp, photoId: r.id }); // 보내는 중에 지운 사진
            }
            await idb.del('ops', op.seq);
            setOnline(true);
          } catch (e) {
            if (e.status === 401) { setOnline(true); break; }               // 다시 로그인해야 함
            if (isNetErr(e)) { setOnline(false); break; }                   // 신호 없음: 나중에 다시
            op.error = e.message; await idb.put('ops', op);                 // 서버가 거절: 따로 표시
          }
          await recount();
        }
      } finally {
        await recount();
        flushing = null;
        clearTimeout(retryTimer);
        if (counts.pending) retryTimer = setTimeout(flush, online ? 5000 : 20000);
      }
    })();
    return flushing;
  }
  async function retryFailed() {
    for (const o of await idb.all('ops')) if (o.error) { delete o.error; await idb.put('ops', o); }
    await recount();
    flush();
  }
  async function failedOps() { return (await idb.all('ops')).filter((o) => o.error); }
  async function dropOp(seq) { await idb.del('ops', seq); await recount(); }
  async function dropInsp(insp) {
    for (const o of await opsFor(insp)) await idb.del('ops', o.seq);
    await idb.del('cache', `insp:${insp}`);
    await recount();
  }

  window.addEventListener('online', () => { setOnline(true); flush(); });
  window.addEventListener('offline', () => setOnline(false));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) flush(); });
  recount().then(() => flush());

  return { sentPhoto: (seq) => sentPhotos.get(seq), get, putCache, getCache, enqueue, opsFor, realId, flush, on, isTmp, uid, retryFailed, failedOps, dropOp, dropInsp, idb,
    get online() { return online; }, get counts() { return counts; } };
})();
