"use strict";
let ME = null, SIGNUP = true, PERM = {};
const needLogin = () => { if (ME) return false; toast("로그인하면 이용할 수 있어요"); location.hash = "#/login"; return true; };
const KIND = { STOCK: "주식", ETF: "ETF", LEVERAGE: "레버리지" };
const kindTag = s => s.kind === "ETF" ? html`<span class="tag blue">ETF</span>` : s.kind === "LEVERAGE" ? html`<span class="tag red">${s.multiplier < 0 ? "인버스 " : ""}${s.multiplier}배</span>` : "";
const halt = s => s.status === "HALTED" && html`<span class="tag red">거래정지</span>`;

// 각 화면은 {load, every}를 돌려주고, load가 주기적으로 다시 불린다.
const PAGES = {};

// ---------- 홈 ----------
let filter = "ALL", sortBy = "volume", query = "", sparks = {}, sparkAt = 0;
PAGES.home = main => {
  put(main, html`<div id="mine"></div><div id="strip"></div><div class="two"><div class="stack"><section class="card"><div class="head"><div><h2>지금 시장</h2><small>많이 움직일수록 방울이 커져요</small></div></div><div id="bubbles"></div></section><section class="card"><div class="head"><h2>전체 종목</h2><span class="tag" id="state"></span></div>
    <input id="q" type="search" placeholder="종목 이름이나 코드 검색" aria-label="종목 검색" value="${query}">
    <div class="chips" data-g="home" style="margin:14px 0 8px" id="fl"></div><div class="list" id="stocks"></div></section></div>
    <div class="stack"><section class="card" id="news"></section></div></div>`);
  let d;
  const bub = new Bubbles($("#bubbles"));
  const list = () => {
    const F = { ALL: "전체", STOCK: "주식", ETF: "ETF", LEVERAGE: "레버리지·인버스" }, S = { volume: "거래량순", rate: "상승순", low: "하락순" };
    put("#fl", html`${Object.entries(F).map(([k, l]) => html`<button data-f="${k}" class="${filter === k ? "on" : ""}">${l}</button>`)}
      <select id="sort" aria-label="정렬" style="width:auto;min-height:38px;border:0;padding:0 14px;margin-left:auto">${Object.entries(S).map(([k, l]) => html`<option value="${k}" ${k === sortBy ? new Raw("selected") : ""}>${l}</option>`)}</select>`);
    const q = query.toLowerCase();
    const a = d.stocks.filter(s => (filter === "ALL" || s.kind === filter) && (s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q)))
      .sort((x, y) => sortBy === "volume" ? y.volume - x.volume || x.id - y.id : sortBy === "rate" ? y.rate - x.rate : x.rate - y.rate);
    put("#stocks", a.length ? html`${a.map(s => html`<a class="item" href="#/s/${s.id}">${ava(s.name, s.id)}<span class="mid"><b>${s.name}</b><small>${s.sector || KIND[s.kind]} ${kindTag(s)} ${halt(s)}</small></span>
      <canvas class="spark" data-id="${s.id}"></canvas><span class="right num flash" data-flash="${s.id}" data-v="${s.price}"><b>${won(s.price)}</b><small class="${tone(s.change)}">${rate(s.rate)}</small></span></a>`)}` :
      html`<p class="empty">찾는 종목이 없어요.</p>`);
    drawSparks(sparks);
  };
  main.onclick = e => { const f = e.target.closest("[data-f]"); if (f) { filter = f.dataset.f; list(); } };
  main.onchange = e => { if (e.target.id === "sort") { sortBy = e.target.value; list(); } };
  $("#q").oninput = e => { query = e.target.value.trim(); if (d) list(); };
  return {
    every: 2000, async load() {
      if (Date.now() - sparkAt > 60000) { sparkAt = Date.now(); api("sparks").then(s => { sparks = s; drawSparks(s); }).catch(() => { sparkAt = 0; }); }
      const [m, p] = await Promise.all([api("market"), ME ? api("portfolio") : null]);
      d = m;
      put("#mine", p ? html`<section class="card hero brand"><div><span>내 총자산</span><div class="big">${roll("total", p.total, won(p.total))}</div><span class="pill">평가손익 ${sign(p.pnl)}원</span></div><div class="row-btn"><a class="btn" href="#/me">자산 보기</a><a class="btn ghost" href="#/bank">보내기</a></div></section>` :
        html`<div class="card hero brand"><div><h1>가상머니로 연습하는<br>24시간 모의투자</h1><p style="margin-top:6px">가입하면 계좌와 지원금을 바로 받아요.</p></div><a class="btn" href="#/${SIGNUP ? "join" : "login"}">${SIGNUP ? "무료로 시작하기" : "로그인"}</a></div>`);
      put("#state", new Raw(d.open ? "24시간 거래 중" : "점검 중")); list();
      bub.set(d.stocks);
      put("#news", html`<div class="head"><h2>뉴스</h2><a class="small" href="#/news">전체 보기</a></div>${d.news.length ? html`<div class="list">${d.news.map(x => html`<a class="item" href="${x.stock_id ? "#/s/" + x.stock_id : "#/news"}"><span class="mid"><b>${x.title}</b><small>${src(x)} · ${ago(x.created)} ${mood(x)}</small></span></a>`)}</div>` : html`<p class="empty">아직 뉴스가 없어요.</p>`}`);
      put("#strip", d.notice || d.events.length ? html`<section class="card" style="padding-top:12px;padding-bottom:12px"><div class="list">${d.notice ? html`<a class="item" href="#/news/notice"><span class="tag blue">공지</span><span class="mid"><b>${d.notice.title}</b></span></a>` : ""}${d.events.map(e => html`<a class="item" href="#/events"><span class="tag red">이벤트</span><span class="mid"><b>${e.title}</b></span><small class="num">${e.ends ? left(e.ends - d.now) + " 남음" : "매일 열려요"}</small></a>`)}</div></section>` : html``);
      showNotice(d.popup);
    }, leave() { bub.stop(); }
  };
};
let noticeOpen = false;
function showNotice(p) {
  const today = new Date().toLocaleDateString("sv", TZ);
  if (!p || noticeOpen || $("dialog[open]") || localStorage.notice === `${p.id}:${today}` || sessionStorage.notice === String(p.id)) return;
  noticeOpen = true;
  const d = popup(html`<span class="tag blue" style="justify-self:start">${p.type === "event" ? "이벤트" : "공지"}</span><h2>${p.title}</h2><p class="pre sub">${p.body}</p>
    <div class="row-btn"><button class="btn gray" data-today>오늘 그만 보기</button>${p.type === "event" ? html`<a class="btn" href="#/events" data-close>보러 가기</a>` : html`<button class="btn" data-close>확인</button>`}</div>`);
  $("[data-today]", d).onclick = () => { localStorage.notice = `${p.id}:${today}`; d.close(); };
  d.addEventListener("close", () => { sessionStorage.notice = p.id; noticeOpen = false; });
}

