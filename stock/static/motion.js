"use strict";
// 움직임 모음. 기기에서 '동작 줄이기'를 켜면 모두 멈춘다.
const CALM = matchMedia("(prefers-reduced-motion: reduce)");
const SPRING = "cubic-bezier(.3,1.45,.45,1)", SOFT = "cubic-bezier(.22,.9,.3,1)";
const play = (el, frames, ms, ease = SOFT, opt = {}) => CALM.matches ? null : el.animate(frames, { duration: ms, easing: ease, ...opt });

/** 선택 표시가 이전 자리에서 새 자리로 미끄러진다. 대상: [data-g="이름"] 안의 .on */
const GLIDE = {};
function glide(root = document) {
  const boxes = [...root.querySelectorAll("[data-g]")];
  if (root.matches && root.matches("[data-g]")) boxes.push(root);
  for (const b of boxes) {
    let t = [...b.children].find(x => x.className === "thumb");
    const on = b.querySelector(":scope > .on");
    if (!on || !on.offsetWidth) { if (t) t.remove(); continue; }
    const now = [on.offsetLeft, on.offsetTop, on.offsetWidth, on.offsetHeight], was = GLIDE[b.dataset.g];
    if (!t) { t = document.createElement("i"); t.className = "thumb"; t.setAttribute("aria-hidden", "true"); b.prepend(t); }
    const place = ([x, y, w, h]) => ({ transform: `translate(${x}px,${y}px)`, width: w + "px", height: h + "px" });
    Object.assign(t.style, place(now));
    if (was && was.join() !== now.join()) play(t, [place(was), place(now)], 420, "cubic-bezier(.3,1.25,.4,1)");
    GLIDE[b.dataset.g] = now;
  }
}
addEventListener("resize", () => glide());

/** 숫자가 굴러가며 바뀐다. */
const ROLL = {};
const roll = (key, v, text) => html`<span class="roll" data-roll="${key}" data-v="${v}">${text}</span>`;
function rolls(root) {
  root.querySelectorAll("[data-roll]").forEach(el => {
    const k = el.dataset.roll, v = +el.dataset.v, text = el.textContent, was = ROLL[k];
    ROLL[k] = { v, text };
    if (!was || was.text === text || CALM.matches || !el.offsetWidth) return;
    const up = v >= was.v, old = was.text.padStart(text.length).slice(-text.length);
    el.textContent = "";
    [...text].forEach((c, i) => {
      const s = document.createElement("span"); s.textContent = c; el.append(s);
      if (c === old[i] || !/\d/.test(c)) return;
      s.className = "digit";
      const o = document.createElement("i"); o.textContent = old[i]; o.setAttribute("aria-hidden", "true"); s.append(o);
      o.style.top = up ? "-100%" : "100%";
      s.animate([{ transform: `translateY(${up ? 100 : -100}%)` }, { transform: "none" }], { duration: 480 + i * 30, easing: SOFT });
    });
    setTimeout(() => { if (el.isConnected) el.textContent = text; }, 900);
  });
  // 가격이 바뀐 줄은 잠깐 물든다
  root.querySelectorAll("[data-flash]").forEach(el => {
    const k = "f" + el.dataset.flash, v = +el.dataset.v, was = ROLL[k]; ROLL[k] = v;
    if (was != null && was !== v) play(el, [{ backgroundColor: css(v > was ? "--up-soft" : "--down-soft") }, { backgroundColor: "transparent" }], 900, "ease-out");
  });
}

/** 축하: 누른 자리에서 동그라미가 퍼진다. */
let tap = null;
addEventListener("pointerdown", e => { tap = [e.clientX, e.clientY]; }, true);
function cheer() {
  if (CALM.matches) return;
  const [x, y] = tap || [innerWidth / 2, innerHeight * .6], box = document.createElement("div"), C = ["--sun", "--main", "--up", "--down"];
  box.className = "burst"; box.style.cssText = `left:${x}px;top:${y}px`;
  document.body.append(box);
  for (let i = 0; i < 22; i++) {
    const p = document.createElement("i"), a = Math.PI * 2 * i / 22 + Math.random() * .4, d = 70 + Math.random() * 120, s = 8 + Math.random() * 14;
    p.style.cssText = `width:${s}px;height:${s}px;background:var(${C[i % 4]})`; box.append(p);
    const tx = Math.cos(a) * d, ty = Math.sin(a) * d - 60;
    p.animate([{ transform: "scale(.2)", opacity: 1 }, { transform: `translate(${tx}px,${ty}px)`, opacity: 1, offset: .45, easing: "ease-in" },
      { transform: `translate(${tx * 1.15}px,${ty + 170}px) scale(.5)`, opacity: 0 }], { duration: 1000 + Math.random() * 400, easing: "cubic-bezier(.1,.8,.3,1)", fill: "forwards" });
  }
  setTimeout(() => box.remove(), 1500);
}

