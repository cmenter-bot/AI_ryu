// maru 현장점검 — 앱 안 연속 촬영 카메라
// 사진첩 칸을 하나씩 안내하면서 찍고, 셔터를 누르면 다음 빈 칸으로 넘어간다.
// 브라우저 카메라를 못 쓰는 경우(HTTPS 아님, 권한 거부 등)에는 휴대폰 기본 카메라를 연다.
'use strict';

const Camera = (() => {
  const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext);

  // 기본 카메라(파일 입력)로 1장 찍기
  function nativeShot(multiple = false) {
    return new Promise((resolve) => {
      const input = h('input', { type: 'file', accept: 'image/*', capture: multiple ? null : 'environment', multiple, hidden: true });
      input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
      document.body.append(input);
      input.click();
    });
  }

  // 위치는 허용된 경우에만, 기다리지 않고 최근 값을 쓴다
  let lastPos = null;
  function watchPosition() {
    if (!navigator.geolocation) return () => {};
    const id = navigator.geolocation.watchPosition((p) => { lastPos = { lat: p.coords.latitude, lng: p.coords.longitude }; }, () => {}, { enableHighAccuracy: false, maximumAge: 60000 });
    return () => navigator.geolocation.clearWatch(id);
  }

  /**
   * 연속 촬영 화면을 연다.
   * slots: [{ key, caption, filled }]  — 찍을 칸 목록
   * startIndex: 처음 안내할 칸
   * onShot(slot, blob, meta): 찍을 때마다 호출 (업로드는 호출한 쪽에서)
   * stampLines(slot): 사진에 넣을 글자 줄 (null 이면 안 넣음)
   */
  async function openSequence({ title, slots, startIndex = 0, onShot, stampLines }) {
    if (!supported()) return fallback();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      });
    } catch (e) {
      toast('앱 안 카메라를 열 수 없어 기본 카메라를 엽니다.', 'err');
      return fallback();
    }
    const stopPos = watchPosition();
    let idx = Math.min(Math.max(0, startIndex), slots.length - 1);
    let busy = false;

    const video = h('video', { autoplay: true, playsInline: true, muted: true });
    video.setAttribute('playsinline', '');
    video.srcObject = stream;
    const label = h('div.cam-label');
    const counter = h('div.cam-count');
    const strip = h('div.cam-strip');
    const flash = h('div.cam-flash');
    const shutter = h('button.cam-shutter', { 'aria-label': '촬영', onclick: () => shoot() });
    const prev = h('button.cam-nav', { onclick: () => move(-1) }, '‹ 이전 칸');
    const next = h('button.cam-nav', { onclick: () => move(1) }, '다음 칸 ›');
    const close = h('button.cam-close', { onclick: () => done() }, '완료');
    const overlay = h('div.cam',
      h('div.cam-top', h('div', h('div.cam-title', title), label), close),
      h('div.cam-view', video, flash, counter),
      strip,
      h('div.cam-bottom', prev, shutter, next));
    document.body.append(overlay);
    document.body.classList.add('cam-open');

    const paint = () => {
      const s = slots[idx];
      label.textContent = `지금 찍을 칸: ${s.caption}`;
      counter.textContent = `${idx + 1} / ${slots.length}`;
      prev.disabled = idx === 0;
      next.disabled = idx === slots.length - 1;
      strip.replaceChildren(...slots.map((x, i) => h('button.cam-dot' + (x.filled ? '.filled' : '') + (i === idx ? '.on' : ''),
        { onclick: () => { idx = i; paint(); } }, x.thumb ? h('img', { src: x.thumb, alt: '' }) : String(i + 1))));
      const on = strip.children[idx];
      if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
    };
    const move = (d) => { idx = Math.min(Math.max(0, idx + d), slots.length - 1); paint(); };

    async function shoot() {
      if (busy || !video.videoWidth) return;
      busy = true;
      const slot = slots[idx];
      const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * scale);
      const hgt = Math.round(video.videoHeight * scale);
      const canvas = h('canvas', { width: w, height: hgt });
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, w, hgt);
      const lines = stampLines ? stampLines(slot) : null;
      if (lines) drawStamp(ctx, w, hgt, lines);
      flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      busy = false;
      if (!blob) { toast('사진 저장 실패', 'err'); return; }
      slot.filled = true;
      slot.thumb = URL.createObjectURL(blob);
      onShot(slot, blob, { taken_at: localIso(), ...(lastPos || {}) });
      // 다음 빈 칸으로 (없으면 다음 칸, 마지막이면 그대로)
      const after = slots.findIndex((x, i) => i > idx && !x.filled);
      if (after >= 0) idx = after;
      else if (idx < slots.length - 1) idx++;
      paint();
      if (slots.every((x) => x.filled)) toast('모든 칸을 찍었습니다. 완료를 누르세요.');
    }

    let resolveDone;
    const finished = new Promise((r) => { resolveDone = r; });
    function done() {
      stream.getTracks().forEach((t) => t.stop());
      stopPos();
      overlay.remove();
      document.body.classList.remove('cam-open');
      resolveDone();
    }
    paint();
    return finished;

    // 앱 안 카메라를 못 쓰면: 지금 칸 하나를 기본 카메라로
    async function fallback() {
      const s = slots[startIndex];
      const files = await nativeShot();
      if (!files.length) return;
      const blob = await resizeImage(files[0], { stamp: stampLines ? stampLines(s) : null });
      onShot(s, blob, { taken_at: localIso() });
    }
  }

  function localIso() {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  }

  return { supported, openSequence, nativeShot, localIso };
})();