// ---------- 종목 ----------
const TOOLS = { move: "옮기기", pen: "펜", line: "선", h: "가로선", rect: "네모", fib: "되돌림", memo: "글자", erase: "지우개" };
const COLORS = [["--ink", "검정"], ["--up", "빨강"], ["--down", "파랑"], ["--sun", "노랑"], ["--main", "초록"]];
const saved = (k, d) => { try { return JSON.parse(localStorage[k]) ?? d; } catch { return d; } };
const store = (k, v) => { try { localStorage[k] = JSON.stringify(v); } catch { toast("저장 공간이 부족해요", { bad: true }); } };
let chartTf = 60, chartMode = "line";
PAGES.s = (main, id) => {
  id = Number(id);
  document.body.classList.add("stock");
  const o = { side: "BUY", type: "MARKET", pos: "LONG" };
  let d, first = true;
  put(main, html`<div class="two"><div class="stack"><section class="card chartcard"><div id="info"></div><div class="chart-top" id="readout"></div><div class="chartbox"><canvas id="chart" role="img" aria-label="가격 차트"></canvas><i class="pulse" id="dot"></i></div>
    <div class="chart-ctl"><div class="seg" data-g="tf" id="tf">${[[60, "1분"], [300, "5분"], [3600, "1시간"], [86400, "1일"]].map(([k, l]) => html`<button data-tf="${k}">${l}</button>`)}</div>
    <div class="seg" data-g="mode" id="mode"><button data-mode="line">선</button><button data-mode="candle">봉</button></div></div>
    <div class="tools-row"><button data-pen aria-expanded="false">그리기</button><button data-ind>지표</button><button data-zoom="0.7" aria-label="확대">＋</button><button data-zoom="1.4" aria-label="축소">－</button><button data-full>크게 보기</button></div>
    <div id="pens" hidden><div class="chips" data-g="pen">${Object.entries(TOOLS).map(([k, l]) => html`<button data-tool="${k}">${l}</button>`)}</div>
    <div class="tools-row"><span class="dots">${COLORS.map(([k, l]) => html`<button data-color="${k}" aria-label="${l}" style="background:var(${k})"></button>`)}<input type="color" id="anycolor" value="#8a4fd0" aria-label="색 직접 고르기" title="색 직접 고르기"></span><button data-magnet aria-pressed="false">자석</button><button data-undo>되돌리기</button><button data-wipe>모두 지우기</button><button data-edit hidden>글자 고치기</button><button data-del hidden>이것만 지우기</button></div>
    <div class="sliders">${[["o", "투명도", 0, 90, 5], ["b", "굵기", 1, 10, .5], ["f", "채우기", 0, 100, 5]].map(([k, l, a, z, st]) => html`<label data-row="${k}"><span>${l}</span><input type="range" data-st="${k}" min="${a}" max="${z}" step="${st}"><b></b></label>`)}</div><p class="hint">${matchMedia("(pointer:fine)").matches ? "그린 것은 언제든 끌어서 옮겨요. 글자는 두 번 누르면 고쳐요. Ctrl을 누르고 그리면 봉에 딱 붙어요. Shift는 각도 맞추기, Ctrl+Z는 되돌리기, Delete는 지우기예요." : "그린 것은 언제든 끌어서 옮겨요. 글자는 두 번 누르면 고쳐요. 자석을 켜면 봉에 딱 붙어요. 두 손가락으로 확대할 수 있어요."}</p></div></section>
    <div id="holding"></div><section class="card" id="facts"></section><section class="card" id="book"></section><div id="snews"></div></div>
    <aside class="card order" id="order"><button class="x" data-shut aria-label="주문창 닫기" id="grab"></button><div class="seg" data-g="sides" id="sides"></div><form novalidate id="of"></form></aside></div>
    <div class="cta"><button class="btn sell" data-open="SELL">판매하기</button><button class="btn red" data-open="BUY">구매하기</button></div>`);
  const ch = new StockChart($("#chart"), $("#readout"));
  ch.mode = chartMode; ch.dot = $("#dot");
  let lastTf = 0;
  ch.shapes = saved("draw" + id, []); ch.magnet = saved("magnet", false); ch.ind = saved("ind", {});
  ch.onchange = () => store("draw" + id, ch.shapes);
  ch.onmemo = (old, add) => formPopup(old ? "글자 고치기" : "글자 넣기", [{ k: "text", label: "내용", value: old, ph: "예: 여기서 사기", hint: "60자까지" }], old ? "고치기" : "넣기", async v => {
    const t = v.text.trim().slice(0, 60); if (!t) throw new Error("내용을 입력해 주세요."); add(t);
  });
  Object.assign(ch.style, saved("style", {}));
  // 고른 그림이 있으면 그 그림의 설정을, 없으면 다음에 그릴 설정을 보여 준다
  const panel = () => {
    const s = ch.picked, st = s || ch.style, kind = s ? s.k : ch.tool, color = s ? s.c : ch.style.c;
    document.querySelectorAll("[data-color]").forEach(b => b.classList.toggle("on", b.dataset.color === color));
    const any = $("#anycolor"); any.classList.toggle("on", color[0] === "#"); if (color[0] === "#") any.value = color;
    const v = { o: Math.round((1 - (st.o ?? 1)) * 100), b: st.b ?? 2.5, f: Math.round((st.f ?? .15) * 100) };
    document.querySelectorAll("[data-st]").forEach(i => { const k = i.dataset.st; if (+i.value !== v[k]) i.value = v[k]; i.nextElementSibling.textContent = k === "b" ? v[k] : v[k] + "%"; });
    $("[data-row=f]").hidden = !["rect", "memo"].includes(kind);
    $("[data-row=b] span").textContent = kind === "memo" ? "글자 크기" : "굵기";
    $("[data-edit]").hidden = !(s && s.k === "memo"); $("[data-del]").hidden = !s;
  };
  const restyle = (k, v) => { ch.style[k] = v; store("style", ch.style); if (ch.picked) ch.picked[k] = v; ch.draw(); panel(); };
  let sliding = false;
  const live = e => {
    const k = e.target.dataset.st, any = e.target.id === "anycolor"; if (!k && !any) return;
    if (ch.picked && !sliding) { sliding = true; ch.remember(); }  // 끄는 동안의 변화는 되돌리기 한 번으로
    if (any) restyle("c", e.target.value); else restyle(k, k === "o" ? 1 - e.target.value / 100 : k === "f" ? e.target.value / 100 : +e.target.value);
  };
  $("#pens").addEventListener("input", live);
  $("#pens").addEventListener("change", () => { if (sliding) { sliding = false; ch.onchange(); } });
  ch.onpick = () => { if (ch.picked && !ch.tool) pens("move"); else panel(); };
  ch.ondone = () => pens("move", true);
  const pens = (tool, keep) => {
    if (!keep && tool !== "move") ch.picked = null;
    ch.tool = tool; ch.hover = null; $("#pens").hidden = !tool; $("#chart").style.touchAction = tool ? "none" : "";
    $("[data-pen]").classList.toggle("on", !!tool); $("[data-pen]").setAttribute("aria-expanded", !!tool);
    document.querySelectorAll("[data-tool]").forEach(b => b.classList.toggle("on", b.dataset.tool === tool));
    panel();
    $("[data-magnet]").classList.toggle("on", ch.magnet); $("[data-magnet]").setAttribute("aria-pressed", ch.magnet);
    glide($("#pens")); ch.draw();
  };
  const full = on => { const c = $(".chartcard"); c.classList.toggle("full", on ?? !c.classList.contains("full")); const f = c.classList.contains("full"); $("[data-full]").textContent = f ? "작게 보기" : "크게 보기"; document.body.style.overflow = f ? "hidden" : ""; glide(c); };
  const onEsc = e => {
    if ($("dialog[open]") || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); ch.undo(); }
    if ((e.key === "Delete" || e.key === "Backspace") && ch.picked) { e.preventDefault(); ch.remove(ch.picked); }
    if (e.key === "Escape") { if (ch.tool) pens(null); else full(false); } };
  addEventListener("keydown", onEsc);
  const marks = () => {
    document.querySelectorAll("[data-tf]").forEach(b => b.classList.toggle("on", +b.dataset.tf === chartTf));
    document.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("on", b.dataset.mode === chartMode));
    glide(main);
  };
  marks();

  const form = () => {
    const lev = d.stock.max_leverage;
    put("#sides", html`${[["BUY", "구매", "buy"], ["SELL", "판매", "sell"], ...(lev > 1 ? [["LEV", "레버리지", ""]] : [])].map(([k, l, c]) => html`<button data-side="${k}" class="${c} ${o.side === k ? "on" : ""}">${l}</button>`)}`);
    const f = $("#of"), qty = f.qty ? f.qty.value : "1", limit = f.limit ? f.limit.value : n(d.stock.price), lv = f.lev ? f.lev.value : Math.min(2, lev);
    f._h = null;
    put(f, html`${o.side === "LEV" ? html`<div class="seg" data-g="pos"><button type="button" data-pos="LONG" class="buy ${o.pos === "LONG" ? "on" : ""}">오르면 수익 (롱)</button><button type="button" data-pos="SHORT" class="sell ${o.pos === "SHORT" ? "on" : ""}">내리면 수익 (숏)</button></div>
      <label class="f">배율<select name="lev">${Array.from({ length: lev - 1 }, (_, i) => i + 2).map(v => html`<option value="${v}" ${v == lv ? new Raw("selected") : ""}>${v}배</option>`)}</select></label>` :
      html`<div class="seg" data-g="type"><button type="button" data-type="MARKET" class="${o.type === "MARKET" ? "on" : ""}">지금 가격으로</button><button type="button" data-type="LIMIT" class="${o.type === "LIMIT" ? "on" : ""}">가격 정하기</button></div>
      ${o.type === "LIMIT" ? html`<label class="f">1주 가격<input name="limit" inputmode="numeric" data-money value="${limit}"></label>` : ""}`}
      <div><label class="f" for="qty">수량</label><div class="step" style="margin-top:6px"><button type="button" data-add="-1" aria-label="1주 빼기">−</button><input id="qty" name="qty" inputmode="numeric" data-money value="${qty}"><button type="button" data-add="1" aria-label="1주 더하기">+</button></div>
      <div class="quick">${[[.1, "10%"], [.25, "25%"], [.5, "50%"], [1, "최대"]].map(([v, l]) => html`<button type="button" data-pct="${v}">${l}</button>`)}</div></div>
      <div class="kv small" id="calc"></div><p class="err" role="alert"></p><button type="submit" class="btn wide ${o.side === "BUY" || (o.side === "LEV" && o.pos === "LONG") ? "red" : "sell"}" id="go"></button>`);
    calc();
  };
  const num = k => Number(($("#of")[k]?.value || "").replace(/,/g, "")) || 0;
  const unit = () => o.side !== "LEV" && o.type === "LIMIT" ? num("limit") : d.stock.price;
  const max = () => {
    const c = d.mine ? d.mine.cash : 0, h = d.mine && d.mine.holding, p = unit();
    if (!p) return 0;
    if (o.side === "SELL") return h ? h.qty - h.locked : 0;
    if (o.side === "LEV") return Math.floor(c / (p / num("lev") + p * d.lev_fee_rate / 100) * .9999);
    return Math.floor(c / (p * (1 + d.fee_rate / 100)) + 1e-9);
  };
  const calc = () => {
    const q = num("qty"), g = q * unit(), row = (a, b) => html`<div><span>${a}</span><b>${b}</b></div>`;
    if (o.side === "LEV") {
      const l = num("lev"), m = Math.ceil(g / l), mv = m * .9 / (q || 1), fee = Math.floor(g * d.lev_fee_rate / 100);
      put("#calc", html`${row("주문 가능", won(d.mine ? d.mine.cash : 0))}${row("거래 금액", won(g))}${row(`필요한 증거금`, won(m))}${row(`수수료 ${d.lev_fee_rate}%`, won(fee))}${row("강제청산 가격", won(Math.max(0, o.pos === "LONG" ? d.stock.price - mv : d.stock.price + mv)))}`);
    } else {
      const fee = Math.floor(g * d.fee_rate / 100), tax = o.side === "SELL" ? Math.floor(g * d.tax_rate / 100) : 0;
      put("#calc", html`${o.side === "BUY" ? row("주문 가능", won(d.mine ? d.mine.cash : 0)) : row("판매 가능", n(max()) + "주")}${row(`수수료 ${d.fee_rate}%`, won(fee))}${tax ? row(`매도세 ${d.tax_rate}%`, won(tax)) : ""}${row(o.side === "BUY" ? "총 구매 금액" : "받을 금액", won(o.side === "BUY" ? g + fee : g - fee - tax))}`);
    }
    put("#go", new Raw(!ME ? "로그인하고 거래하기" : { BUY: "구매하기", SELL: "판매하기", LEV: o.pos === "LONG" ? "롱 시작하기" : "숏 시작하기" }[o.side]));
  };
  const shut = () => document.body.classList.remove("ordering");
  dragClose($("#order"), $("#grab"), shut);
  main.onclick = async e => {
    const b = e.target.closest("button"); if (!b || !d) return;
    const x = b.dataset;
    if (x.tf) { chartTf = +x.tf; ch.off = 0; ch.hover = null; marks(); refresh(); }
    if (x.mode) { chartMode = ch.mode = x.mode; marks(); ch.update(ch.data, true); }
    if ("pen" in x) pens(ch.tool ? null : "pen");
    if (x.tool) pens(x.tool);
    if (x.color) {
      if (ch.picked) ch.remember();
      restyle("c", x.color); if (ch.picked) ch.onchange();
    }
    if ("undo" in x) ch.undo();
    if ("edit" in x) ch.editText(ch.picked);
    if ("del" in x) ch.remove(ch.picked);
    if ("magnet" in x) { ch.magnet = !ch.magnet; store("magnet", ch.magnet); pens(ch.tool, true); }
    if ("wipe" in x && ch.shapes.length && await ask("그림을 모두 지울까요?", "이 종목에 그린 것이 모두 사라져요.", "모두 지우기", true)) { ch.remember(); ch.shapes = []; ch.picked = null; ch.onchange(); ch.draw(); }
    if (x.zoom) { ch.zoom(ch.count * x.zoom); ch.draw(); }
    if ("full" in x) full();
    if ("ind" in x) formPopup("지표", [{ k: "ma", label: "이동평균선", type: "toggle", value: ch.ind.ma, hint: "최근 5·20·60개의 평균 가격" }, { k: "bb", label: "볼린저밴드", type: "toggle", value: ch.ind.bb, hint: "가격이 보통 움직이는 범위" }], "적용", async v => { ch.ind = v; store("ind", v); ch.draw(); });
    if (x.side) { o.side = x.side; form(); }
    if (x.type) { o.type = x.type; form(); }
    if (x.pos) { o.pos = x.pos; form(); }
    if (x.add) { $("#qty").value = n(Math.max(1, num("qty") + +x.add)); calc(); }
    if (x.pct) { $("#qty").value = n(Math.floor(max() * x.pct)); calc(); }
    if (x.open) { o.side = x.open; form(); document.body.classList.add("ordering"); }
    if ("shut" in x) shut();
    if ("alert" in x && !needLogin()) formPopup("가격 알림", [{ k: "price", label: "목표 가격", type: "money", value: d.stock.price }], "알림 만들기", async v => {
      await api("alerts", { stock_id: id, price: v.price }); toast("알림을 만들었어요");
    }, { intro: html`<p class="sub">지금 ${won(d.stock.price)}이에요. 목표 가격에 닿으면 알려드릴게요.</p>${d.mine.alerts.length ? html`<div class="list">${d.mine.alerts.map(a => html`<div class="item"><span class="mid"><b>${won(a.price)}</b><small>${a.up ? "이상 오르면" : "이하로 내리면"}</small></span><button class="btn gray s" data-delalert="${a.id}">삭제</button></div>`)}</div>` : ""}` });
  };
  document.body.onclick = e => { if (e.target === document.body) shut(); };  // 어두운 배경을 누르면 닫기
  $("#of").oninput = calc; $("#of").onchange = calc;
  onSubmit($("#of"), async v => {
    if (needLogin()) return;
    if (o.side === "LEV") {
      if (!await ask("레버리지로 거래할까요?", `${d.stock.name} ${v.qty}주를 ${v.lev}배로 거래해요.\n가격이 반대로 약 ${(90 / v.lev).toFixed(1)}% 움직이면 강제청산되고, 증거금 대부분을 잃어요.`, "거래하기", true)) return;
      await api("positions", { stock_id: id, side: o.pos, leverage: v.lev, qty: v.qty });
      toast("레버리지 거래를 시작했어요", { link: "#/me" });
    } else {
      const r = await api("orders", { stock_id: id, side: o.side, type: o.type, qty: v.qty, limit: v.limit });
      toast(r.status === "OPEN" ? "주문을 넣었어요" : `${v.qty}주를 ${o.side === "BUY" ? "샀어요" : "팔았어요"}`, { body: r.status === "OPEN" ? "가격이 맞으면 자동으로 체결돼요" : `1주에 ${won(r.price)}` });
    }
    cheer(); shut(); refresh();
  });
  return {
    every: 2000, async load() {
      const tf = chartTf;
      const nd = await api(`stocks/${id}?tf=${tf}`);
      if (tf !== chartTf) return;
      d = nd;
      const s = d.stock, m = d.mine, h = m && m.holding;
      put("#info", html`<div class="head" style="align-items:flex-start"><div><div class="sub">${s.name} <span class="small">${s.code}</span> ${kindTag(s)} ${halt(s)}</div><div class="big">${roll("s" + s.id, s.price, won(s.price))}</div><span class="${tone(s.change)}">오늘 ${sign(s.change)}원 (${rate(s.rate)})</span></div><button class="icon" data-alert aria-label="가격 알림 만들기" title="가격 알림">${icon("bell")}</button></div>
        ${!d.market_open ? html`<p class="note">지금은 점검 중이에요. 가격을 정한 주문은 넣을 수 있고, 다시 열리면 체결돼요.</p>` : ""}`);
      Object.assign(ch, { tf, avg: h ? h.avg : null }); ch.update(d.candles, lastTf !== tf); lastTf = tf;
      put("#holding", h || (m && (m.orders.length || m.positions.length)) ? html`<section class="card"><h2 style="margin-bottom:12px">내 투자</h2>${h ? html`<div class="grid2"><div class="stat"><span>평가금액</span><b>${won(h.qty * s.price)}</b></div><div class="stat"><span>수익</span><b class="${tone(s.price - h.avg)}">${rate((s.price / h.avg - 1) * 100)}</b></div><div class="stat"><span>보유 수량</span><b>${n(h.qty)}주</b></div><div class="stat"><span>평균 가격</span><b>${won(h.avg)}</b></div></div>` : ""}
        ${posList(m.positions)}${orderList(m.orders)}</section>` : html``);
      const kv = (a, b) => html`<div class="stat"><span>${a}</span><b>${b}</b></div>`;
      put("#facts", html`<h2 style="margin-bottom:12px">종목 정보</h2><div class="grid2">${kv("시작 가격", won(s.open))}${kv("오늘 최고", won(s.high))}${kv("오늘 최저", won(s.low))}${kv("오늘 거래량", n(s.volume) + "주")}${kv("시가총액", short(s.cap))}${s.upper ? html`${kv("오늘 상한가", won(s.upper))}${kv("오늘 하한가", won(s.lower))}` : ""}</div>
        ${s.descr && html`<p class="note pre" style="margin-top:16px">${s.descr}</p>`}
        ${s.components.length ? html`<h3 style="margin:20px 0 4px">${s.kind === "ETF" ? "담고 있는 종목" : "따라가는 종목"}</h3><div class="list">${s.components.map(c => html`<a class="item" href="#/s/${c.id}">${ava(c.name, c.id)}<span class="mid"><b>${c.name}</b></span><b>${s.kind === "ETF" ? c.weight + "%" : s.multiplier + "배"}</b></a>`)}</div>` : ""}`);
      const mx = Math.max(1, ...d.book.SELL.map(x => x[1]), ...d.book.BUY.map(x => x[1]));
      const bk = (a, c) => a.map(([p, q]) => html`<div><i style="width:${q / mx * 100}%;background:var(--${c})"></i><span class="${c}">${won(p)}</span><span>${n(q)}주</span></div>`);
      put("#book", html`<h2 style="margin-bottom:12px">대기 중인 주문</h2>${d.book.SELL.length + d.book.BUY.length ? html`<div class="book">${bk([...d.book.SELL].reverse(), "down")}<div><b>지금 ${won(s.price)}</b></div>${bk(d.book.BUY, "up")}</div>` : html`<p class="sub">가격을 정해 놓고 기다리는 주문이 없어요.</p>`}`);
      put("#snews", d.news.length ? html`<section class="card"><h2 style="margin-bottom:8px">종목·시장 뉴스</h2><div class="list">${d.news.map(newsItem)}</div></section>` : html``);
      if (first) { first = false; form(); } else calc();
    }, leave() { ch.ro.disconnect(); removeEventListener("keydown", onEsc); document.body.style.overflow = ""; document.body.classList.remove("stock", "ordering"); document.body.onclick = null; }
  };
};
const src = x => x.stock || { NOTICE: "공지", WORLD: "세계", SECTOR: x.sector + " 업종" }[x.category] || "뉴스";
const mood = x => x.impact > 0 ? html`<span class="tag red">호재</span>` : x.impact < 0 ? html`<span class="tag bad">악재</span>` : "";
const newsItem = x => html`<div class="item"><span class="mid"><b style="display:block">${x.title}</b>${x.body && html`<span class="sub pre">${x.body}</span>`}<small style="display:block">${x.stock ? html`<a href="#/s/${x.stock_id}"><u>${x.stock}</u></a>` : src(x)} · ${ago(x.created)} ${mood(x)}</small></span></div>`;
const posList = a => a.length ? html`<h3 style="margin:18px 0 4px">레버리지</h3><div class="list">${a.map(p => html`<div class="item"><span class="mid"><b>${p.name} <span class="tag ${p.side === "LONG" ? "red" : "bad"}">${p.side === "LONG" ? "롱" : "숏"} ${p.leverage}배</span></b><small>${n(p.qty)}주 · 진입 ${won(p.entry)} · 청산 ${won(p.liq)}</small></span><span class="right num"><b class="${tone(p.pnl)}">${sign(p.pnl)}원</b><small>${rate(p.pnl / p.margin * 100)}</small></span><button class="btn gray s" data-closepos="${p.id}">정리</button></div>`)}</div>` : "";
const orderList = a => a.length ? html`<h3 style="margin:18px 0 4px">기다리는 주문</h3><div class="list">${a.map(x => html`<div class="item"><span class="mid"><b>${x.name} ${n(x.qty)}주</b><small><span class="${x.side === "BUY" ? "up" : "down"}">${x.side === "BUY" ? "구매" : "판매"}</span> · 1주에 ${won(x.limit_price)}</small></span><button class="btn gray s" data-cancel="${x.id}">취소</button></div>`)}</div>` : "";

