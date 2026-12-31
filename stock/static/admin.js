"use strict";
const can = p => ME && ME.perms.includes(p);
const ADMIN = {
  "": ["현황", () => true], users: ["유저", () => can("users") || can("money")], stocks: ["종목", () => can("stocks")],
  events: ["이벤트·대회", () => can("events")], news: ["뉴스·공지", () => can("news")], settings: ["시장 설정", () => can("market")], logs: ["기록", () => can("owner")],
};
const STATUS = { active: "정상", frozen: "거래 정지", banned: "차단" };
const tryDo = async (fn, msg) => { try { await fn(); toast(msg); refresh(); } catch (e) { toast(e.message, { bad: true }); } };

PAGES.admin = (main, tab = "", arg) => {
  put(main, html`<div class="pad"><h1>관리자</h1></div><div class="card" style="padding-top:14px;padding-bottom:14px"><div class="chips" data-g="admin">${Object.entries(ADMIN).filter(([, v]) => v[1]()).map(([k, v]) => html`<a href="#/admin/${k}" class="${k === tab ? "on" : ""}" style="background:none">${v[0]}</a>`)}</div></div><div id="adm" class="stack"></div>`);
  if (!ADMIN[tab] || !ADMIN[tab][1]()) { put("#adm", html`<p class="card empty">권한이 없어요.</p>`); return {}; }
  return (tab === "users" && arg ? A.user : A[tab || "home"])($("#adm"), arg);
};
const A = {};
const stat = (a, b) => html`<div class="stat"><span>${a}</span><b>${b}</b></div>`;

A.home = box => ({ every: 5000, async load() {
  const s = await api("admin/summary");
  put(box, html`<section class="card"><div class="grid2">${stat("전체 유저", n(s.users) + "명")}${stat("오늘 가입", n(s.new_users) + "명")}${stat("유저 현금 합계", short(s.cash))}${stat("유저 주식 합계", short(s.stock_value))}${stat("거래 중인 종목", n(s.stocks) + "개")}${stat("오늘 체결", n(s.trades) + "건")}${stat("레버리지 포지션", n(s.positions) + "개")}${stat("시장", s.settings.market_open === "1" ? "24시간 거래 중" : "점검 중")}</div></section>`);
} });

