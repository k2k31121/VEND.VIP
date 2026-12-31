"use strict";
const css = k => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
function fit(cv) {
  const r = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
  const c = cv.getContext("2d");
  c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, w, h);
  return [c, w, h];
}

const MA = [[5, "#c47a00"], [20, "#b8468f"], [60, "#2b8fa3"]];  // 이동평균선
/** 종목 차트. data = [[시각, 시가, 고가, 저가, 종가, 거래량], ...] 끌어서 이동, 휠로 확대. */
class StockChart {
  /** 새 데이터. 마지막 가격은 이전 값에서 부드럽게 이동하고, fresh면 왼쪽부터 그려진다. */
  update(data, fresh) {
    const was = this.data.length ? this.data.at(-1)[4] : null, now = data.length ? data.at(-1)[4] : null;
    this.data = data; this.tween = null; this.reveal = 1; cancelAnimationFrame(this.raf);
    if (CALM.matches || now == null || (!fresh && was === now)) return this.draw();
    const t0 = performance.now(), ms = fresh ? 750 : 550;
    const go = t => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms)), e = 1 - (1 - k) ** 3;
      if (fresh) this.reveal = e; else this.tween = k < 1 ? was + (now - was) * e : null;
      this.draw();
      if (k < 1) this.raf = requestAnimationFrame(go);
    };
    go(t0);
  }
  constructor(cv, info) {
    Object.assign(this, { cv, info, data: [], mode: "line", tf: 60, count: 90, off: 0, hover: null, avg: null, tool: null, style: { c: "--ink", o: 1, b: 2.5, f: .15 }, shapes: [], past: [], ind: {}, magnet: false, picked: null });
    const pts = new Map(), xy = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    let drag = null, pinch = null;
    cv.onpointerdown = e => {
      const p = xy(e); pts.set(e.pointerId, p);
      if (e.pointerType === "mouse" || this.tool) cv.setPointerCapture(e.pointerId);
      if (pts.size === 2) {  // 두 손가락: 확대·이동
        this.shape = null; drag = null;
        const [a, b] = [...pts.values()]; this.held = null; pinch = { d: Math.abs(a[0] - b[0]) + 1, m: (a[0] + b[0]) / 2, count: this.count, off: this.off };
      } else if (this.tool && this.tool !== "move") this.begin(p, e);
      else if (this.pick(p, e)) { cv.setPointerCapture(e.pointerId); }
      else drag = { x: p[0], off: this.off };
    };
    cv.onpointermove = e => {
      const p = xy(e); if (pts.has(e.pointerId)) pts.set(e.pointerId, p);
      if (pinch && pts.size === 2) {
        const [a, b] = [...pts.values()];
        this.zoom(pinch.count * pinch.d / (Math.abs(a[0] - b[0]) + 1)); this.off = Math.round(pinch.off + ((a[0] + b[0]) / 2 - pinch.m) / this.step);
      } else if (this.shape) this.extend(p, e);
      else if (this.held) this.carry(p, e);
      else if (drag && (e.pointerType === "mouse" || this.tool)) { this.off = Math.round(drag.off + (p[0] - drag.x) / this.step); this.hover = null; }
      else {
        this.hover = p; this.snapped = this.tool && this.magnetOn(e) ? this.snap(p) : null;
        if (e.pointerType === "mouse") cv.style.cursor = this.tool && this.tool !== "move" ? "crosshair" : this.nearest(p) ? "move" : "crosshair";
      }
      this.draw();
    };
    cv.onpointerup = cv.onpointercancel = e => { pts.delete(e.pointerId); drag = null; if (pts.size < 2) pinch = null; if (this.shape) this.finish(); if (this.held) { if (this.held.moved) this.onchange(); else this.past.pop(); this.held = null; } };
    cv.onpointerleave = e => { if (!cv.hasPointerCapture(e.pointerId)) pts.delete(e.pointerId); this.hover = this.snapped = null; this.draw(); };
    // 손가락이 그림 위에 닿으면 화면을 스크롤하지 않고 그림을 옮긴다
    cv.addEventListener("touchstart", e => { if (this.held || this.tool) e.preventDefault(); }, { passive: false });
    cv.ondblclick = e => { const s = this.nearest(xy(e), 12); if (s && s.k === "memo") this.editText(s); };
    cv.oncontextmenu = e => { if (this.tool || e.ctrlKey) e.preventDefault(); };
    cv.addEventListener("wheel", e => { e.preventDefault(); this.zoom(this.count * (e.deltaY > 0 ? 1.15 : .87)); this.draw(); }, { passive: false });
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(cv);
  }
  zoom(count) { this.count = Math.min(500, Math.max(15, Math.round(count))); }

  // ---------- 그리기: 도형은 (시각, 가격)으로 저장해서 기간을 바꾸거나 확대해도 제자리에 있다 ----------
  timeAt(x) {
    const D = this.data, i = x / this.step - .5 + this.start, k = Math.max(0, Math.min(D.length - 2, Math.floor(i)));
    if (D.length < 2 || i > D.length - 1) return D.at(-1)[0] + (i - D.length + 1) * this.tf;
    return D[k][0] + (D[k + 1][0] - D[k][0]) * (i - k);
  }
  xOf(t) {
    const D = this.data, n = D.length; let i;
    if (n < 2 || t >= D[n - 1][0]) i = n - 1 + (t - D[n - 1][0]) / this.tf;
    else if (t < D[0][0]) i = (t - D[0][0]) / this.tf;
    else { let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (D[m][0] <= t) a = m; else b = m; } i = a + (t - D[a][0]) / (D[b][0] - D[a][0]); }
    return (i - this.start + .5) * this.step;
  }
  /** Ctrl(맥은 ⌘)을 누르는 동안 자석이 켜진다. 자석 버튼이 켜져 있으면 반대로 꺼진다. */
  magnetOn(e) { return this.magnet !== (e.ctrlKey || e.metaKey); }
  /** 가장 가까운 봉의 시가·고가·저가·종가 중 가까운 값에 붙인다. */
  snap([x, y]) {
    const i = Math.max(0, Math.min(this.data.length - 1, Math.round(x / this.step - .5) + this.start)), k = this.data[i];
    const v = (this.mode === "line" ? [k[4]] : k.slice(1, 5)).reduce((a, b) => Math.abs(this.yOf(b) - y) < Math.abs(this.yOf(a) - y) ? b : a);
    return [k[0], v];
  }
  /** Shift: 시작점에서 가로·세로·45도로 맞춘다. */
  straight([x, y], from) {
    const [a, b] = [this.xOf(from[0]), this.yOf(from[1])], d = Math.hypot(x - a, y - b), r = Math.round(Math.atan2(y - b, x - a) / (Math.PI / 4)) * Math.PI / 4;
    return [a + Math.cos(r) * d, b + Math.sin(r) * d];
  }
  point(p, e, from) {
    this.snapped = null;
    if (this.magnetOn(e)) return this.snapped = this.snap(p);
    if (from && e.shiftKey) p = this.straight(p, from);
    return [this.timeAt(p[0]), this.priceAt(p[1])];
  }
  // ---------- 고르기·옮기기 ----------
  editText(s) { this.held = null; this.onmemo(s.text, text => { this.remember(); s.text = text; this.onchange(); this.draw(); }); }
  remember() { this.past.push(JSON.stringify(this.shapes)); if (this.past.length > 60) this.past.shift(); }
  undo() { if (this.past.length) { this.shapes = JSON.parse(this.past.pop()); this.picked = null; this.onchange(); this.draw(); this.onpick(); } }
  remove(s) { this.remember(); this.shapes = this.shapes.filter(x => x !== s); this.picked = null; this.onchange(); this.draw(); this.onpick(); }
  nearest(p, r = 10) {
    const a = this.shapes.map(s => [this.distance(s, p), s]).filter(x => x[0] < r).sort((a, b) => a[0] - b[0])[0];
    return a ? a[1] : null;
  }
  pick(p, e) {
    const r = e.pointerType === "mouse" ? 10 : 22, s0 = this.picked;
    const end = s => s && !["pen", "h"].includes(s.k) ? s.p.findIndex(([t, v]) => Math.hypot(this.xOf(t) - p[0], this.yOf(v) - p[1]) < r + 2) : -1;
    const s = end(s0) >= 0 ? s0 : this.nearest(p, r);
    this.picked = s; this.draw(); if (s !== s0) this.onpick();
    if (!s) return false;
    this.remember(); this.held = { s, i: end(s), p, was: s.p.map(q => [...q]), moved: false };
    return true;
  }
  carry(p, e) {
    const { s, i, was } = this.held; this.held.moved = true;
    if (i >= 0) { s.p[i] = this.point(p, e, s.p[1 - i]); return; }  // 끝점만 옮긴다
    let dx = p[0] - this.held.p[0], dy = p[1] - this.held.p[1];
    const x = was.map(([t]) => this.xOf(t)), y = was.map(([, v]) => this.yOf(v));
    if (this.magnetOn(e)) { const [t, v] = this.snapped = this.snap([x[0] + dx, y[0] + dy]); dx = this.xOf(t) - x[0]; dy = this.yOf(v) - y[0]; } else this.snapped = null;
    s.p = was.map((_, j) => [this.timeAt(x[j] + dx), this.priceAt(y[j] + dy)]);
  }
  begin(p, e) {
    if (!this.data.length) return;
    this.picked = null;
    if (this.tool === "erase") {
      const s = this.nearest(p, 18); if (s) this.remove(s);
      return;
    }
    const a = this.point(p, e);
    const one = ["pen", "h", "memo"].includes(this.tool);
    this.shape = { k: this.tool, ...this.style, p: one ? [a] : [a, a] }; this.px = p; this.far = 0;
  }
  extend(p, e) {
    const s = this.shape, d = Math.hypot(p[0] - this.px[0], p[1] - this.px[1]);
    this.far = Math.max(this.far, d);
    if (s.k === "pen") { if (d > 3 && s.p.length < 600) { s.p.push([this.timeAt(p[0]), this.priceAt(p[1])]); this.px = p; } }
    else if (s.k === "h" || s.k === "memo") s.p[0] = this.point(p, e);
    else s.p[1] = this.point(p, e, s.p[0]);
  }
  finish() {
    const s = this.shape; this.shape = this.snapped = null;
    if (s.k === "memo") {
      this.onmemo("", text => { s.text = text; this.remember(); this.shapes.push(s); this.picked = s; this.onchange(); this.ondone(); });
      return this.draw();
    }
    if (s.k === "h" || (s.k === "pen" ? s.p.length > 1 : this.far > 6)) { this.remember(); this.shapes.push(s); this.picked = s.k === "pen" ? null : s; this.onchange(); if (s.k !== "pen") this.ondone(); }  // 실수로 톡 누른 것은 버린다
    this.draw();
  }
  distance(s, [x, y]) {
    const P = s.p.map(([t, v]) => [this.xOf(t), this.yOf(v)]);
    const seg = ([a, b], [c, d]) => { const l = (c - a) ** 2 + (d - b) ** 2 || 1, k = Math.max(0, Math.min(1, ((x - a) * (c - a) + (y - b) * (d - b)) / l)); return Math.hypot(x - a - k * (c - a), y - b - k * (d - b)); };
    if (s.k === "h") return Math.abs(y - P[0][1]);
    if (s.k === "memo") return x > P[0][0] - 8 && x < P[0][0] + (s.w || 60) + 8 && Math.abs(y - P[0][1]) < this.fontOf(s) ? 0 : 999;
    if (s.k === "rect" || s.k === "fib") { const [[a, b], [c, d]] = P, inside = (x - a) * (x - c) < 0 && (y - b) * (y - d) < 0;
      if (inside && (this.tool === "move" || s === this.picked)) return 6;  // 안쪽을 잡아도 옮겨진다
      return Math.min(seg([a, b], [c, b]), seg([c, b], [c, d]), seg([c, d], [a, d]), seg([a, d], [a, b])); }
    return P.length < 2 ? 999 : Math.min(...P.slice(1).map((q, i) => seg(P[i], q)));
  }
  fontOf(s) { return 9 + (s.b ?? 2.5) * 2.4; }
  paint(c, s, pw) {
    const P = s.p.map(([t, v]) => [this.xOf(t), this.yOf(v)]), col = s.c[0] === "#" ? s.c : css(s.c), [a, b] = P, o = s.o ?? 1, fat = s.b ?? 2.5;
    c.save(); c.globalAlpha = o; c.strokeStyle = c.fillStyle = col; c.lineWidth = fat; c.lineJoin = c.lineCap = "round"; c.beginPath();
    if (s.k === "h") {
      c.moveTo(0, a[1]); c.lineTo(pw, a[1]); c.stroke(); c.textAlign = "left"; c.fillText(won(s.p[0][1]), 6, a[1] - 9);
    } else if (s.k === "rect") {
      const box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
      c.roundRect(...box, Math.min(8, box[2] / 2, box[3] / 2)); c.globalAlpha = o * (s.f ?? .15); c.fill(); c.globalAlpha = o; c.stroke();
    } else if (s.k === "fib") {
      const l = Math.min(a[0], b[0]), r = Math.max(a[0], b[0]); c.textAlign = "left"; c.lineWidth = fat * .6;
      for (const f of [0, .236, .382, .5, .618, 1]) {
        const v = s.p[1][1] + (s.p[0][1] - s.p[1][1]) * f, y = this.yOf(v);
        c.beginPath(); c.moveTo(l, y); c.lineTo(Math.max(r, l + 60), y); c.stroke(); c.fillText(`${+(f * 100).toFixed(1)}%  ${n(v)}`, l + 4, y - 8);
      }
    } else if (s.k === "memo") {
      const z = this.fontOf(s), h = z * 1.7; c.textAlign = "left"; c.font = `700 ${z}px "Pretendard Variable",sans-serif`;
      s.w = c.measureText(s.text || "글자").width + z * 1.2;
      c.roundRect(a[0], a[1] - h / 2, s.w, h, h / 2); c.globalAlpha = o * (s.f ?? .15); c.fill(); c.globalAlpha = o; c.fillText(s.text || "글자", a[0] + z * .6, a[1] + 1);
      if (s === this.picked) { c.lineWidth = 1.5; c.setLineDash([4, 4]); c.stroke(); c.setLineDash([]); }
    } else { P.forEach(q => c.lineTo(...q)); c.stroke(); }
    c.globalAlpha = 1;
    if (s === this.picked && s.k !== "memo") for (const q of s.k === "pen" ? [P[0], P.at(-1)] : s.k === "h" ? [[pw / 2, a[1]]] : P) {
      c.beginPath(); c.arc(q[0], q[1], 6, 0, 7); c.fillStyle = css("--card"); c.fill(); c.lineWidth = 2.4; c.stroke();
    }
    c.restore();
  }
  label(t, full) {
    const d = new Date(t * 1000);
    if (this.tf === 86400) return d.toLocaleDateString("ko-KR", { ...TZ, month: "numeric", day: "numeric" });
    return d.toLocaleString("ko-KR", { ...TZ, ...(full || this.tf === 3600 ? { month: "numeric", day: "numeric" } : {}), hour: "2-digit", minute: "2-digit", hour12: false });
  }
  draw() {
    const [c, W, H] = fit(this.cv);
    let D = this.data;
    if (D.length && this.tween != null) { const z = D.at(-1), p = this.tween; D = [...D.slice(0, -1), [z[0], z[1], Math.max(z[1], p), Math.min(z[1], p), p, z[5]]]; }
    if (!D.length || !W) return;
    this.off = Math.max(-Math.floor(Math.min(40, this.count / 2)), Math.min(this.off, D.length - Math.min(D.length, this.count)));
    const end = D.length - this.off, from = this.start = Math.max(0, end - this.count), v = D.slice(from, end);
    const line = this.mode === "line", bottom = 24, volH = 44, ph = H - bottom - volH - 12, top = 10;
    let lo = Infinity, hi = -Infinity, vm = 1;
    for (const k of v) { lo = Math.min(lo, line ? k[4] : k[3]); hi = Math.max(hi, line ? k[4] : k[2]); vm = Math.max(vm, k[5]); }
    const pad = (hi - lo) * .08 || Math.max(1, hi * .01); lo -= pad; hi += pad;
    c.font = '500 12px "Pretendard Variable",sans-serif';
    const pw = W - Math.max(c.measureText(n(hi)).width, c.measureText(n(D.at(-1)[4])).width + 8) - 10;
    const step = this.step = pw / Math.max(v.length + Math.max(0, -this.off), 20), X = i => (i + .5) * step, Y = p => top + (hi - p) / (hi - lo) * (ph - top);
    this.yOf = Y; this.priceAt = y => hi - (y - top) / (ph - top) * (hi - lo);
    const up = css("--up"), dn = css("--down"), sub = css("--faint"), grid = css("--line");
    c.textBaseline = "middle"; c.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      const p = lo + (hi - lo) * (i + .5) / 4;
      c.strokeStyle = grid; c.beginPath(); c.moveTo(0, Y(p)); c.lineTo(pw, Y(p)); c.stroke();
      c.fillStyle = sub; c.textAlign = "left"; if (Math.abs(Y(p) - Y(D.at(-1)[4])) > 16) c.fillText(n(p), pw + 8, Y(p));
    }
    c.textAlign = "center"; c.fillStyle = sub;
    const every = Math.ceil(80 / step);
    for (let i = Math.floor(every / 2); i < v.length; i += every) if (X(i) > 24 && X(i) < pw - 24) c.fillText(this.label(v[i][0]), X(i), H - 9);
    const bw = Math.max(1, Math.min(14, step * .68));
    const shown = this.reveal ?? 1;
    c.save(); if (shown < 1) { c.beginPath(); c.rect(0, 0, pw * shown, H); c.clip(); }
    v.forEach((k, i) => {
      const col = k[4] >= k[1] ? up : dn;
      if (k[5]) { c.globalAlpha = .35; c.fillStyle = col; const h = Math.max(2, k[5] / vm * volH); c.beginPath(); c.roundRect(X(i) - bw / 2, H - bottom - h, bw, h, Math.min(4, bw / 2)); c.fill(); c.globalAlpha = 1; }
      if (line) return;
      c.strokeStyle = c.fillStyle = col;
      c.beginPath(); c.moveTo(X(i), Y(k[2])); c.lineTo(X(i), Y(k[3])); c.stroke();
      c.beginPath(); c.roundRect(X(i) - bw / 2, Math.min(Y(k[1]), Y(k[4])), bw, Math.max(1.5, Math.abs(Y(k[1]) - Y(k[4]))), Math.min(4, bw / 2)); c.fill();
    });
    if (line) {
      const col = v.at(-1)[4] >= v[0][4] ? up : dn;
      c.beginPath(); v.forEach((k, i) => i ? c.lineTo(X(i), Y(k[4])) : c.moveTo(X(i), Y(k[4])));
      c.strokeStyle = col; c.lineWidth = 3.2; c.lineJoin = c.lineCap = "round"; c.stroke();
      c.lineTo(X(v.length - 1), ph + 8); c.lineTo(X(0), ph + 8); c.closePath();
      const gr = c.createLinearGradient(0, top, 0, ph + 8); gr.addColorStop(0, col); gr.addColorStop(1, "transparent");
      c.globalAlpha = .16; c.fillStyle = gr; c.fill(); c.globalAlpha = 1;
      c.beginPath(); c.arc(X(v.length - 1), Y(v.at(-1)[4]), 5.5, 0, 7); c.fillStyle = col; c.fill(); c.lineWidth = 1;
    }
    c.restore();
    if (this.dot) {  // 지금 가격에서 맥박처럼 퍼지는 점
      const z = v.at(-1);
      this.dot.style.cssText = `transform:translate(${X(v.length - 1)}px,${Y(z[4])}px);color:${z[4] >= (line ? v[0][4] : z[1]) ? up : dn};opacity:${this.off <= 0 && shown === 1 ? 1 : 0}`;
    }
    // 지표
    c.save(); c.beginPath(); c.rect(0, 0, pw, ph + 8); c.clip(); c.lineWidth = 1.6;
    const mean = (i, k) => { let s = 0; for (let j = i - k + 1; j <= i; j++) s += D[j][4]; return s / k; };
    const curve = (k, col, f) => { c.strokeStyle = col; c.beginPath(); for (let i = Math.max(from, k - 1); i < Math.min(end, D.length); i++) c.lineTo(X(i - from), Y(f(i))); c.stroke(); };
    if (this.ind.ma) for (const [k, col] of MA) curve(k, col, i => mean(i, k));
    if (this.ind.bb) for (const m of [-2, 2]) curve(20, "#8a78b8", i => { const a = mean(i, 20); let s = 0; for (let j = i - 19; j <= i; j++) s += (D[j][4] - a) ** 2; return a + m * Math.sqrt(s / 20); });
    c.lineWidth = 1; c.restore();
    if (this.avg && this.avg > lo && this.avg < hi) {
      c.setLineDash([5, 4]); c.strokeStyle = sub; c.beginPath(); c.moveTo(0, Y(this.avg)); c.lineTo(pw, Y(this.avg)); c.stroke(); c.setLineDash([]);
      c.textAlign = "left"; c.fillStyle = sub; c.fillText("내 평균 " + n(this.avg), 4, Y(this.avg) - 9);
    }
    c.save(); c.beginPath(); c.rect(0, 0, pw, H - bottom); c.clip();
    for (const s of this.shape ? [...this.shapes, this.shape] : this.shapes) this.paint(c, s, pw);
    c.restore();
    const last = D.at(-1)[4];
    if (last > lo && last < hi) {
      c.fillStyle = css("--ink"); c.beginPath(); c.roundRect(pw + 3, Y(last) - 10, W - pw - 3, 20, 10); c.fill();
      c.fillStyle = css("--card"); c.textAlign = "left"; c.fillText(n(last), pw + 8, Y(last));
    }
    let k = v.at(-1);
    if (this.hover && this.hover[0] < pw) {
      const [hx, hy] = this.hover, i = Math.max(0, Math.min(v.length - 1, Math.floor(hx / step)));
      if (hy > top && hy < ph) {  // 십자선의 가격
        c.strokeStyle = sub; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(0, hy); c.lineTo(pw, hy); c.stroke(); c.setLineDash([]);
        c.fillStyle = css("--main"); c.beginPath(); c.roundRect(pw + 3, hy - 10, W - pw - 3, 20, 10); c.fill();
        c.fillStyle = css("--on-main"); c.textAlign = "left"; c.fillText(n(this.priceAt(hy)), pw + 8, hy);
      } k = v[i];
      c.strokeStyle = sub; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(i), 0); c.lineTo(X(i), H - bottom); c.stroke(); c.setLineDash([]);
      c.beginPath(); c.arc(X(i), Y(k[4]), 4, 0, 7); c.fillStyle = css("--ink"); c.fill();
    }
    if (this.snapped) {  // 자석이 붙은 자리
      c.beginPath(); c.arc(this.xOf(this.snapped[0]), Y(this.snapped[1]), 8, 0, 7); c.strokeStyle = css("--sun"); c.lineWidth = 3.5; c.stroke(); c.lineWidth = 1;
    }
    const key = this.ind.ma ? MA.map(([k, col]) => html`<b style="color:${col}">평균 ${k}</b>`) : "";
    put(this.info, line ? html`<span>${this.label(k[0], true)}</span><b>${won(k[4])}</b><span>거래량 ${n(k[5])}주</span>${key}` :
      html`<span>${this.label(k[0], true)}</span><span>시 ${n(k[1])}</span><span>고 ${n(k[2])}</span><span>저 ${n(k[3])}</span><b>종 ${n(k[4])}</b><span>거래량 ${n(k[5])}주</span>${key}`);
  }
}