// ---------- 내 자산 ----------
PAGES.me = main => ({
  every: 2000, async load() {
    const p = await api("portfolio");
    const st = (a, b) => html`<div class="stat"><span>${a}</span><b>${b}</b></div>`;
    put(main, html`<section class="card"><span class="sub">내 총자산</span><div class="big">${roll("total", p.total, won(p.total))}</div><span class="${tone(p.pnl)}">평가손익 ${sign(p.pnl)}원</span>
      <div class="grid2" style="margin-top:20px">${st("쓸 수 있는 돈", won(p.cash - p.locked))}${st("주문에 묶인 돈", won(p.locked))}${st("주식", won(p.stock_value))}${st("레버리지", won(p.position_value))}</div></section>
      <section class="card"><h2 style="margin-bottom:8px">내 주식</h2>${p.holdings.length ? html`<div class="list">${p.holdings.map(h => html`<a class="item" href="#/s/${h.stock_id}">${ava(h.name, h.stock_id)}<span class="mid"><b>${h.name}</b><small>${n(h.qty)}주 · 평균 ${won(h.avg)}</small></span><span class="right num"><b>${won(h.value)}</b><small class="${tone(h.pnl)}">${sign(h.pnl)}원 (${rate(h.rate)})</small></span></a>`)}</div>` :
      html`<div class="empty">아직 가진 주식이 없어요.<br><a class="btn soft" href="#/">종목 둘러보기</a></div>`}${posList(p.positions)}${orderList(p.orders)}</section>
      <section class="card"><h2 style="margin-bottom:8px">주문 내역</h2>${p.history.length ? html`<div class="list">${p.history.map(x => html`<div class="item"><span class="mid"><b>${x.name} ${n(x.qty)}주</b><small>${when(x.done)}</small></span><span class="right num"><b class="${x.status === "CANCELED" ? "sub" : x.side === "BUY" ? "up" : "down"}">${x.status === "CANCELED" ? "취소됨" : x.side === "BUY" ? "구매" : "판매"}</b><small>${x.fill_price ? won(x.fill_price) : ""}</small></span></div>`)}</div>` : html`<p class="empty">주문한 내역이 없어요.</p>`}</section>`);
  }
});