// ---------- 유저 ----------
A.users = box => {
  let q = "", page = 0, t;
  put(box, html`<section class="card"><input type="search" id="uq" placeholder="이메일, 닉네임, 계좌번호 검색" aria-label="유저 검색"><div class="list" id="ul" style="margin-top:10px"></div><div class="row-btn" id="pg"></div></section>`);
  const load = async () => {
    const r = await api(`admin/users?q=${encodeURIComponent(q)}&page=${page}`);
    put("#ul", r.users.length ? html`${r.users.map(u => html`<a class="item" href="#/admin/users/${u.id}"><span class="mid"><b>${u.name}</b><small>${u.email} · ${u.account}</small></span>${u.role !== "user" && html`<span class="tag blue">${u.role === "owner" ? "소유자" : "관리자"}</span>`}${u.status !== "active" && html`<span class="tag red">${STATUS[u.status]}</span>`}<b class="num">${won(u.cash)}</b></a>`)}` : html`<p class="empty">찾는 유저가 없어요.</p>`);
    put("#pg", r.total > 30 ? html`<button class="btn gray s" data-pg="-1" ${page ? "" : new Raw("disabled")}>이전</button><button class="btn gray s" data-pg="1" ${(page + 1) * 30 < r.total ? "" : new Raw("disabled")}>다음</button>` : html``);
  };
  $("#uq").oninput = e => { clearTimeout(t); t = setTimeout(() => { q = e.target.value.trim(); page = 0; load(); }, 250); };
  $("#pg").onclick = e => { const b = e.target.closest("[data-pg]"); if (b) { page += +b.dataset.pg; load(); } };
  return { every: 8000, load };
};
A.user = (box, id) => {
  id = Number(id); let u;
  const url = p => `admin/users/${id}/${p}`;
  box.onclick = async e => {
    const x = e.target.closest("[data-u]"); if (!x || !u) return;
    const k = x.dataset.u;
    if (k === "IN" || k === "OUT") formPopup(`${u.name}님 ${k === "IN" ? "입금" : "출금"}`, [{ k: "amount", label: "금액", type: "money", ph: "0" }, { k: "memo", label: "메모 (선택)", hint: "유저의 거래내역에 보여요" }], k === "IN" ? "입금하기" : "출금하기", async v => { await api(url("money"), { ...v, kind: k }); toast("처리했어요"); }, { danger: k === "OUT" });
    if (k === "shares") { const st = (await api("market")).stocks; formPopup("주식 주기·회수", [{ k: "stock_id", label: "종목", type: "select", options: st.map(s => [s.id, s.name]) }, { k: "qty", label: "수량", type: "number", hint: "회수하려면 -10처럼 음수로 입력하세요" }], "적용", async v => { await api(url("shares"), v); toast("처리했어요"); }); }
    if (k === "edit") formPopup("유저 정보", [{ k: "name", label: "닉네임", value: u.name }, { k: "status", label: "상태", type: "select", value: u.status, options: [["active", "정상"], ["frozen", "거래 정지 (로그인은 가능)"], ["banned", "차단 (로그인 불가)"]] }, { k: "password", label: "새 비밀번호 (선택)", type: "password", auto: "new-password", hint: "입력하면 비밀번호가 바뀌고 로그아웃돼요" }], "저장", async v => { await api(url("update"), v); toast("저장했어요"); });
    if (k === "perms") formPopup("관리자 권한", Object.entries(PERM).map(([p, l]) => ({ k: p, label: l, type: "toggle", value: u.perms.includes(p) })), "저장", async v => { await api(url("perms"), { perms: Object.keys(PERM).filter(p => v[p]) }); toast("권한을 바꿨어요"); }, { intro: html`<p class="sub">모두 끄면 일반 유저가 돼요.</p>` });
  };
  return { every: 5000, async load() {
    const d = await api("admin/users/" + id), p = d.portfolio; u = d.user;
    const edit = ME.role === "owner" || u.role === "user";
    put(box, html`<section class="card"><div class="head"><div><h2>${u.name}</h2><small>${u.email} · ${u.account} · ${when(u.created)} 가입</small></div><span class="tag ${u.status === "active" ? "" : "red"}">${STATUS[u.status]}</span></div>
      <div class="grid2" style="margin:12px 0 20px">${stat("총자산", won(p.total))}${stat("현금", won(p.cash))}${stat("주식", won(p.stock_value))}${stat("평가손익", html`<span class="${tone(p.pnl)}" style="font-size:inherit;display:inline">${sign(p.pnl)}원</span>`)}</div>
      ${edit ? html`<div class="chips" style="flex-wrap:wrap">${can("money") ? html`<button class="btn s" data-u="IN" style="color:var(--on-main);background:var(--main)">입금</button><button data-u="OUT">출금</button><button data-u="shares">주식 주기·회수</button>` : ""}${can("users") ? html`<button data-u="edit">정보·상태 수정</button>` : ""}${can("owner") && u.role !== "owner" ? html`<button data-u="perms">관리자 권한</button>` : ""}</div>` : html`<p class="note">관리자 계정은 소유자만 바꿀 수 있어요.</p>`}</section>
      <section class="card"><h2 style="margin-bottom:8px">보유 주식</h2>${p.holdings.length ? html`<div class="list">${p.holdings.map(h => html`<div class="item"><span class="mid"><b>${h.name}</b><small>${n(h.qty)}주 · 평균 ${won(h.avg)}</small></span><b class="num">${won(h.value)}</b></div>`)}</div>` : html`<p class="sub">없음</p>`}</section>
      <section class="card"><h2 style="margin-bottom:8px">거래내역</h2><div class="list">${d.ledger.map(ledgerItem)}</div></section>`);
  } };
};

