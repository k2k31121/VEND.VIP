"use strict";
const css = k => getComputedStyle(document.documentElement).getPropertyValue(k).trim();
function fit(cv) {
  const r = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
  const c = cv.getContext("2d");
  c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, w, h);
  return [c, w, h];
}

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
    Object.assign(this, { cv, info, data: [], mode: "line", tf: 60, count: 90, off: 0, hover: null, avg: null });
    let drag = null;
    const at = e => e.clientX - cv.getBoundingClientRect().left;
    cv.onpointerdown = e => { drag = { x: at(e), off: this.off }; if (e.pointerType === "mouse") cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = e => {
      if (drag && e.pointerType === "mouse") { this.off = Math.round(drag.off + (at(e) - drag.x) / this.step); this.hover = null; }
      else this.hover = at(e);
      this.draw();
    };
    cv.onpointerup = cv.onpointercancel = () => { drag = null; };
    cv.onpointerleave = () => { this.hover = null; this.draw(); };
    cv.addEventListener("wheel", e => {
      e.preventDefault(); this.count = Math.min(400, Math.max(20, Math.round(this.count * (e.deltaY > 0 ? 1.15 : .87)))); this.draw();
    }, { passive: false });
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(cv);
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
    this.off = Math.max(0, Math.min(this.off, D.length - Math.min(D.length, this.count)));
    const end = D.length - this.off, v = D.slice(Math.max(0, end - this.count), end);
    const line = this.mode === "line", bottom = 24, volH = 44, ph = H - bottom - volH - 12, top = 10;
    let lo = Infinity, hi = -Infinity, vm = 1;
    for (const k of v) { lo = Math.min(lo, line ? k[4] : k[3]); hi = Math.max(hi, line ? k[4] : k[2]); vm = Math.max(vm, k[5]); }
    const pad = (hi - lo) * .08 || Math.max(1, hi * .01); lo -= pad; hi += pad;
    c.font = '500 12px "Pretendard Variable",sans-serif';
    const pw = W - Math.max(c.measureText(n(hi)).width, c.measureText(n(D.at(-1)[4])).width + 8) - 10;
    const step = this.step = pw / Math.max(v.length, 20), X = i => (i + .5) * step, Y = p => top + (hi - p) / (hi - lo) * (ph - top);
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
      this.dot.style.cssText = `transform:translate(${X(v.length - 1)}px,${Y(z[4])}px);color:${z[4] >= (line ? v[0][4] : z[1]) ? up : dn};opacity:${!this.off && shown === 1 ? 1 : 0}`;
    }
    if (this.avg && this.avg > lo && this.avg < hi) {
      c.setLineDash([5, 4]); c.strokeStyle = sub; c.beginPath(); c.moveTo(0, Y(this.avg)); c.lineTo(pw, Y(this.avg)); c.stroke(); c.setLineDash([]);
      c.textAlign = "left"; c.fillStyle = sub; c.fillText("내 평균 " + n(this.avg), 4, Y(this.avg) - 9);
    }
    const last = D.at(-1)[4];
    if (last > lo && last < hi) {
      c.fillStyle = css("--ink"); c.beginPath(); c.roundRect(pw + 3, Y(last) - 10, W - pw - 3, 20, 10); c.fill();
      c.fillStyle = css("--card"); c.textAlign = "left"; c.fillText(n(last), pw + 8, Y(last));
    }
    let k = v.at(-1);
    if (this.hover != null && this.hover < pw) {
      const i = Math.max(0, Math.min(v.length - 1, Math.floor(this.hover / step))); k = v[i];
      c.strokeStyle = sub; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(i), 0); c.lineTo(X(i), H - bottom); c.stroke(); c.setLineDash([]);
      c.beginPath(); c.arc(X(i), Y(k[4]), 4, 0, 7); c.fillStyle = css("--ink"); c.fill();
    }
    put(this.info, line ? html`<span>${this.label(k[0], true)}</span><b>${won(k[4])}</b><span>거래량 ${n(k[5])}주</span>` :
      html`<span>${this.label(k[0], true)}</span><span>시 ${n(k[1])}</span><span>고 ${n(k[2])}</span><span>저 ${n(k[3])}</span><b>종 ${n(k[4])}</b><span>거래량 ${n(k[5])}주</span>`);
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