// ---------- 이체 ----------
const ledgerItem = l => html`<div class="item"><span class="mid"><b>${l.type}</b><small>${l.memo && html`${l.memo}<br>`}${when(l.created)}</small></span><span class="right num"><b class="${l.amount > 0 ? "up" : ""}">${sign(l.amount)}원</b><small>${won(l.balance)}</small></span></div>`;
PAGES.bank = main => {
  let older = [], newest = [];
  put(main, html`<section class="card"><div class="head"><span class="sub">내 계좌 <b id="acc">${ME.account}</b></span><button class="btn gray s" id="copy">복사</button></div><div class="big" id="cash"></div><div class="small" id="lock"></div>
    <button class="btn wide" id="send" style="margin-top:20px">돈 보내기</button></section>
    <section class="card"><h2 style="margin-bottom:8px">거래내역</h2><div class="list" id="led"></div><button class="btn gray wide" id="more" hidden>더 보기</button></section>`);
  const draw = () => { const a = [...newest, ...older.filter(x => x.id < newest.at(-1)?.id)]; put("#led", a.length ? html`${a.map(ledgerItem)}` : html`<p class="empty">거래내역이 없어요.</p>`); return a; };
  $("#copy").onclick = () => navigator.clipboard.writeText(ME.account).then(() => toast("계좌번호를 복사했어요"), () => toast("복사하지 못했어요. 직접 선택해 주세요", { bad: true }));
  $("#more").onclick = async () => { const a = draw(), r = await api("ledger?before=" + a.at(-1).id); older = [...a.slice(newest.length), ...r]; draw(); if (r.length < 50) $("#more").hidden = true; };
  $("#send").onclick = () => {
    const d = formPopup("누구에게 보낼까요?", [{ k: "account", label: "받는 계좌번호", ph: "0000-0000", hint: "숫자 8자리" }], "다음", async v => {
      const r = await api("lookup?account=" + encodeURIComponent(v.account));
      const key = Date.now().toString(36) + Math.random().toString(36).slice(2);  // 다시 눌러도 한 번만 보내진다
      setTimeout(() => formPopup(`${r.name}님에게 보내기`, [{ k: "amount", label: "금액", type: "money", ph: "0" }, { k: "memo", label: "메모 (선택)" }], "보내기", async v => {
        await api("transfer", { account: r.account, amount: v.amount, memo: v.memo, key });
        toast(`${r.name}님에게 ${won(v.amount)}을 보냈어요`); cheer();
      }, { intro: html`<p class="sub">${r.account} · 보낼 수 있는 돈 ${won(ME.cash - ME.locked)}${r.fee ? html`<br>수수료 ${won(r.fee)}` : ""}</p>` }));
    });
    $("[name=account]", d).inputMode = "numeric";
  };
  let firstLoad = true;
  return { every: 2000, async load() {
    const [l] = await Promise.all([api("ledger"), loadMe()]);
    put("#cash", roll("cash", ME.cash - ME.locked, won(ME.cash - ME.locked))); put("#lock", html`${ME.locked ? `주문에 묶인 돈 ${won(ME.locked)} 제외` : ""}`);
    newest = l; draw(); if (firstLoad) { $("#more").hidden = l.length < 50; firstLoad = false; }
  } };
};