// ---------- 종목 ----------
A.stocks = box => {
  let S = [];
  const url = (s, p) => `admin/stocks/${s.id}/${p}`;
  const common = s => [{ k: "name", label: "종목 이름", value: s.name }, { k: "sector", label: "업종", value: s.sector }, { k: "descr", label: "설명", type: "textarea", value: s.descr },
    html`<div class="two-f">${field({ k: "shares", label: "발행 주식 수", type: "money", value: s.shares ?? 1000000, hint: "시가총액 계산용" })}${field({ k: "max_leverage", label: "레버리지 한도(배)", type: "number", value: s.max_leverage ?? 5, hint: "1이면 레버리지 거래 불가" })}</div>`];
  const move = s => [html`<div class="two-f">${field({ k: "volatility", label: "하루 변동성 %", type: "number", value: s.volatility ?? 5, hint: "클수록 크게 출렁여요" })}${field({ k: "drift", label: "하루 추세 %", type: "number", value: s.drift ?? 0, hint: "+면 오르고 -면 내리는 경향" })}</div>`, { k: "limit_pct", label: "하루 상하한가 %", type: "number", value: s.limit_pct ?? 30, hint: "0이면 제한 없음" }, { k: "auto_news", label: "자동 뉴스 대상", type: "toggle", value: s.auto_news ?? 1, hint: "끄면 자동 회사·세계 뉴스에 움직이지 않아요" }];
  const lev = (s, all) => [html`<div class="two-f">${field({ k: "base", label: "따라갈 종목", type: "select", value: s.components?.[0]?.[0], options: all.map(x => [x.id, x.name]) })}${field({ k: "multiplier", label: "배율", type: "select", value: s.multiplier ?? 2, options: [[2, "2배"], [3, "3배"], [5, "5배"], [-1, "인버스 1배"], [-2, "인버스 2배"], [-3, "인버스 3배"]] })}</div>`];
  const etf = (s, all) => { const w = Object.fromEntries(s.components || []); return [html`<div><label class="f">담을 종목과 비중 (합계 <b data-sum>0</b>%)</label><div style="display:grid;gap:8px;margin-top:8px">${all.map(x => html`<label style="display:grid;grid-template-columns:1fr 110px;align-items:center;gap:10px"><span>${x.name}</span><input data-w="${x.id}" inputmode="decimal" placeholder="0" value="${w[x.id]}" aria-label="${x.name} 비중"></label>`)}</div></div>`]; };
  const sum = d => { const f = () => { const e = $("[data-sum]", d); if (e) e.textContent = +[...d.querySelectorAll("[data-w]")].reduce((a, i) => a + (+i.value || 0), 0).toFixed(2); }; d.addEventListener("input", f); f(); };
  const pack = (v, kind, d) => ({ ...v, kind, components: kind === "LEVERAGE" ? [{ id: v.base }] : kind === "ETF" ? [...d.querySelectorAll("[data-w]")].filter(i => +i.value).map(i => ({ id: +i.dataset.w, weight: i.value })) : undefined });
  const form = (kind, s) => {
    const all = S.filter(x => !s || x.id < s.id), e = s || {};
    const d = formPopup(s ? `${s.name} 설정` : `${KIND[kind]} 만들기`, [
      ...(s ? [] : [html`<div class="two-f">${field({ k: "code", label: "종목코드", ph: "ABC1", hint: "영문·숫자 2~10자" })}${field({ k: "price", label: "시작 가격", type: "money", value: 10000 })}</div>`]),
      ...common(e), ...(kind === "STOCK" ? move(e) : kind === "ETF" ? etf(e, all) : lev(e, all))], s ? "저장" : "상장하기",
      async (v, d) => { await api(s ? url(s, "update") : "admin/stocks", pack(v, kind, d)); toast(s ? "저장했어요" : "상장했어요"); });
    sum(d);
  };
  const drawPath = s => {
    const d = formPopup(`${s.name} 차트 그리기`, [html`<canvas id="draw" aria-label="차트 그리기 영역"></canvas><div class="two-f">${field({ k: "range", label: "세로 범위", type: "select", value: 20, options: [[5, "±5%"], [10, "±10%"], [20, "±20%"], [30, "±30%"], [100, "±100%"]] })}${field({ k: "minutes", label: "진행 시간(분)", type: "number", value: 30 })}</div><button type="button" class="btn gray s" data-clear>다시 그리기</button>`],
      "이대로 움직이기", async v => {
        if (!pad.end) throw new Error("차트를 먼저 그려 주세요.");
        await api(url(s, "path"), { points: pad.points.map(p => +p.toFixed(3)), minutes: v.minutes }); toast("그린 대로 움직이기 시작했어요");
      }, { cls: "w", intro: html`<p class="sub">손가락이나 마우스로 선을 그리면 지금 가격(${won(s.price)})에서 시작해 그대로 움직여요. ${s.limit_pct ? `하루 상하한가 ±${s.limit_pct}%를 넘지는 않아요.` : ""}</p>` });
    const pad = new DrawPad($("#draw", d), s.price);
    $("[name=range]", d).onchange = e => { pad.range = +e.target.value; pad.draw(); };
    $("[data-clear]", d).onclick = () => pad.clear();
  };
  box.onclick = async e => {
    const b = e.target.closest("[data-a]"); if (!b) return;
    const a = b.dataset.a, s = S.find(x => x.id === +b.dataset.id);
    if (a === "new") return form(b.dataset.kind);
    if (a === "menu") {
      const it = (k, l, sub, cls = "") => html`<button class="item" data-a="${k}" data-id="${s.id}" data-close><span class="mid"><b class="${cls}">${l}</b><small>${sub}</small></span></button>`;
      const d = popup(html`<h2>${s.name}</h2><div class="list">${s.kind === "STOCK" ? html`${it("draw", "차트 그리기", "그린 모양대로 가격이 움직여요")}${s.path_left != null ? it("stop", "그린 차트 멈추기", `${left(s.path_left)} 남음`) : ""}${it("price", "가격 바꾸기", "바로 이 가격으로 바꿔요")}` : ""}${it("edit", "종목 설정", s.kind === "STOCK" ? "이름, 변동성, 추세, 상하한가, 레버리지" : "이름, 구성, 레버리지")}${it("div", "배당 주기", "보유자 모두에게 가상머니 지급")}${s.status === "HALTED" ? it("resume", "거래 재개", "다시 사고팔 수 있어요") : it("halt", "거래 정지", "사고팔 수 없게 막아요")}${it("delist", "상장폐지", "지금 가격으로 정산하고 없애요", "up")}</div>`);
      d.addEventListener("click", box.onclick); return;
    }
    if (a === "edit") form(s.kind, s);
    if (a === "draw") drawPath(s);
    if (a === "stop") tryDo(() => api(url(s, "path"), { points: [] }), "멈췄어요");
    if (a === "price") formPopup("가격 바꾸기", [{ k: "price", label: "새 가격", type: "money", value: s.price }], "바꾸기", async v => { await api(url(s, "price"), v); toast("곧 반영돼요"); }, { intro: html`<p class="sub">지정가 주문 체결과 강제청산도 함께 일어날 수 있어요.</p>` });
    if (a === "div") formPopup("배당 주기", [{ k: "amount", label: "1주당 배당금", type: "money", ph: "0" }], "지급하기", async v => { const r = await api(url(s, "dividend"), v); toast(`${r.count}명에게 지급했어요`); });
    if (a === "halt") tryDo(() => api(url(s, "status"), { status: "HALTED" }), "거래를 정지했어요");
    if (a === "resume") tryDo(() => api(url(s, "status"), { status: "LISTED" }), "거래를 재개했어요");
    if (a === "delist" && await ask(`${s.name}을(를) 상장폐지할까요?`, "보유자에게 지금 가격으로 정산하고 대기 주문은 취소해요. 되돌릴 수 없어요.", "상장폐지", true)) tryDo(() => api(url(s, "status"), { status: "DELISTED" }), "상장폐지했어요");
  };
  return { every: 3000, async load() {
    S = await api("admin/stocks");
    put(box, html`<section class="card"><div class="head"><h2>새로 만들기</h2></div><div class="row-btn">${["STOCK", "ETF", "LEVERAGE"].map(k => html`<button class="btn soft" data-a="new" data-kind="${k}">${KIND[k]}</button>`)}</div></section>
      <section class="card"><h2 style="margin-bottom:8px">종목 ${S.length}개</h2><div class="list">${S.map(s => { const r = (s.price / s.prev_close - 1) * 100; return html`<button class="item" data-a="menu" data-id="${s.id}">${ava(s.name, s.id)}<span class="mid"><b>${s.name}</b><small>${s.code} · ${s.kind === "STOCK" ? `변동성 ${s.volatility}% · 추세 ${s.drift}%` : KIND[s.kind]} ${s.path_left != null ? html`<span class="tag blue">그린 차트 ${left(s.path_left)}</span>` : ""} ${halt(s)}</small></span><span class="right num"><b>${won(s.price)}</b><small class="${tone(r)}">${rate(r)}</small></span></button>`; })}</div></section>`);
  } };
};