function drawSparks(data) {
  document.querySelectorAll("canvas.spark").forEach(cv => {
    const a = data[cv.dataset.id]; if (!a || a.length < 2) return;
    const [c, W, H] = fit(cv), lo = Math.min(...a), hi = Math.max(...a);
    c.beginPath(); a.forEach((p, i) => c.lineTo(2 + i / (a.length - 1) * (W - 4), 3 + (hi - p) / (hi - lo || 1) * (H - 6)));
    c.strokeStyle = css(a.at(-1) >= a[0] ? "--up" : "--down"); c.lineWidth = 1.8; c.lineJoin = "round"; c.stroke();
  });
}

/** 관리자가 손으로 그리는 차트. points = 시작가 대비 % (101칸) */
class DrawPad {
  constructor(cv, price) {
    Object.assign(this, { cv, price, range: 20, points: [] }); this.clear();
    let prev = null;
    const move = e => {
      const r = cv.getBoundingClientRect();
      const i = Math.max(1, Math.min(100, Math.round((e.clientX - r.left) / r.width * 100)));
      const v = Math.max(-99, Math.max(-1, Math.min(1, 1 - (e.clientY - r.top) / r.height * 2)) * this.range);
      const a = prev || [i, v], s = Math.sign(i - a[0]);
      for (let j = a[0]; ; j += s) { this.points[j] = j === i ? v : a[1] + (v - a[1]) * (j - a[0]) / (i - a[0]); if (j === i) break; }
      if (!this.end || i > this.end) this.end = i;
      for (let j = this.end + 1; j <= 100; j++) this.points[j] = this.points[this.end];  // 안 그린 뒤쪽은 마지막 값 유지
      if (!this.start || i < this.start) { this.start = i; }
      for (let j = 0; j < this.start; j++) this.points[j] = this.points[this.start] * j / this.start;
      prev = [i, v]; this.draw();
    };
    cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); prev = null; this.down = true; move(e); };
    cv.onpointermove = e => this.down && move(e);
    cv.onpointerup = cv.onpointercancel = () => { this.down = false; };
    new ResizeObserver(() => this.draw()).observe(cv);
  }
  clear() { this.points = Array(101).fill(0); this.end = this.start = 0; this.draw(); }
  draw() {
    const [c, W, H] = fit(this.cv), Y = p => H / 2 * (1 - Math.max(-1, Math.min(1, p / this.range)));
    c.font = '500 12px "Pretendard Variable",sans-serif'; c.textBaseline = "middle";
    for (const f of [.75, .5, 0, -.5, -.75]) {
      const p = this.range * f;
      c.strokeStyle = css(f ? "--line" : "--faint"); c.beginPath(); c.moveTo(0, Y(p)); c.lineTo(W, Y(p)); c.stroke();
      c.fillStyle = css("--faint"); c.fillText(`${p > 0 ? "+" : ""}${p}%  ${n(this.price * (1 + p / 100))}원`, 10, Y(p) - 9);
    }
    c.beginPath(); this.points.forEach((p, i) => c.lineTo(i / 100 * W, Y(p)));
    c.strokeStyle = css(this.points[100] >= 0 ? "--up" : "--down"); c.lineWidth = 3; c.lineJoin = c.lineCap = "round"; c.stroke(); c.lineWidth = 1;
  }
}