// ---------- 랭킹 ----------
PAGES.ranking = main => {
  let by = "rate";
  main.onclick = e => { const b = e.target.closest("[data-by]"); if (b) { by = b.dataset.by; refresh(); } };
  return { every: 6000, async load() {
    const r = await api("ranking?by=" + by), v = x => by === "rate" ? html`<b class="num ${tone(x.rate)}">${rate(x.rate)}</b>` : html`<b class="num">${short(x.total)}</b>`;
    const [a, b, c] = r.top;
    put(main, html`<div class="pad"><h1>투자 랭킹</h1></div><section class="card"><div class="seg" data-g="rank" style="margin-bottom:18px"><button data-by="rate" class="${by === "rate" ? "on" : ""}">수익률</button><button data-by="total" class="${by === "total" ? "on" : ""}">총자산</button></div>
      ${c ? html`<div class="podium" style="margin-bottom:12px">${[b, a, c].map(x => html`<div><div class="n">${x.rank}</div><b>${x.name}</b>${v(x)}</div>`)}</div>` : ""}
      <div class="list">${r.top.slice(c ? 3 : 0).map(x => html`<div class="item"><span class="rank">${x.rank}</span><span class="mid"><b>${x.name} ${x.me && html`<span class="tag blue">나</span>`}</b></span>${v(x)}</div>`)}</div>${r.top.length ? "" : html`<p class="empty">아직 참가자가 없어요.</p>`}</section>
      ${r.me ? html`<section class="card"><div class="head"><span>내 순위 <b>${r.me.rank}위</b> <span class="small">/ ${n(r.count)}명</span></span>${v(r.me)}</div></section>` : ""}
      <p class="small pad" style="padding-left:24px">입금, 이체, 이벤트로 받은 돈은 수익률에서 빼고 계산해요.</p>`);
  } };
};