/** 손잡이를 아래로 끌어서 닫기 (모바일) */
function dragClose(sheet, handle, close) {
  let y0 = null, dy = 0, t0 = 0;
  handle.addEventListener("pointerdown", e => {
    if (innerWidth > 860) return;
    y0 = e.clientY; dy = 0; t0 = e.timeStamp; handle.setPointerCapture(e.pointerId); sheet.style.transition = "none";
  });
  handle.addEventListener("pointermove", e => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)`; });
  const end = e => {
    if (y0 == null) return;
    y0 = null; sheet.style.transition = "";
    const away = e.type === "pointerup" && (dy > 110 || (dy > 30 && dy / (e.timeStamp - t0) > .6));
    sheet.style.transform = "";
    if (away) close(dy); else if (dy) play(sheet, [{ transform: `translateY(${dy}px)` }, { transform: "none" }], 300);
  };
  handle.addEventListener("pointerup", end); handle.addEventListener("pointercancel", end);
}

/** 버블 시장: 많이 움직인 종목일수록 큰 방울. 끌어서 던질 수 있고, 누르면 종목으로 간다. */
class Bubbles {
  constructor(box) {
    this.box = box; this.b = new Map(); this.raf = 0; this.seen = true; this.loop = this.loop.bind(this);
    this.wakeUp = () => this.wake();
    this.ro = new ResizeObserver(() => { this.size(); this.wake(); }); this.ro.observe(box);
    this.io = new IntersectionObserver(e => { this.seen = e.at(-1).isIntersecting; this.wake(); }); this.io.observe(box);
    document.addEventListener("visibilitychange", this.wakeUp); CALM.addEventListener("change", this.wakeUp);
  }
  stop() {
    this.dead = true; cancelAnimationFrame(this.raf); this.ro.disconnect(); this.io.disconnect();
    document.removeEventListener("visibilitychange", this.wakeUp); CALM.removeEventListener("change", this.wakeUp);
  }
  set(stocks) {
    this.stocks = [...stocks].sort((x, y) => Math.abs(y.rate) - Math.abs(x.rate)).slice(0, 14);
    for (const [id, b] of this.b) if (!this.stocks.some(s => s.id === id)) { b.el.remove(); this.b.delete(id); }
    const W = this.box.clientWidth || 340, H = this.box.clientHeight || 340;
    for (const s of this.stocks) {
      let b = this.b.get(s.id);
      if (!b) {
        const el = document.createElement("a"), a = this.b.size * 2.4;
        el.className = "bubble"; el.href = "#/s/" + s.id; el.draggable = false;
        b = { el, x: W / 2 + Math.cos(a) * W * .3, y: H / 2 + Math.sin(a) * H * .3, vx: 0, vy: 0, r: 4, goal: 40, p: a };
        this.grab(b); this.box.append(el); this.b.set(s.id, b);
      }
      b.el.dataset.t = s.rate > 0 ? "up" : s.rate < 0 ? "down" : "flat";
      b.el.style.setProperty("--k", Math.round(14 + Math.min(1, Math.abs(s.rate) / 12) * 26) + "%");
      put(b.el, html`<b>${s.name}</b><span>${rate(s.rate)}</span>`);
    }
    this.size(); this.wake();
  }
  size() {
    const W = this.box.clientWidth, H = this.box.clientHeight; if (!W || !this.stocks) return;
    const w = this.stocks.map(s => 1 + Math.min(2, Math.sqrt(Math.abs(s.rate)) * .5));
    const k = Math.sqrt(W * H * .58 / Math.PI / w.reduce((a, v) => a + v * v, 0));
    this.stocks.forEach((s, i) => { this.b.get(s.id).goal = Math.max(26, Math.min(k * w[i], H * .28, W * .22)); });
  }
  grab(b) {
    let g = null, moved = 0;
    b.el.onpointerdown = e => { g = { x: e.clientX, y: e.clientY, t: e.timeStamp }; moved = 0; b.hold = true; };
    b.el.onpointermove = e => {
      if (!g) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y, dt = Math.max(8, e.timeStamp - g.t);
      moved += Math.hypot(dx, dy); if (moved > 6 && !b.el.hasPointerCapture(e.pointerId)) b.el.setPointerCapture(e.pointerId);
      b.x += dx; b.y += dy; b.vx = dx / dt * 14; b.vy = dy / dt * 14; g = { x: e.clientX, y: e.clientY, t: e.timeStamp }; this.wake();
    };
    const drop = () => { g = null; b.hold = false; };
    b.el.onpointerup = b.el.onpointercancel = drop;
    b.el.onpointerleave = e => { if (!b.el.hasPointerCapture(e.pointerId)) drop(); };
    b.el.onclick = e => { if (moved > 6) e.preventDefault(); };
  }
  step(t) {
    const W = this.box.clientWidth, H = this.box.clientHeight, a = [...this.b.values()];
    for (const b of a) {
      b.r += (b.goal - b.r) * .08;
      if (b.hold) continue;
      b.vx = (b.vx + (W / 2 - b.x) * .0001 + Math.sin(t / 2100 + b.p) * .012) * .985;
      b.vy = (b.vy + (H / 2 - b.y) * .0002 + Math.cos(t / 1700 + b.p * 2) * .012) * .985;
      const v = Math.hypot(b.vx, b.vy); if (v > 14) { b.vx *= 14 / v; b.vy *= 14 / v; }
      b.x += b.vx; b.y += b.vy;
    }
    for (let n = 0; n < 4; n++) {
      for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
        const p = a[i], q = a[j], dx = q.x - p.x || .01, dy = q.y - p.y, d = Math.hypot(dx, dy), o = (p.r + q.r + 3 - d) / 2;
        if (o <= 0) continue;
        const nx = dx / d, ny = dy / d, sp = p.hold ? 0 : q.hold ? 1 : q.r * q.r / (p.r * p.r + q.r * q.r), sq = 1 - sp;
        p.x -= nx * o * sp; p.y -= ny * o * sp; q.x += nx * o * sq; q.y += ny * o * sq;
        const rel = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
        if (rel < 0) { p.vx += nx * rel * sp; p.vy += ny * rel * sp; q.vx -= nx * rel * sq; q.vy -= ny * rel * sq; }
      }
      for (const b of a) {
        if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * .6; } else if (b.x > W - b.r) { b.x = W - b.r; b.vx = -Math.abs(b.vx) * .6; }
        if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy) * .6; } else if (b.y > H - b.r) { b.y = H - b.r; b.vy = -Math.abs(b.vy) * .6; }
      }
    }
  }
  paint() {
    for (const b of this.b.values()) {
      const d = Math.round(b.r * 2), v = Math.min(.09, Math.hypot(b.vx, b.vy) * .012), a = Math.atan2(b.vy, b.vx);
      if (b.d !== d) { b.d = d; Object.assign(b.el.style, { width: d + "px", height: d + "px", fontSize: Math.max(9.5, Math.min(18, d / 6.4)) + "px" }); }
      // 빠를수록 진행 방향으로 살짝 늘어난다
      b.el.style.transform = `translate(${b.x - b.r}px,${b.y - b.r}px) rotate(${a}rad) scale(${1 + v},${1 - v}) rotate(${-a}rad)`;
    }
  }
  wake() {
    if (this.dead || this.raf || !this.box.clientWidth) return;
    if (CALM.matches) { for (let i = 0; i < 260; i++) this.step(0); this.paint(); return; }
    if (this.seen && !document.hidden) { this.last = 0; this.raf = requestAnimationFrame(this.loop); }
  }
  loop(t) {
    this.raf = 0;
    if (!this.seen || document.hidden || CALM.matches) return this.wake();
    // 화면 주사율과 상관없이 1초에 60번 계산한다
    this.owe = Math.min(4, (this.last ? (this.owe || 0) + (t - this.last) / 16.67 : 1)); this.last = t;
    while (this.owe >= 1) { this.step(t); this.owe--; }
    this.paint(); this.raf = requestAnimationFrame(this.loop);
  }
}