// ---------- 이벤트·대회 ----------
A.events = box => {
  const local = d => new Date(d - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16), sec = v => v ? new Date(v).getTime() / 1000 : null;
  box.onclick = async e => {
    const b = e.target.closest("[data-e]"); if (!b) return; const k = b.dataset.e, id = b.dataset.id;
    if (k === "event") formPopup("이벤트 만들기", [{ k: "title", label: "제목" }, { k: "body", label: "설명 (선택)", type: "textarea" }, { k: "kind", label: "받는 방식", type: "select", options: [["ONCE", "한 번만 받기"], ["DAILY", "매일 받기 (출석)"]] }, { k: "reward", label: "보상 금액", type: "money", ph: "0" }, html`<div class="two-f">${field({ k: "starts", label: "시작 (비우면 지금)", type: "datetime-local" })}${field({ k: "ends", label: "종료 (비우면 계속)", type: "datetime-local" })}</div>`, { k: "notify", label: "모두에게 알림", type: "toggle", value: 1, hint: "시작할 때와 끝나기 1시간 전에 알려요" }, { k: "popup", label: "홈에서 팝업으로 띄우기", type: "toggle", hint: "이벤트 기간 동안만 떠요" }], "올리기", async v => { await api("admin/events", { ...v, starts: sec(v.starts), ends: sec(v.ends) }); toast("이벤트를 올렸어요"); });
    if (k === "contest") formPopup("대회 열기", [{ k: "title", label: "대회 이름" }, { k: "body", label: "설명 (선택)", type: "textarea" }, html`<div class="two-f">${field({ k: "starts", label: "시작", type: "datetime-local", value: local(Date.now()) })}${field({ k: "ends", label: "종료", type: "datetime-local", value: local(Date.now() + 7 * 864e5) })}</div>`, { k: "p1", label: "1등 상금", type: "money", value: 1000000 }, html`<div class="two-f">${field({ k: "p2", label: "2등 상금", type: "money", value: 500000 })}${field({ k: "p3", label: "3등 상금", type: "money", value: 300000 })}</div>`, { k: "notify", label: "모두에게 알림", type: "toggle", value: 1 }], "대회 열기", async v => { await api("admin/contests", { title: v.title, body: v.body, notify: v.notify, starts: sec(v.starts), ends: sec(v.ends), prizes: [v.p1 || 0, v.p2 || 0, v.p3 || 0] }); toast("대회를 열었어요"); });
    if (k === "end" && await ask("이벤트를 끝낼까요?", "더 이상 보상을 받을 수 없어요.", "끝내기", true)) tryDo(() => api(`admin/events/${id}/end`, {}), "끝냈어요");
    if (k === "cancel" && await ask("대회를 취소할까요?", "상금을 주지 않고 목록에서 사라져요. 되돌릴 수 없어요.", "대회 취소", true)) tryDo(() => api(`admin/contests/${id}/cancel`, {}), "취소했어요");
  };
  return { every: 8000, async load() {
    const d = await api("events");
    put(box, html`<section class="card"><div class="head"><h2>이벤트</h2><button class="btn s" data-e="event">만들기</button></div><div class="list">${d.events.map(e => html`<div class="item"><span class="mid"><b>${e.title}</b><small>${e.kind === "DAILY" ? "매일" : "한 번"} ${won(e.reward)}${e.starts > d.now ? ` · ${when(e.starts)}부터` : ""}${e.ends ? ` · ${when(e.ends)}까지` : ""}</small></span><button class="btn gray s" data-e="end" data-id="${e.id}">끝내기</button></div>`)}</div></section>
      <section class="card"><div class="head"><h2>투자 대회</h2><button class="btn s" data-e="contest">열기</button></div><div class="list">${d.contests.map(c => html`<div class="item"><a class="mid" href="#/contest/${c.id}"><b>${c.title}</b><small>${when(c.starts)} ~ ${when(c.ends)} · ${n(c.count)}명</small></a><span class="tag">${phase(c, d.now)[0]}</span>${c.status === "OPEN" && html`<button class="btn gray s" data-e="cancel" data-id="${c.id}">취소</button>`}</div>`)}</div>${d.contests.length ? "" : html`<p class="empty">열린 대회가 없어요.</p>`}</section>`);
  } };
};