// ---------- 혜택: 이벤트·대회 ----------
const phase = (c, now) => c.status === "DONE" || now >= c.ends ? ["종료", ""] : now < c.starts ? ["시작 전", "blue"] : ["진행 중", "red"];
PAGES.events = main => ({
  every: 4000, async load() {
    const d = await api("events");
    put(main, html`<div class="pad"><h1>이벤트와 대회</h1></div><section class="card"><h2 style="margin-bottom:8px">받을 수 있는 혜택</h2>${d.events.length ? html`<div class="list">${d.events.map(e => html`<div class="item"><span class="mid"><b>${e.title}</b><small class="pre">${e.body && e.body + "\n"}${e.kind === "DAILY" ? "매일" : "한 번"} ${won(e.reward)}${e.starts > d.now ? ` · ${when(e.starts)} 시작` : e.ends ? ` · ${left(e.ends - d.now)} 남음` : ""}</small></span><button class="btn s" data-claim="${e.id}" ${e.claimed || e.starts > d.now ? new Raw("disabled") : ""}>${e.claimed ? "받았어요" : e.starts > d.now ? "곧 시작" : "받기"}</button></div>`)}</div>` : html`<p class="empty">진행 중인 이벤트가 없어요.</p>`}</section>
      <section class="card"><h2 style="margin-bottom:8px">투자 대회</h2>${d.contests.length ? html`<div class="list">${d.contests.map(c => { const [l, t] = phase(c, d.now); return html`<a class="item" href="#/contest/${c.id}"><span class="mid"><b>${c.title}</b><small>${l === "종료" ? when(c.ends) + " 종료" : l === "시작 전" ? when(c.starts) + " 시작" : left(c.ends - d.now) + " 남음"} · ${n(c.count)}명 · 1등 ${short(c.prizes[0])}</small></span>${c.joined && html`<span class="tag">참가</span>`}<span class="tag ${t}">${l}</span></a>`; })}</div>` : html`<p class="empty">아직 열린 대회가 없어요.</p>`}</section>`);
  }
});
PAGES.contest = (main, id) => ({
  every: 4000, async load() {
    const d = await api("contests/" + Number(id)), c = d.contest, [l, t] = phase(c, d.now);
    put(main, html`<section class="card"><span class="tag ${t}">${l}</span><h1 style="margin:8px 0">${c.title}</h1><p class="sub pre">${c.body}</p>
      <div class="kv" style="margin:20px 0"><div><span>기간</span><b>${when(c.starts)} ~ ${when(c.ends)}</b></div><div><span>참가자</span><b>${n(c.count)}명</b></div>${c.prizes.map((p, i) => html`<div><span>${i + 1}등 상금</span><b>${won(p)}</b></div>`)}</div>
      ${l === "종료" ? "" : c.joined ? html`<p class="note">참가 중이에요. ${l === "시작 전" ? "대회가 시작될 때의 자산이 기준이 돼요." : "끝날 때 수익률로 순위를 정해요."}</p>` : html`<button class="btn wide" data-join="${c.id}">참가하기</button>`}
      <p class="hint" style="margin-top:10px">참가한 뒤의 수익률로 겨뤄요. 입금이나 이체로 늘어난 돈은 수익으로 치지 않아요.</p></section>
      <section class="card"><h2 style="margin-bottom:8px">순위</h2>${d.me ? html`<p class="note">내 순위 ${d.me.rank}위 · <span class="${tone(d.me.rate)}">${rate(d.me.rate)}</span></p>` : ""}${d.board.length ? html`<div class="list">${d.board.map(x => html`<div class="item"><span class="rank">${x.rank}</span><span class="mid"><b>${x.name} ${x.me && html`<span class="tag blue">나</span>`}</b>${x.prize ? html`<small>상금 ${won(x.prize)}</small>` : ""}</span><b class="${tone(x.rate)}">${rate(x.rate)}</b></div>`)}</div>` : html`<p class="empty">첫 번째로 참가해 보세요.</p>`}</section>`);
  }
});

