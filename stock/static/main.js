"use strict";
const MENU = [["home", "#/", "홈"], ["me", "#/me", "내 자산"], ["bank", "#/bank", "이체"], ["events", "#/events", "혜택"], ["ranking", "#/ranking", "랭킹"]];
const PRIVATE = ["me", "bank", "notifs", "profile", "admin"];
let cur = {}, curName = "", timer = null, token = 0, lastNotif = null;

async function loadMe() { const r = await api("me"); ME = r.user; SIGNUP = r.signup_open; PERM = r.perm_labels; }
function setBadge(c) { const b = $("#bell"); if (b) put(b, html`${icon("bell")}${c ? html`<span class="badge">${c > 9 ? "9+" : c}</span>` : ""}`); }
function shell() {
  const on = k => k === curName || (k === "home" && curName === "s") || (k === "events" && curName === "contest") ? "on" : "";
  put("#top", html`<div class="bar"><a class="logo" href="#/">VEND<i>모의투자</i></a><nav class="links" data-g="links">${MENU.map(([k, h, l]) => html`<a href="${h}" class="${on(k)}">${l}</a>`)}</nav><div class="tools">${ME ? html`
    ${ME.role !== "user" ? html`<a class="icon" href="#/admin" aria-label="관리자" title="관리자">${icon("admin")}</a>` : ""}<a class="icon" id="bell" href="#/notifs" aria-label="알림" title="알림">${icon("bell")}</a><a class="icon" href="#/profile" aria-label="내 정보" title="내 정보">${icon("user")}</a>` : html`<a class="btn s" href="#/login">로그인</a>`}</div></div>`);
  $("#tabs").dataset.g = "tabs";
  put("#tabs", html`${MENU.map(([k, h, l]) => html`<a href="${h}" class="${on(k)}">${icon(k)}${l}</a>`)}`);
}

async function refresh() {
  clearTimeout(timer);
  const t = ++token, page = cur;
  if (!page.load) return;
  try { await page.load(); page.ready = true; } catch (e) {
    if (t !== token || page !== cur) return;
    if (e.code === 401) { ME = null; shell(); location.hash = "#/login"; return; }
    if (!page.ready) put("#main", html`<section class="card empty">${e.message}<br><a class="btn soft" href="#/">홈으로</a></section>`);
  }
  if (t === token && page === cur && page.every) timer = setTimeout(() => document.hidden ? 0 : refresh(), untilTick(page.every));
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { refresh(); pollNotifs(); } });

function route() {
  const [name = "home", ...args] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (cur.leave) cur.leave();
  document.querySelectorAll("dialog").forEach(d => d.close());
  curName = PAGES[name] ? name : "home";
  if (PRIVATE.includes(curName) && !ME) { location.replace("#/login"); return; }
  if (["login", "join"].includes(curName) && ME) { location.replace("#/"); return; }
  const old = $("#main"), main = old.cloneNode(false);  // 이전 화면의 이벤트를 모두 떼어낸다
  main.className = (["home", "s", "admin"].includes(curName) ? "" : "narrow ") + "enter";  // 카드가 차례로 떠오른다
  setTimeout(() => main.classList.remove("enter"), 1100);
  old.replaceWith(main);
  cur = {}; shell();
  cur = PAGES[curName](main, ...args);
  scrollTo(0, 0); refresh(); pollNotifs();
}
addEventListener("hashchange", route);

// 새 알림이 오면 화면 위에 잠깐 띄운다
let nt;
async function pollNotifs() {
  clearTimeout(nt);
  if (ME && !document.hidden) {
    try {
      const a = await api("notifs");
      if (curName !== "notifs") setBadge(a.filter(x => !x.seen).length);
      if (lastNotif != null) a.filter(x => x.id > lastNotif).slice(0, 3).reverse().forEach(x => toast(x.title, { body: x.body, link: x.link, ms: 5000 }));
      lastNotif = a.length ? a[0].id : 0;
    } catch { /* 다음 주기에 다시 시도 */ }
  }
  nt = setTimeout(pollNotifs, untilTick(TICK));
}

// 여러 화면에서 함께 쓰는 버튼
document.addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  const x = b.dataset;
  const run = async (fn, msg, party) => { b.disabled = true; try { await fn(); toast(msg); if (party) cheer(); } catch (er) { toast(er.message, { bad: true }); } b.disabled = false; $("#main")._h = null; refresh(); };
  if (x.cancel) run(() => api(`orders/${x.cancel}/cancel`, {}), "주문을 취소했어요");
  if (x.closepos && await ask("레버리지 거래를 정리할까요?", "지금 가격으로 손익이 확정돼요.", "정리하기")) run(() => api(`positions/${x.closepos}/close`, {}), "정리했어요");
  if (x.claim && !needLogin()) run(() => api(`events/${x.claim}/claim`, {}), "보상을 받았어요", true);
  if (x.join && !needLogin()) run(() => api(`contests/${x.join}/join`, {}), "대회에 참가했어요", true);
  if (x.delalert) { await run(() => api(`alerts/${x.delalert}/delete`, {}), "알림을 지웠어요"); b.closest(".item").remove(); }
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
loadMe().catch(() => {}).then(route);