// ---------- 뉴스 ----------
A.news = box => {
  let cat = "";
  const write = async () => {
    const st = (await api("market")).stocks.filter(s => s.kind === "STOCK"), sectors = [...new Set(st.map(s => s.sector).filter(Boolean))];
    const d = formPopup("뉴스·공지 쓰기", [
      { k: "category", label: "종류", type: "select", options: [["COMPANY", "회사 뉴스"], ["SECTOR", "업종 뉴스"], ["WORLD", "세계 뉴스 (모든 주식)"], ["NOTICE", "공지"]] },
      html`<div data-for="COMPANY">${field({ k: "stock_id", label: "종목", type: "select", options: st.map(s => [s.id, s.name]) })}</div><div data-for="SECTOR">${field({ k: "sector", label: "업종", type: "select", options: sectors.map(s => [s, s]) })}</div>`,
      { k: "title", label: "제목" }, { k: "body", label: "내용 (선택)", type: "textarea" },
      ...(can("stocks") ? [html`<div data-for="COMPANY SECTOR WORLD">${field({ k: "impact", label: "주가 영향 %", type: "number", ph: "0", hint: "좋은 소식은 10, 나쁜 소식은 -10처럼 입력하세요" })}</div>`] : []),
      { k: "notify", label: "모두에게 알림 보내기", type: "toggle" }, { k: "popup", label: "홈에서 팝업으로 띄우기", type: "toggle" }],
      "올리기", async v => { await api("admin/news", v); toast("올렸어요"); });
    const show = () => d.querySelectorAll("[data-for]").forEach(e => { e.hidden = !e.dataset.for.split(" ").includes($("[name=category]", d).value); });
    $("[name=category]", d).onchange = show; show();
  };
  box.onclick = async e => {
    if (e.target.closest("[data-new]")) write();
    const c = e.target.closest("[data-cat]"); if (c) { cat = c.dataset.cat; refresh(); }
    const x = e.target.closest("[data-del]");
    if (x && await ask("이 글을 지울까요?", "이미 움직인 주가는 돌아오지 않아요.", "지우기", true)) tryDo(() => api(`admin/news/${x.dataset.del}/delete`, {}), "지웠어요");
  };
  return { every: 10000, async load() {
    const a = await api("news?cat=" + cat);
    put(box, html`<section class="card"><div class="head"><h2>뉴스·공지</h2><button class="btn s" data-new>쓰기</button></div><div class="chips" data-g="anews" style="margin-bottom:8px">${Object.entries(NEWS_TABS).map(([k, l]) => html`<button data-cat="${k}" class="${k === cat ? "on" : ""}">${l}</button>`)}</div>${a.length ? html`<div class="list">${a.map(x => html`<div class="item"><span class="mid"><b>${x.title}</b><small>${src(x)} · ${ago(x.created)} ${mood(x)} ${x.auto ? html`<span class="tag">자동</span>` : ""} ${x.popup ? html`<span class="tag blue">팝업</span>` : ""}</small></span><button class="btn gray s" data-del="${x.id}">지우기</button></div>`)}</div>` : html`<p class="empty">아직 글이 없어요.</p>`}</section>`);
  } };
};