// ---------- 뉴스·알림·프로필 ----------
const NEWS_TABS = { "": "전체", notice: "공지", company: "기업", world: "세계·업종" };
PAGES.news = (main, cat = "") => ({ every: 2000, async load() {
  const a = await api("news?cat=" + encodeURIComponent(cat));
  put(main, html`<div class="pad"><h1>뉴스</h1></div><section class="card"><div class="chips" data-g="news" style="margin-bottom:10px">${Object.entries(NEWS_TABS).map(([k, l]) => html`<a href="#/news/${k}" class="${k === cat ? "on" : ""}">${l}</a>`)}</div>${a.length ? html`<div class="list">${a.map(newsItem)}</div>` : html`<p class="empty">아직 뉴스가 없어요.</p>`}</section>`);
} });
PAGES.notifs = main => ({ every: 2000, async load() {
  const a = await api("notifs");
  put(main, html`<div class="pad"><h1>알림</h1></div><section class="card">${a.length ? html`<div class="list">${a.map(x => html`<a class="item" href="${x.link || "#/notifs"}"><span class="mid"><b>${x.title}</b><small>${x.body && html`${x.body}<br>`}${ago(x.created)}</small></span>${x.seen ? "" : html`<span class="dot" aria-label="새 알림"></span>`}</a>`)}</div>` : html`<p class="empty">받은 알림이 없어요.<br>체결, 입금, 목표 가격 알림이 여기에 모여요.</p>`}</section>`);
  if (a.some(x => !x.seen)) { await api("notifs/seen", {}); setBadge(0); }
} });
PAGES.profile = main => {
  put(main, html`<div class="pad"><h1>${ME.name}</h1><p class="sub">${ME.email} · ${ME.account}</p></div>
    <section class="card"><form novalidate id="pf">${field({ k: "name", label: "닉네임", value: ME.name, hint: "2~12자. 이체와 랭킹에 보여요." })}${field({ k: "hide_rank", type: "toggle", label: "랭킹에서 이름 숨기기", hint: "'익명'으로 보여요", value: ME.hide_rank })}${field({ k: "news_alert", type: "toggle", label: "보유 종목 뉴스 알림", hint: "내가 가진 주식에 뉴스가 나오면 알려드려요", value: ME.news_alert })}<p class="err" role="alert"></p><button class="btn" type="submit">저장</button></form></section>
    <section class="card"><h2 style="margin-bottom:14px">비밀번호 바꾸기</h2><form novalidate id="pw">${field({ k: "old", label: "현재 비밀번호", type: "password", auto: "current-password" })}${field({ k: "new", label: "새 비밀번호", type: "password", auto: "new-password", hint: "8자 이상" })}<p class="err" role="alert"></p><button class="btn gray" type="submit">바꾸기</button></form></section>
    <button class="btn gray" id="out" style="justify-self:center;background:none;color:var(--sub)">로그아웃</button>`);
  onSubmit($("#pf"), async v => { await api("profile", v); await loadMe(); shell(); toast("저장했어요"); });
  onSubmit($("#pw"), async v => { await api("password", v); $("#pw").reset(); toast("비밀번호를 바꿨어요"); });
  $("#out").onclick = async () => { await api("logout", {}); location.hash = "#/"; location.reload(); };
  return {};
};

