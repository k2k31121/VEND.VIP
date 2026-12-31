"use strict";
// ---------- HTML: 값은 항상 이스케이프한다 ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(esc).join("") : v == null || v === false ? "" :
  String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const html = (p, ...v) => new Raw(p.reduce((a, s, i) => a + s + (i < v.length ? esc(v[i]) : ""), ""));
const $ = (s, r = document) => r.querySelector(s);
const put = (el, h) => { if (typeof el === "string") el = $(el); if (el && el._h !== h.s) { el.innerHTML = h.s; el._h = h.s; glide(el); rolls(el); } };

// ---------- 표시 ----------
const TZ = { timeZone: "Asia/Seoul" };
const n = v => Math.round(v).toLocaleString("ko-KR");
const won = v => n(v) + "원";
const sign = v => (v > 0 ? "+" : "") + n(v);
const rate = v => (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%";
const tone = v => v > 0 ? "up" : v < 0 ? "down" : "sub";
const short = v => {
  const a = Math.abs(v);
  return a >= 1e12 ? (v / 1e12).toFixed(1) + "조원" : a >= 1e8 ? n(v / 1e8) + "억원" : a >= 1e4 ? n(v / 1e4) + "만원" : won(v);
};
const when = t => new Date(t * 1000).toLocaleString("ko-KR", { ...TZ, month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
const ago = t => {
  const s = Date.now() / 1000 - t;
  return s < 60 ? "방금" : s < 3600 ? Math.floor(s / 60) + "분 전" : s < 86400 ? Math.floor(s / 3600) + "시간 전" : when(t);
};
const left = s => s > 86400 ? Math.floor(s / 86400) + "일 " + Math.floor(s % 86400 / 3600) + "시간" :
  s > 3600 ? Math.floor(s / 3600) + "시간 " + Math.floor(s % 3600 / 60) + "분" : Math.max(1, Math.ceil(s / 60)) + "분";
const HUES = ["#3f6fd8", "#c2573f", "#2e8a6b", "#8a5cc4", "#b07818", "#2b87a3", "#b34c81", "#5f7a35"];
const ava = (name, id) => html`<span class="ava" style="background:${HUES[id % HUES.length]}" aria-hidden="true">${name[0]}</span>`;

// ---------- 서버 ----------
// 시세는 서버에서 2초마다 한 번 바뀐다. 모든 화면이 그 직후에 새로 받아서 같은 값을 같은 때에 본다.
const TICK = 2000;
let tickAt = 0;
const untilTick = every => {
  const now = performance.now(); let t = tickAt || now;
  while (t < now + 50) t += TICK;
  return t - now + Math.max(0, Math.round(every / TICK) - 1) * TICK + 200 + Math.random() * 100;
};
async function api(path, data) {
  let r, j;
  try {
    r = await fetch("/api/" + path, data === undefined ? {} :
      { method: "POST", headers: { "Content-Type": "application/json", "X-App": "1" }, body: JSON.stringify(data) });
    const left = r.headers.get("X-Next-Tick"); if (left != null) tickAt = performance.now() + +left;
    j = await r.json();
  } catch { throw new Error("서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요."); }
  if (!r.ok) throw Object.assign(new Error(j.error || "문제가 생겼어요."), { code: r.status });
  return j;
}

// ---------- 토스트 ----------
function toast(title, opt = {}) {
  const el = document.createElement(opt.link ? "a" : "div");
  if (opt.link) el.href = opt.link;
  el.className = "toast" + (opt.bad ? " bad" : "");
  put(el, html`${title}${opt.body && html`<small>${opt.body}</small>`}`);
  const box = $("#toasts");
  ($("dialog[open]:last-of-type") || document.body).append(box);  // 팝업이 열려 있어도 위에 보이게
  while (box.children.length > 1) box.firstChild.remove();  // 한 번에 두 개까지만
  box.append(el);
  setTimeout(() => el.remove(), opt.ms || 3500);
}

// ---------- 팝업 ----------
function popup(content, cls = "") {
  const d = document.createElement("dialog");
  d.className = cls;
  put(d, html`<div class="grab" aria-hidden="true"></div><div class="dlg">${content}</div>`);
  document.body.append(d);
  d.addEventListener("close", () => { if (d.contains($("#toasts"))) document.body.append($("#toasts")); d.remove(); });
  d.addEventListener("click", e => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
  const end = d.close.bind(d);
  let closing = false;
  d.close = (from = 0) => {  // 부드럽게 내려간 뒤 닫힌다
    if (closing) return;
    closing = true; d.classList.add("closing");
    const low = innerWidth <= 860;
    const a = play(d, [{ transform: `translateY(${from}px)`, opacity: 1 }, { transform: low ? "translateY(100%)" : "translateY(20px) scale(.96)", opacity: low ? 1 : 0 }], low ? 240 : 160, "ease-in", { fill: "forwards" });
    if (a) a.finished.then(end, end); else end();
  };
  d.addEventListener("cancel", e => { e.preventDefault(); d.close(); });
  dragClose(d, d.firstChild, y => d.close(y));
  d.showModal(); glide(d);
  return d;
}
/** 확인 팝업. 확인을 누르면 true. */
const ask = (title, bodyText, ok = "확인", danger = false) => new Promise(res => {
  const d = popup(html`<h2>${title}</h2><p class="sub pre">${bodyText}</p>
    <div class="row-btn"><button class="btn gray" data-close>닫기</button><button class="btn ${danger ? "red" : ""}" data-yes>${ok}</button></div>`);
  let yes = false;
  $("[data-yes]", d).onclick = () => { yes = true; d.close(); };
  d.addEventListener("close", () => res(yes));
});

const field = f => {
  if (f.type === "toggle") return html`<label class="toggle"><span>${f.label}${f.hint && html`<small>${f.hint}</small>`}</span><input type="checkbox" name="${f.k}" ${f.value ? new Raw("checked") : ""}></label>`;
  const hint = f.hint && html`<div class="hint">${f.hint}</div>`;
  if (f.type === "select") return html`<label class="f">${f.label}<select name="${f.k}">${f.options.map(([v, l]) => html`<option value="${v}" ${String(v) === String(f.value) ? new Raw("selected") : ""}>${l}</option>`)}</select>${hint}</label>`;
  if (f.type === "textarea") return html`<label class="f">${f.label}<textarea name="${f.k}">${f.value}</textarea>${hint}</label>`;
  const num = f.type === "number", money = f.type === "money";
  return html`<label class="f">${f.label}<input name="${f.k}" type="${num || money ? "text" : f.type || "text"}" ${num ? new Raw('inputmode="decimal"') : money ? new Raw('inputmode="numeric" data-money') : ""}
    value="${money && f.value != null && f.value !== "" ? n(f.value) : f.value}" placeholder="${f.ph}" autocomplete="${f.auto || "off"}">${hint}</label>`;
};
const values = form => Object.fromEntries([...form.elements].filter(e => e.name).map(e =>
  [e.name, e.type === "checkbox" ? e.checked : "money" in e.dataset ? e.value.replace(/,/g, "") : e.value]));
/** 입력 폼 처리: 중복 전송 방지, 오류 표시 */
function onSubmit(form, fn) {
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const b = $("button[type=submit]", form), err = $(".err", form);
    if (b.disabled) return;
    b.disabled = true; err.textContent = "";
    try { await fn(values(form)); } catch (x) { err.textContent = x.message; }
    b.disabled = false;
  });
}
function formPopup(title, fields, ok, fn, opt = {}) {
  const d = popup(html`<h2>${title}</h2>${opt.intro}<form novalidate>${fields.map(f => f instanceof Raw ? f : field(f))}<p class="err" role="alert"></p>
    <div class="row-btn"><button type="button" class="btn gray" data-close>닫기</button><button class="btn ${opt.danger ? "red" : ""}" type="submit">${ok}</button></div></form>`, opt.cls);
  onSubmit($("form", d), async v => { await fn(v, d); d.close(); refresh(); });
  return d;
}
// 금액 칸은 입력하면서 쉼표를 넣는다
document.addEventListener("input", e => {
  if (!("money" in e.target.dataset)) return;
  const d = e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 14);
  e.target.value = d ? Number(d).toLocaleString("ko-KR") : "";
});

const ICON = {
  home: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
  me: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  bank: '<path d="M4 8h15l-4-4M20 16H5l4 4"/>',
  events: '<path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-5 0-5-5-2-4 1 .5 2 4 2 4s1-3.500 2-4c3-1 3 4-2 4"/>',
  ranking: '<path d="M7 4h10v6a5 5 0 0 1-10 0zM7 6H3c0 4 2 5 4 5M17 6h4c0 4-2 5-4 5M12 15v5M8 20h8"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>',
  admin: '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>',
};
const icon = k => new Raw(`<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`);