// ---------- 설정·기록 ----------
A.settings = box => ({ async load() {
  const s = (await api("admin/summary")).settings, on = k => s[k] === "1";
  put(box, html`<section class="card"><form novalidate>
    ${[["market_open", "시장 열기", "24시간 열려 있어요. 점검할 때만 끄세요"], ["signup_open", "회원가입 받기"], ["transfer_open", "유저 간 이체 허용"]].map(([k, label, hint]) => field({ k, label, hint, type: "toggle", value: on(k) }))}
    ${field({ k: "signup_bonus", label: "가입 지원금", type: "money", value: +s.signup_bonus })}
    <div class="two-f">${field({ k: "fee_rate", label: "매매 수수료 %", type: "number", value: s.fee_rate })}${field({ k: "lev_fee_rate", label: "레버리지 수수료 %", type: "number", value: s.lev_fee_rate })}</div>
    <div class="two-f">${field({ k: "tax_rate", label: "주식 매도세 %", type: "number", value: s.tax_rate })}${field({ k: "transfer_fee", label: "이체 수수료 (원)", type: "money", value: +s.transfer_fee })}</div>
    <div class="two-f">${field({ k: "news_per_hour", label: "자동 뉴스 (시간당 개수)", type: "number", value: s.news_per_hour, hint: "평균값. 0이면 꺼져요" })}${field({ k: "news_power", label: "뉴스 영향 세기 %", type: "number", value: s.news_power, hint: "100이 보통, 0이면 영향 없음" })}</div>
    <p class="err" role="alert"></p><button class="btn" type="submit">저장</button></form></section>`);
  onSubmit($("form", box), async v => { await api("admin/settings", v); toast("저장했어요"); });
} });
A.logs = box => ({ every: 8000, async load() {
  const a = await api("admin/logs");
  put(box, html`<section class="card"><h2 style="margin-bottom:8px">관리자 활동 기록</h2><div class="tablewrap"><table><thead><tr><th>시각</th><th>관리자</th><th>작업</th><th>내용</th></tr></thead><tbody>${a.map(x => html`<tr><td>${when(x.created)}</td><td>${x.email}</td><td>${x.action}</td><td class="wrap">${x.detail}</td></tr>`)}</tbody></table></div></section>`);
} });