// ---------- 로그인·가입 ----------
const auth = join => main => {
  put(main, html`<section class="card" style="margin-top:4vh"><h1 style="margin-bottom:6px">${join ? "이메일로 시작하기" : "로그인"}</h1><p class="sub" style="margin-bottom:24px">${join ? "가입하면 내 계좌가 바로 만들어져요." : "다시 만나서 반가워요."}</p>
    <form novalidate>${field({ k: "email", label: "이메일", type: "email", ph: "name@example.com", auto: "email" })}${field({ k: "password", label: "비밀번호", type: "password", auto: join ? "new-password" : "current-password", hint: join ? "8자 이상" : "" })}<p class="err" role="alert"></p>
    <button class="btn wide" type="submit">${join ? "가입하기" : "로그인"}</button></form>
    <p class="small" style="text-align:center;margin-top:20px">${join ? html`이미 계정이 있나요? <a href="#/login"><b>로그인</b></a>` : SIGNUP ? html`처음인가요? <a href="#/join"><b>가입하기</b></a>` : "지금은 새로 가입할 수 없어요."}</p></section>`);
  onSubmit($("form", main), async v => {
    await api(join ? "register" : "login", v); await loadMe(); shell(); location.hash = "#/";
    if (join) cheer();
    if (join) toast(`${ME.name}님, 환영해요!`, { body: `계좌번호 ${ME.account} · 지원금 ${won(ME.cash)}`, ms: 6000 });
  });
  return {};
};
PAGES.join = auth(true); PAGES.login = auth(false);
