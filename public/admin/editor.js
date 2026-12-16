// 사진 편집기: 회전, 자르기, 밝기·대비, 네모 표시, 화살표, 글자, 모자이크, 되돌리기
'use strict';

function openPhotoEditor(src, { title = '사진 편집' } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => start(img);
    img.onerror = () => { toast('사진을 불러오지 못했습니다.', 'err'); resolve(null); };
    img.src = src;

    function start(image) {
      let work = toCanvas(image);           // 편집 결과(밝기 제외)
      let adjusted = work;                  // 밝기·대비 반영본(화면 표시용)
      const history = [];
      let tool = 'box';
      let color = '#ff2a2a';
      let bright = 0, contrast = 0;
      let drag = null;

      const view = h('canvas');
      const ctx = view.getContext('2d');

      const toolBtns = {};
      const tb = (key, label) => (toolBtns[key] = h('button', { onclick: () => setTool(key), title: label }, label));
      const brightIn = h('input', { type: 'range', min: -60, max: 60, value: 0, oninput: (e) => { bright = +e.target.value; refreshAdjusted(); } });
      const contrastIn = h('input', { type: 'range', min: -50, max: 50, value: 0, oninput: (e) => { contrast = +e.target.value; refreshAdjusted(); } });
      const colorIn = h('input', { type: 'color', value: color, oninput: (e) => { color = e.target.value; } });
      const hint = h('div.hint');

      const root = h('div.editor',
        h('div.tb',
          h('strong', { style: { marginRight: '8px', fontSize: '14px' } }, title),
          h('button', { onclick: () => rotate(-1) }, '⟲ 왼쪽 회전'),
          h('button', { onclick: () => rotate(1) }, '⟳ 오른쪽 회전'),
          h('span.sep'),
          tb('crop', '자르기'), tb('box', '네모 표시'), tb('arrow', '화살표'), tb('text', '글자'), tb('mosaic', '모자이크'),
          colorIn,
          h('span.sep'),
          h('label', '밝기', brightIn),
          h('label', '대비', contrastIn),
          h('span.sep'),
          h('button', { onclick: undo }, '↶ 되돌리기'),
          h('span', { style: { flex: 1 } }),
          h('button', { onclick: () => close(null) }, '취소'),
          h('button.save', { onclick: save }, '저장')),
        h('div.stage', view, hint));
      document.body.append(root);
      document.addEventListener('keydown', onKey);

      const stage = view.parentElement;
      // 화면 크기에 맞춰 캔버스 표시 크기 조정 (작은 사진은 확대, 큰 사진은 축소)
      function fit() {
        const sw = stage.clientWidth - 32, sh = stage.clientHeight - 32;
        if (sw <= 0 || sh <= 0) return;
        const s = Math.min(sw / view.width, sh / view.height);
        view.style.width = Math.floor(view.width * s) + 'px';
        view.style.height = Math.floor(view.height * s) + 'px';
      }
      window.addEventListener('resize', fit);

      setTool('box');
      refreshAdjusted();

      function onKey(e) {
        if (e.key === 'Escape') close(null);
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
      }
      function close(result) {
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('resize', fit);
        root.remove();
        resolve(result);
      }
      function setTool(t) {
        tool = t;
        Object.entries(toolBtns).forEach(([k, b]) => b.classList.toggle('on', k === t));
        hint.textContent = {
          crop: '남길 부분을 드래그하세요', box: '강조할 부분을 드래그하세요', arrow: '시작점에서 끝점으로 드래그하세요',
          text: '글자를 넣을 곳을 클릭하세요', mosaic: '가릴 부분(차량번호·얼굴 등)을 드래그하세요',
        }[t];
      }
      function pushHistory() {
        history.push(cloneCanvas(work));
        if (history.length > 25) history.shift();
      }
      // 밝기·대비를 결과에 굳힌 뒤 다른 편집을 한다
      function bake() {
        if (!bright && !contrast) return;
        work = adjusted;
        bright = contrast = 0; brightIn.value = 0; contrastIn.value = 0;
      }
      function commit(fn) {
        pushHistory();
        bake();
        work = cloneCanvas(work);
        fn(work.getContext('2d'));
        refreshAdjusted();
      }
      function undo() {
        if (!history.length) return;
        work = history.pop();
        refreshAdjusted();
      }
      function rotate(dir) {
        pushHistory(); bake();
        const c = document.createElement('canvas');
        c.width = work.height; c.height = work.width;
        const g = c.getContext('2d');
        g.translate(c.width / 2, c.height / 2);
        g.rotate((dir * Math.PI) / 2);
        g.drawImage(work, -work.width / 2, -work.height / 2);
        work = c;
        refreshAdjusted();
      }
      function refreshAdjusted() {
        if (!bright && !contrast) adjusted = work;
        else {
          adjusted = cloneCanvas(work);
          const g = adjusted.getContext('2d');
          const data = g.getImageData(0, 0, adjusted.width, adjusted.height);
          const d = data.data;
          const b = bright * 2.55;
          const c = (100 + contrast) / 100;
          for (let i = 0; i < d.length; i += 4) {
            d[i] = (d[i] - 128) * c + 128 + b;
            d[i + 1] = (d[i + 1] - 128) * c + 128 + b;
            d[i + 2] = (d[i + 2] - 128) * c + 128 + b;
          }
          g.putImageData(data, 0, 0);
        }
        draw();
      }
      function draw() {
        if (view.width !== adjusted.width || view.height !== adjusted.height) { view.width = adjusted.width; view.height = adjusted.height; fit(); }
        ctx.drawImage(adjusted, 0, 0);
        if (!drag) return;
        const r = rectOf(drag);
        if (tool === 'crop') {
          ctx.fillStyle = 'rgba(0,0,0,.5)';
          ctx.fillRect(0, 0, view.width, r.y);
          ctx.fillRect(0, r.y + r.h, view.width, view.height - r.y - r.h);
          ctx.fillRect(0, r.y, r.x, r.h);
          ctx.fillRect(r.x + r.w, r.y, view.width - r.x - r.w, r.h);
          ctx.strokeStyle = '#fff'; ctx.lineWidth = lw(); ctx.setLineDash([lw() * 3, lw() * 2]);
          ctx.strokeRect(r.x, r.y, r.w, r.h); ctx.setLineDash([]);
        } else if (tool === 'box') drawBox(ctx, r);
        else if (tool === 'arrow') drawArrow(ctx, drag);
        else if (tool === 'mosaic') { ctx.strokeStyle = '#fff'; ctx.lineWidth = lw() / 2; ctx.strokeRect(r.x, r.y, r.w, r.h); }
      }
      const lw = () => Math.max(3, Math.round(Math.max(work.width, work.height) / 300));
      function drawBox(g, r) { g.strokeStyle = color; g.lineWidth = lw(); g.strokeRect(r.x, r.y, r.w, r.h); }
      function drawArrow(g, d) {
        const w = lw();
        const ang = Math.atan2(d.y2 - d.y1, d.x2 - d.x1);
        const head = w * 5;
        g.strokeStyle = color; g.fillStyle = color; g.lineWidth = w; g.lineCap = 'round';
        g.beginPath(); g.moveTo(d.x1, d.y1);
        g.lineTo(d.x2 - Math.cos(ang) * head * 0.8, d.y2 - Math.sin(ang) * head * 0.8); g.stroke();
        g.beginPath(); g.moveTo(d.x2, d.y2);
        g.lineTo(d.x2 - head * Math.cos(ang - 0.45), d.y2 - head * Math.sin(ang - 0.45));
        g.lineTo(d.x2 - head * Math.cos(ang + 0.45), d.y2 - head * Math.sin(ang + 0.45));
        g.closePath(); g.fill();
      }
      function mosaic(g, r) {
        const cell = Math.max(8, Math.round(Math.max(work.width, work.height) / 60));
        const data = g.getImageData(r.x, r.y, r.w, r.h);
        for (let y = 0; y < r.h; y += cell) {
          for (let x = 0; x < r.w; x += cell) {
            const i = (y * r.w + x) * 4;
            g.fillStyle = `rgb(${data.data[i]},${data.data[i + 1]},${data.data[i + 2]})`;
            g.fillRect(r.x + x, r.y + y, Math.min(cell, r.w - x), Math.min(cell, r.h - y));
          }
        }
      }
      function rectOf(d) {
        const x = Math.round(Math.min(d.x1, d.x2)), y = Math.round(Math.min(d.y1, d.y2));
        return { x, y, w: Math.round(Math.abs(d.x2 - d.x1)), h: Math.round(Math.abs(d.y2 - d.y1)) };
      }
      function pos(e) {
        const b = view.getBoundingClientRect();
        const x = ((e.clientX - b.left) / b.width) * view.width;
        const y = ((e.clientY - b.top) / b.height) * view.height;
        return { x: Math.max(0, Math.min(view.width, x)), y: Math.max(0, Math.min(view.height, y)) };
      }

      view.addEventListener('pointerdown', (e) => {
        const p = pos(e);
        if (tool === 'text') { addText(p); return; }
        view.setPointerCapture(e.pointerId);
        drag = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      });
      view.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const p = pos(e); drag.x2 = p.x; drag.y2 = p.y; draw();
      });
      view.addEventListener('pointerup', () => {
        if (!drag) return;
        const d = drag; drag = null;
        const r = rectOf(d);
        const big = r.w > 8 && r.h > 8;
        if (tool === 'crop' && big) {
          pushHistory(); bake();
          const c = document.createElement('canvas');
          c.width = r.w; c.height = r.h;
          c.getContext('2d').drawImage(work, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
          work = c; refreshAdjusted();
          setTool('box');
        } else if (tool === 'box' && big) commit((g) => drawBox(g, r));
        else if (tool === 'mosaic' && big) commit((g) => mosaic(g, r));
        else if (tool === 'arrow' && Math.hypot(d.x2 - d.x1, d.y2 - d.y1) > 10) commit((g) => drawArrow(g, d));
        else draw();
      });

      function addText(p) {
        const text = prompt('넣을 글자');
        if (!text) return;
        commit((g) => {
          const size = Math.max(18, Math.round(Math.max(work.width, work.height) / 32));
          g.font = `bold ${size}px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`;
          const lines = text.split('\n');
          const pad = size * 0.35;
          const width = Math.max(...lines.map((l) => g.measureText(l).width)) + pad * 2;
          const height = lines.length * size * 1.25 + pad;
          g.fillStyle = 'rgba(255,255,255,.85)';
          g.fillRect(p.x, p.y, width, height);
          g.fillStyle = color; g.textBaseline = 'top';
          lines.forEach((l, i) => g.fillText(l, p.x + pad, p.y + pad / 2 + i * size * 1.25));
        });
      }

      function save() {
        const out = adjusted;
        out.toBlob((blob) => close(blob ? { blob, width: out.width, height: out.height } : null), 'image/jpeg', 0.9);
      }
    }
  });
}

function toCanvas(image) {
  const c = document.createElement('canvas');
  c.width = image.naturalWidth || image.width;
  c.height = image.naturalHeight || image.height;
  c.getContext('2d').drawImage(image, 0, 0);
  return c;
}
function cloneCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
