"""VEND 모의투자 서버. 실행: python app.py"""
import functools
import json
import logging
import math
import os
import re
import secrets
import time

from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

import contest
import db
import engine
import newsroom
import trade
from trade import Fail, won

PERMS = {"users": "유저 관리", "money": "입출금", "stocks": "종목 관리", "market": "시장 설정", "news": "뉴스",
         "events": "이벤트·대회"}
MAX_MONEY = 10 ** 13
MAX_QTY = 10 ** 8

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
                  SESSION_COOKIE_SECURE=os.environ.get("HTTPS") == "1",
                  PERMANENT_SESSION_LIFETIME=14 * 86400, MAX_CONTENT_LENGTH=256 * 1024)
app.json.ensure_ascii = False


# ---------- 공통 ----------
@app.errorhandler(Fail)
def on_fail(e):
    return jsonify(error=str(e)), 400


@app.errorhandler(HTTPException)
def on_http(e):
    msg = {404: "찾을 수 없습니다.", 405: "잘못된 요청입니다."}.get(e.code, e.description)
    return jsonify(error=msg), e.code


@app.errorhandler(Exception)
def on_error(e):
    logging.exception("서버 오류")
    return jsonify(error="서버 오류가 발생했습니다."), 500


@app.before_request
def guard():
    # 다른 사이트의 폼 전송(CSRF)은 이 헤더를 붙일 수 없다.
    if request.method not in ("GET", "HEAD") and request.headers.get("X-App") != "1":
        return jsonify(error="잘못된 요청입니다."), 403


@app.after_request
def headers(r):
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["X-Frame-Options"] = "DENY"
    r.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
    if request.path.startswith("/api/"):
        r.headers["Cache-Control"] = "no-store"
        r.headers["X-Next-Tick"] = str(int(engine.until_tick() * 1000))
    return r


def body():
    b = request.get_json(silent=True)
    if not isinstance(b, dict):
        raise Fail("잘못된 요청입니다.")
    return b


def text(b, k, label, lo=1, hi=100):
    v = b.get(k, "")
    v = v.strip() if isinstance(v, str) else ""
    if not lo <= len(v) <= hi:
        raise Fail(f"{label}: {lo}~{hi}자로 입력하세요." if lo else f"{label}: {hi}자까지 입력할 수 있습니다.")
    return v


def number(b, k, label, lo, hi, whole=False):
    v = b.get(k)
    try:
        if isinstance(v, bool):
            raise ValueError
        f = float(v)
        if not math.isfinite(f) or (whole and f != int(f)):
            raise ValueError
    except (TypeError, ValueError):
        raise Fail(f"{label}: {'정수' if whole else '숫자'}를 입력하세요.")
    if not lo <= f <= hi:
        raise Fail(f"{label}: {lo:,}~{hi:,} 사이로 입력하세요.")
    return int(f) if whole else f


def choice(b, k, label, options):
    if b.get(k) not in options:
        raise Fail(f"{label}: 잘못된 값입니다.")
    return b[k]


def load_user():
    uid = session.get("uid")
    if not uid:
        return None
    with db.ro() as con:
        u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not u or u["session_ver"] != session.get("ver") or u["status"] == "banned":
        session.clear()
        return None
    return u


def login_required(f):
    @functools.wraps(f)
    def w(*a, **k):
        g.user = load_user()
        if not g.user:
            return jsonify(error="로그인이 필요합니다."), 401
        return f(*a, **k)
    return w


def active_required(f):
    @login_required
    @functools.wraps(f)
    def w(*a, **k):
        if g.user["status"] != "active":
            return jsonify(error="거래가 정지된 계정입니다. 관리자에게 문의하세요."), 403
        return f(*a, **k)
    return w


def perms_of(u):
    if u["role"] == "owner":
        return list(PERMS) + ["owner"]
    return [p for p in u["perms"].split(",") if p in PERMS] if u["role"] == "admin" else []


def admin_required(*need):
    """need 중 하나라도 있으면 통과. 비어 있으면 관리자 전체."""
    def deco(f):
        @login_required
        @functools.wraps(f)
        def w(*a, **k):
            have = perms_of(g.user)
            if g.user["role"] not in ("admin", "owner") or (need and not set(need) & set(have)):
                return jsonify(error="권한이 없습니다."), 403
            return f(*a, **k)
        return w
    return deco


def audit(con, action, detail):
    con.execute("INSERT INTO audit(admin_id,action,detail,created) VALUES(?,?,?,?)",
                (g.user["id"], action, detail, time.time()))


def rows(cur):
    return [dict(r) for r in cur]


def user_json(u):
    return {"id": u["id"], "email": u["email"], "hide_rank": u["hide_rank"], "news_alert": u["news_alert"], "name": u["name"], "account": u["account"], "role": u["role"],
            "status": u["status"], "cash": u["cash"], "locked": u["locked"], "perms": perms_of(u)}


def stock_json(st):
    p, prev = won(st["price"]), won(st["prev_close"])
    return {"id": st["id"], "code": st["code"], "name": st["name"], "kind": st["kind"], "sector": st["sector"],
            "price": p, "prev": prev, "change": p - prev, "rate": round((p - prev) / prev * 100, 2),
            "volume": st["day_volume"], "cap": p * st["shares"], "status": st["status"],
            "multiplier": st["multiplier"], "max_leverage": st["max_leverage"]}


# ---------- 계정 ----------
ADJ = "용감한 느긋한 반짝이는 배고픈 조용한 씩씩한 엉뚱한 부지런한 졸린 행복한".split()
ANIMAL = "고래 수달 너구리 부엉이 고슴도치 판다 여우 두루미 다람쥐 거북이".split()


def new_name(con):
    while True:
        name = f"{secrets.choice(ADJ)}{secrets.choice(ANIMAL)}{secrets.randbelow(10000)}"
        if not con.execute("SELECT 1 FROM users WHERE name=?", (name,)).fetchone():
            return name


def set_name(con, uid, name):
    if con.execute("SELECT 1 FROM users WHERE name=? AND id!=?", (name, uid)).fetchone():
        raise Fail("이미 사용 중인 닉네임입니다.")
    con.execute("UPDATE users SET name=? WHERE id=?", (name, uid))


def create_user(con, email, password, name=None, role="user", bonus=0):
    if con.execute("SELECT 1 FROM users WHERE email=?", (email,)).fetchone():
        raise Fail("이미 가입된 이메일입니다.")
    while True:  # 1000-0000 ~ 9999-9999
        n = secrets.randbelow(90_000_000) + 10_000_000
        account = f"{n // 10000}-{n % 10000:04d}"
        if not con.execute("SELECT 1 FROM users WHERE account=?", (account,)).fetchone():
            break
    uid = con.execute("INSERT INTO users(email,name,pw,account,role,created) VALUES(?,?,?,?,?,?)",
                      (email, name or new_name(con), generate_password_hash(password), account, role,
                       time.time())).lastrowid
    if bonus:
        db.move_cash(con, uid, bonus, "가입 지원금", "가상머니")
    return uid


def sign_in(uid, ver):
    session.clear()
    session.permanent = True
    session["uid"], session["ver"] = uid, ver


@app.post("/api/register")
def register():
    b = body()
    email = text(b, "email", "이메일", 5, 100).lower()
    if not re.fullmatch(r"[^@\s<>\"']+@[^@\s<>\"']+\.[^@\s<>\"']+", email):
        raise Fail("이메일 주소를 확인하세요.")
    pw = b.get("password")
    check_password(pw)
    with db.tx() as con:
        s = db.settings(con)
        if s["signup_open"] != "1":
            raise Fail("지금은 회원가입을 받지 않습니다.")
        uid = create_user(con, email, pw, bonus=int(s["signup_bonus"]))
    sign_in(uid, 1)
    return jsonify(ok=True)


def check_password(pw):
    if not isinstance(pw, str) or not 8 <= len(pw) <= 100:
        raise Fail("비밀번호: 8자 이상 입력하세요.")


_fails = {}
DUMMY_HASH = generate_password_hash(secrets.token_hex(8))


@app.post("/api/login")
def login():
    b = body()
    email, pw = str(b.get("email", ""))[:100].strip(), str(b.get("password", ""))[:100]
    key, now = (request.remote_addr, email.lower()), time.time()
    if len(_fails) > 10000:
        _fails.clear()
    recent = [t for t in _fails.get(key, []) if now - t < 300]
    if len(recent) >= 10:
        return jsonify(error="로그인 시도가 너무 많습니다. 5분 뒤에 다시 시도하세요."), 429
    with db.ro() as con:
        u = con.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if not check_password_hash(u["pw"] if u else DUMMY_HASH, pw) or not u:
        _fails[key] = recent + [now]
        raise Fail("이메일 또는 비밀번호가 맞지 않습니다.")
    if u["status"] == "banned":
        raise Fail("이용이 차단된 계정입니다.")
    _fails.pop(key, None)
    sign_in(u["id"], u["session_ver"])
    return jsonify(ok=True)


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.post("/api/password")
@login_required
def change_password():
    b = body()
    if not check_password_hash(g.user["pw"], str(b.get("old", ""))[:100]):
        raise Fail("현재 비밀번호가 맞지 않습니다.")
    check_password(b.get("new"))
    with db.tx() as con:
        con.execute("UPDATE users SET pw=?, session_ver=session_ver+1 WHERE id=?",
                    (generate_password_hash(b["new"]), g.user["id"]))
    sign_in(g.user["id"], g.user["session_ver"] + 1)
    return jsonify(ok=True)


@app.post("/api/profile")
@login_required
def profile():
    b = body()
    name = text(b, "name", "닉네임", 2, 12)
    with db.tx() as con:
        set_name(con, g.user["id"], name)
        con.execute("UPDATE users SET hide_rank=?, news_alert=? WHERE id=?",
                    (1 if b.get("hide_rank") else 0, 1 if b.get("news_alert", True) else 0, g.user["id"]))
    return jsonify(ok=True)


@app.get("/api/me")
def me():
    u = load_user()
    with db.ro() as con:
        signup = db.settings(con)["signup_open"] == "1"
    return jsonify(user=user_json(u) if u else None, signup_open=signup, perm_labels=PERMS)


# ---------- 시세 ----------
NEWS_SQL = "SELECT n.*,s.name stock FROM news n LEFT JOIN stocks s ON s.id=n.stock_id "


def news_json(cur):
    """정확한 영향 %는 숨기고 호재/악재 방향만 알려 준다."""
    out = rows(cur)
    for x in out:
        x["impact"] = (x["impact"] > 0) - (x["impact"] < 0)
    return out


@app.get("/api/market")
def market():
    with db.ro() as con:
        s = db.settings(con)
        st = [stock_json(r) for r in con.execute("SELECT * FROM stocks WHERE status!='DELISTED' ORDER BY id")]
        news = news_json(con.execute(NEWS_SQL + "WHERE category!='NOTICE' ORDER BY n.id DESC LIMIT 6"))
        notice = con.execute("SELECT id,title FROM news WHERE category='NOTICE' ORDER BY id DESC LIMIT 1").fetchone()
        now = time.time()
        ev = rows(con.execute("""SELECT id,title,kind,reward,ends FROM events
            WHERE starts<=? AND (ends IS NULL OR ends>?) ORDER BY ends IS NULL, ends LIMIT 3""", (now, now)))
        pop = con.execute("""SELECT 'e'||id id,title,body,created,'event' type FROM events
              WHERE popup=1 AND starts<=? AND (ends IS NULL OR ends>?)
            UNION ALL SELECT 'n'||id,title,body,created,'news' FROM news WHERE popup=1
            ORDER BY created DESC LIMIT 1""", (now, now)).fetchone()
    return jsonify(open=s["market_open"] == "1", stocks=st, news=news, events=ev, now=now,
                   notice=dict(notice) if notice else None, popup=dict(pop) if pop else None)


@app.get("/api/sparks")
def sparks():
    out = {}
    with db.ro() as con:
        for r in con.execute("SELECT stock_id,c FROM candles WHERE tf=300 AND t>? ORDER BY t",
                             (time.time() - 6 * 3600,)):
            out.setdefault(r["stock_id"], []).append(round(r["c"], 2))
    return jsonify(out)


@app.get("/api/news")
def news_list():
    cats = {"notice": "('NOTICE')", "company": "('COMPANY')", "world": "('WORLD','SECTOR')"}
    only = cats.get(request.args.get("cat"))
    with db.ro() as con:
        return jsonify(news_json(con.execute(
            NEWS_SQL + (f"WHERE category IN {only} " if only else "") + "ORDER BY n.id DESC LIMIT 100")))


def family(con, sid):
    """종목과 그 구성 종목(ETF·레버리지는 끝까지 따라간다)."""
    out, todo = set(), [sid]
    while todo:
        i = todo.pop()
        if i not in out:
            out.add(i)
            todo += [c for c, _ in json.loads(con.execute("SELECT components FROM stocks WHERE id=?", (i,)).fetchone()[0])]
    return sorted(out)


@app.get("/api/stocks/<int:sid>")
def stock_detail(sid):
    tf = request.args.get("tf", 60, int)
    if tf not in engine.TFS:
        tf = 60
    u = load_user()
    with db.ro() as con:
        st = con.execute("SELECT * FROM stocks WHERE id=? AND status!='DELISTED'", (sid,)).fetchone()
        if not st:
            return jsonify(error="없는 종목입니다."), 404
        s = db.settings(con)
        d = stock_json(st)
        lo, hi = engine.limits(st)
        limited = st["kind"] == "STOCK" and st["limit_pct"]
        d.update(descr=st["descr"], open=won(st["day_open"]), high=won(st["day_high"]), low=won(st["day_low"]),
                 upper=won(hi) if limited else None, lower=won(lo) if limited else None, components=[])
        for cid, w in json.loads(st["components"]):
            c = con.execute("SELECT id,name FROM stocks WHERE id=?", (cid,)).fetchone()
            d["components"].append({"id": c["id"], "name": c["name"], "weight": w})
        candles = [[r["t"], won(r["o"]), won(r["h"]), won(r["l"]), won(r["c"]), r["v"]] for r in con.execute(
            "SELECT * FROM (SELECT * FROM candles WHERE stock_id=? AND tf=? ORDER BY t DESC LIMIT 500) ORDER BY t",
            (sid, tf))]
        book = {}
        for side, order in (("SELL", "ASC"), ("BUY", "DESC")):
            book[side] = [[r[0], r[1]] for r in con.execute(
                f"""SELECT limit_price, SUM(qty) FROM orders WHERE status='OPEN' AND stock_id=? AND side=?
                GROUP BY limit_price ORDER BY limit_price {order} LIMIT 5""", (sid, side))]
        ids = family(con, sid)
        news = news_json(con.execute(NEWS_SQL + f"""WHERE n.stock_id IN ({','.join('?' * len(ids))})
            OR category='WORLD' OR (category='SECTOR' AND n.sector IN (SELECT sector FROM stocks
            WHERE id IN ({','.join('?' * len(ids))}))) ORDER BY n.id DESC LIMIT 6""", (*ids, *ids)))
        mine = None
        if u:
            h = con.execute("SELECT qty,locked,avg FROM holdings WHERE user_id=? AND stock_id=?",
                            (u["id"], sid)).fetchone()
            mine = {"cash": u["cash"] - u["locked"], "holding": dict(h) if h else None,
                    "alerts": rows(con.execute("SELECT id,price,up FROM alerts WHERE user_id=? AND stock_id=?",
                                               (u["id"], sid))),
                    "orders": open_orders(con, u["id"], sid), "positions": open_positions(con, u["id"], sid)}
    return jsonify(stock=d, candles=candles, book=book, news=news, mine=mine, market_open=s["market_open"] == "1",
                   fee_rate=float(s["fee_rate"]), lev_fee_rate=float(s["lev_fee_rate"]),
                   tax_rate=float(s["tax_rate"]) if st["kind"] == "STOCK" else 0)


# ---------- 거래 ----------
def open_orders(con, uid, sid=None):
    return rows(con.execute("""SELECT o.id,o.side,o.qty,o.limit_price,o.created,o.stock_id,s.name FROM orders o
        JOIN stocks s ON s.id=o.stock_id WHERE o.user_id=? AND o.status='OPEN' AND (? IS NULL OR o.stock_id=?)
        ORDER BY o.id DESC""", (uid, sid, sid)))


def open_positions(con, uid, sid=None):
    out = []
    for p in con.execute("""SELECT p.*,s.name,s.price FROM positions p JOIN stocks s ON s.id=p.stock_id
        WHERE p.user_id=? AND p.status='OPEN' AND (? IS NULL OR p.stock_id=?) ORDER BY p.id DESC""", (uid, sid, sid)):
        price = won(p["price"])
        move = p["margin"] * (1 - trade.LIQUIDATION) / p["qty"]
        out.append({"id": p["id"], "stock_id": p["stock_id"], "name": p["name"], "side": p["side"],
                    "leverage": p["leverage"], "qty": p["qty"], "entry": p["entry"], "margin": p["margin"],
                    "price": price, "pnl": trade.pnl_of(p, price),
                    "liq": max(0, round(p["entry"] - move if p["side"] == "LONG" else p["entry"] + move))})
    return out


def portfolio_of(con, u):
    hold = []
    for h in con.execute("""SELECT h.*,s.name,s.code,s.price,s.prev_close FROM holdings h
        JOIN stocks s ON s.id=h.stock_id WHERE h.user_id=? ORDER BY h.qty*s.price DESC""", (u["id"],)):
        price = won(h["price"])
        hold.append({"stock_id": h["stock_id"], "name": h["name"], "code": h["code"], "qty": h["qty"],
                     "locked": h["locked"], "avg": h["avg"], "price": price, "value": price * h["qty"],
                     "pnl": round((price - h["avg"]) * h["qty"]), "rate": round((price / h["avg"] - 1) * 100, 2)})
    pos = open_positions(con, u["id"])
    value = sum(h["value"] for h in hold)
    pos_value = sum(max(0, p["margin"] + p["pnl"]) for p in pos)
    return {"cash": u["cash"], "locked": u["locked"], "holdings": hold, "positions": pos,
            "orders": open_orders(con, u["id"]), "stock_value": value, "position_value": pos_value,
            "pnl": sum(h["pnl"] for h in hold) + sum(p["pnl"] for p in pos), "total": u["cash"] + value + pos_value}


def ledger_of(con, uid, before=None):
    return rows(con.execute("SELECT * FROM ledger WHERE user_id=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT 50",
                            (uid, before, before)))


@app.post("/api/orders")
@active_required
def order():
    b = body()
    sid = number(b, "stock_id", "종목", 1, 10**9, True)
    side = choice(b, "side", "구분", ("BUY", "SELL"))
    type_ = choice(b, "type", "주문 유형", ("MARKET", "LIMIT"))
    qty = number(b, "qty", "수량", 1, MAX_QTY, True)
    limit = number(b, "limit", "주문 가격", 1, 10**9, True) if type_ == "LIMIT" else None
    with db.tx() as con:
        return jsonify(trade.place(con, g.user["id"], sid, side, type_, qty, limit))


@app.post("/api/orders/<int:oid>/cancel")
@login_required
def order_cancel(oid):
    with db.tx() as con:
        o = con.execute("SELECT * FROM orders WHERE id=? AND user_id=? AND status='OPEN'",
                        (oid, g.user["id"])).fetchone()
        if not o:
            raise Fail("이미 체결되었거나 취소된 주문입니다.")
        trade.cancel(con, o)
    return jsonify(ok=True)


@app.post("/api/positions")
@active_required
def position_open():
    b = body()
    sid = number(b, "stock_id", "종목", 1, 10**9, True)
    side = choice(b, "side", "방향", ("LONG", "SHORT"))
    lev = number(b, "leverage", "배율", 2, 100, True)
    qty = number(b, "qty", "수량", 1, MAX_QTY, True)
    with db.tx() as con:
        trade.open_position(con, g.user["id"], sid, side, lev, qty)
    return jsonify(ok=True)


@app.post("/api/positions/<int:pid>/close")
@active_required
def position_close(pid):
    with db.tx() as con:
        p = con.execute("SELECT * FROM positions WHERE id=? AND user_id=? AND status='OPEN'",
                        (pid, g.user["id"])).fetchone()
        if not p:
            raise Fail("이미 청산된 포지션입니다.")
        trade.close_position(con, p, trade.tradable(con, p["stock_id"]), db.settings(con))
    return jsonify(ok=True)


@app.get("/api/portfolio")
@login_required
def portfolio():
    with db.ro() as con:
        d = portfolio_of(con, g.user)
        d["history"] = rows(con.execute("""SELECT o.*,s.name FROM orders o JOIN stocks s ON s.id=o.stock_id
            WHERE o.user_id=? AND o.status!='OPEN' ORDER BY o.done DESC LIMIT 30""", (g.user["id"],)))
    return jsonify(d)


# ---------- 계좌·이체 ----------
@app.get("/api/ledger")
@login_required
def ledger():
    with db.ro() as con:
        return jsonify(ledger_of(con, g.user["id"], request.args.get("before", None, int)))


def find_account(con, raw):
    digits = re.sub(r"\D", "", str(raw or ""))
    r = con.execute("SELECT * FROM users WHERE replace(account,'-','')=? AND status!='banned'", (digits,)).fetchone()
    if not r:
        raise Fail("계좌를 찾을 수 없습니다. 계좌번호를 확인하세요.")
    return r


@app.get("/api/lookup")
@login_required
def lookup():
    with db.ro() as con:
        r = find_account(con, request.args.get("account"))
        fee = int(db.settings(con)["transfer_fee"])
    return jsonify(name=r["name"], account=r["account"], fee=fee)


@app.post("/api/transfer")
@active_required
def transfer():
    b = body()
    amount = number(b, "amount", "금액", 1, MAX_MONEY, True)
    memo = text(b, "memo", "메모", 0, 30)
    key = text(b, "key", "요청 번호", 0, 40)
    me_ = g.user
    with db.tx() as con:
        done = key and con.execute("SELECT name FROM sent WHERE user_id=? AND key=?", (me_["id"], key)).fetchone()
        if done:
            return jsonify(ok=True, name=done["name"])
        s = db.settings(con)
        fee = int(s["transfer_fee"])
        if s["transfer_open"] != "1":
            raise Fail("지금은 이체가 중지되어 있습니다.")
        to = find_account(con, b.get("account"))
        if to["id"] == me_["id"]:
            raise Fail("내 계좌로는 보낼 수 없습니다.")
        if trade.available(con, me_["id"]) < amount + fee:
            raise Fail("잔액이 부족합니다.")
        tail = f" · {memo}" if memo else ""
        db.move_cash(con, me_["id"], -amount, "이체 출금", f"{to['name']} {to['account']}{tail}")
        if fee:
            db.move_cash(con, me_["id"], -fee, "이체 수수료")
        db.move_cash(con, to["id"], amount, "이체 입금", f"{me_['name']} {me_['account']}{tail}")
        if key:
            con.execute("INSERT INTO sent VALUES(?,?,?,?)", (me_["id"], key, to["name"], time.time()))
    return jsonify(ok=True, name=to["name"])


# ---------- 관리자: 유저 ----------
def target(con, uid):
    """일반 관리자는 관리자 계정(자기 자신 포함)을 바꿀 수 없다."""
    u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not u:
        raise Fail("없는 유저입니다.")
    if g.user["role"] != "owner" and u["role"] != "user":
        raise Fail("관리자 계정은 소유자만 변경할 수 있습니다.")
    return u


@app.get("/api/admin/summary")
@admin_required()
def a_summary():
    with db.ro() as con:
        q = lambda sql, *a: con.execute(sql, a).fetchone()[0] or 0
        day = engine.bucket(time.time(), 86400)
        return jsonify(
            users=q("SELECT COUNT(*) FROM users"), new_users=q("SELECT COUNT(*) FROM users WHERE created>=?", day),
            cash=q("SELECT SUM(cash) FROM users"),
            stock_value=int(q("SELECT SUM(h.qty*s.price) FROM holdings h JOIN stocks s ON s.id=h.stock_id")),
            stocks=q("SELECT COUNT(*) FROM stocks WHERE status!='DELISTED'"),
            trades=q("SELECT COUNT(*) FROM orders WHERE status='FILLED' AND done>=?", day),
            positions=q("SELECT COUNT(*) FROM positions WHERE status='OPEN'"),
            settings=db.settings(con))


@app.get("/api/admin/users")
@admin_required("users", "money")
def a_users():
    q = request.args.get("q", "").strip()[:50]
    page = max(0, request.args.get("page", 0, int))
    with db.ro() as con:
        where = """FROM users WHERE instr(lower(email),lower(?)) OR instr(name,?) OR instr(replace(account,'-',''),
            replace(?,'-',''))"""
        total = con.execute("SELECT COUNT(*) " + where, (q, q, q)).fetchone()[0]
        us = [dict(user_json(u), created=u["created"]) for u in
              con.execute(f"SELECT * {where} ORDER BY id DESC LIMIT 30 OFFSET ?", (q, q, q, page * 30))]
    return jsonify(total=total, users=us)


@app.get("/api/admin/users/<int:uid>")
@admin_required("users", "money")
def a_user(uid):
    with db.ro() as con:
        u = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        if not u:
            raise Fail("없는 유저입니다.")
        return jsonify(user=dict(user_json(u), created=u["created"]), portfolio=portfolio_of(con, u),
                       ledger=ledger_of(con, uid))


@app.post("/api/admin/users/<int:uid>/money")
@admin_required("money")
def a_money(uid):
    b = body()
    kind = choice(b, "kind", "구분", ("IN", "OUT"))
    amount = number(b, "amount", "금액", 1, MAX_MONEY, True)
    memo = text(b, "memo", "메모", 0, 50)
    with db.tx() as con:
        u = target(con, uid)
        if kind == "OUT" and trade.available(con, uid) < amount:
            raise Fail("출금 가능 금액이 부족합니다. (주문에 묶인 금액 제외)")
        bal = db.move_cash(con, uid, amount if kind == "IN" else -amount,
                           "관리자 입금" if kind == "IN" else "관리자 출금", memo)
        audit(con, "입금" if kind == "IN" else "출금", f"{u['email']} {amount:,}원 → 잔액 {bal:,}원 {memo}")
    return jsonify(ok=True, balance=bal)


@app.post("/api/admin/users/<int:uid>/shares")
@admin_required("money")
def a_shares(uid):
    b = body()
    qty = number(b, "qty", "수량", -MAX_QTY, MAX_QTY, True)
    if not qty:
        raise Fail("수량을 입력하세요.")
    sid = number(b, "stock_id", "종목", 1, 10**9, True)
    with db.tx() as con:
        u = target(con, uid)
        st = con.execute("SELECT * FROM stocks WHERE id=? AND status!='DELISTED'", (sid,)).fetchone()
        if not st:
            raise Fail("없는 종목입니다.")
        if qty > 0:
            trade.add_shares(con, uid, sid, qty, won(st["price"]))
        else:
            h = con.execute("SELECT qty-locked FROM holdings WHERE user_id=? AND stock_id=?", (uid, sid)).fetchone()
            if not h or h[0] < -qty:
                raise Fail("회수할 수 있는 수량이 부족합니다.")
            con.execute("UPDATE holdings SET qty=qty+? WHERE user_id=? AND stock_id=?", (qty, uid, sid))
            con.execute("DELETE FROM holdings WHERE qty=0")
        contest.record_grant(con, uid, qty * won(st["price"]))
        audit(con, "주식 지급" if qty > 0 else "주식 회수", f"{u['email']} {st['name']} {abs(qty):,}주")
    return jsonify(ok=True)


@app.post("/api/admin/users/<int:uid>/update")
@admin_required("users")
def a_user_update(uid):
    b = body()
    name = text(b, "name", "닉네임", 2, 20)
    status = choice(b, "status", "상태", ("active", "frozen", "banned"))
    pw = b.get("password") or None
    if pw:
        check_password(pw)
    with db.tx() as con:
        u = target(con, uid)
        if u["role"] == "owner" and status != "active":
            raise Fail("소유자 계정은 정지할 수 없습니다.")
        set_name(con, uid, name)
        con.execute("UPDATE users SET status=? WHERE id=?", (status, uid))
        if pw:
            con.execute("UPDATE users SET pw=?, session_ver=session_ver+1 WHERE id=?",
                        (generate_password_hash(pw), uid))
        audit(con, "유저 수정", f"{u['email']} 상태 {u['status']}→{status}" + (" · 비밀번호 재설정" if pw else ""))
    return jsonify(ok=True)


@app.post("/api/admin/users/<int:uid>/perms")
@admin_required("owner")
def a_perms(uid):
    p = body().get("perms")
    if not isinstance(p, list) or any(x not in list(PERMS) for x in p):
        raise Fail("잘못된 권한입니다.")
    with db.tx() as con:
        u = target(con, uid)
        if u["role"] == "owner":
            raise Fail("소유자 권한은 바꿀 수 없습니다.")
        con.execute("UPDATE users SET role=?, perms=? WHERE id=?", ("admin" if p else "user", ",".join(p), uid))
        audit(con, "권한 변경", f"{u['email']}: {', '.join(PERMS[x] for x in p) or '일반 유저'}")
    return jsonify(ok=True)


# ---------- 관리자: 종목 ----------
def get_stock(con, sid):
    st = con.execute("SELECT * FROM stocks WHERE id=? AND status!='DELISTED'", (sid,)).fetchone()
    if not st:
        raise Fail("없는 종목입니다.")
    return st


def stock_fields(con, b, kind, sid=None):
    f = {"name": text(b, "name", "종목명", 1, 30), "sector": text(b, "sector", "업종", 0, 20),
         "descr": text(b, "descr", "설명", 0, 500),
         "shares": number(b, "shares", "발행 주식 수", 1, 10**9, True),
         "max_leverage": number(b, "max_leverage", "레버리지 거래 한도", 1, 100, True)}
    if kind == "STOCK":
        f["volatility"] = number(b, "volatility", "변동성", 0, 200)
        f["drift"] = number(b, "drift", "추세", -100, 100)
        f["auto_news"] = 1 if b.get("auto_news", True) else 0
        f["limit_pct"] = number(b, "limit_pct", "상하한가", 0, 99)
        return f
    comps = b.get("components")
    if not isinstance(comps, list) or not comps:
        raise Fail("구성 종목을 하나 이상 고르세요.")
    if kind == "LEVERAGE" and len(comps) != 1:
        raise Fail("레버리지 상품은 기초 종목이 하나여야 합니다.")
    out = []
    for c in comps:
        c = c if isinstance(c, dict) else {}
        cid = number(c, "id", "구성 종목", 1, 10**9, True)
        w = 100 if kind == "LEVERAGE" else number(c, "weight", "비중", 0.01, 100)
        get_stock(con, cid)
        if sid and cid >= sid:
            raise Fail("이 상품보다 먼저 만든 종목만 담을 수 있습니다.")
        if cid in [x[0] for x in out]:
            raise Fail("같은 종목이 두 번 들어 있습니다.")
        out.append([cid, w])
    if abs(sum(w for _, w in out) - 100) > 0.01:
        raise Fail("비중의 합이 100%가 되어야 합니다.")
    f["components"] = json.dumps(out)
    f["multiplier"] = number(b, "multiplier", "배율", -5, 5) if kind == "LEVERAGE" else 1
    if not f["multiplier"]:
        raise Fail("배율은 0이 될 수 없습니다.")
    return f


def insert_stock(con, code, kind, price, f):
    now = time.time()
    f = dict(f, code=code, kind=kind, price=price, prev_close=price, day_open=price, day_high=price, day_low=price,
             day=engine.bucket(now, 86400), created=now)
    return con.execute(f"INSERT INTO stocks({','.join(f)}) VALUES({','.join('?' * len(f))})",
                       list(f.values())).lastrowid


@app.get("/api/admin/stocks")
@admin_required("stocks", "money", "news")
def a_stocks():
    with db.ro() as con:
        out = []
        for r in con.execute("SELECT * FROM stocks WHERE status!='DELISTED' ORDER BY id"):
            d = dict(r)
            d["components"] = json.loads(d["components"])
            d["path_left"] = max(0, d["path_dur"] - d["path_pos"]) if d.pop("path") else None
            d["price"], d["prev_close"] = won(d["price"]), won(d["prev_close"])
            out.append(d)
    return jsonify(out)


@app.post("/api/admin/stocks")
@admin_required("stocks")
def a_stock_create():
    b = body()
    kind = choice(b, "kind", "종류", ("STOCK", "ETF", "LEVERAGE"))
    code = text(b, "code", "종목코드", 2, 10).upper()
    if not re.fullmatch(r"[A-Z0-9]+", code):
        raise Fail("종목코드는 영문과 숫자만 쓸 수 있습니다.")
    price = number(b, "price", "시작 가격", 1, 10**8, True)
    with db.tx() as con:
        if con.execute("SELECT 1 FROM stocks WHERE code=?", (code,)).fetchone():
            raise Fail("이미 사용한 종목코드입니다.")
        sid = insert_stock(con, code, kind, price, stock_fields(con, b, kind))
        audit(con, "종목 상장", f"{b['name']} ({code}) {price:,}원")
    return jsonify(id=sid)


@app.post("/api/admin/stocks/<int:sid>/update")
@admin_required("stocks")
def a_stock_update(sid):
    b = body()
    with db.tx() as con:
        st = get_stock(con, sid)
        f = stock_fields(con, b, st["kind"], sid)
        con.execute(f"UPDATE stocks SET {','.join(k + '=?' for k in f)} WHERE id=?", [*f.values(), sid])
        audit(con, "종목 수정", st["name"])
    return jsonify(ok=True)


def base_stock(con, sid):
    st = get_stock(con, sid)
    if st["kind"] != "STOCK":
        raise Fail("ETF와 레버리지 상품은 기초 종목을 따라 움직입니다. 기초 종목의 가격을 바꾸세요.")
    return st


@app.post("/api/admin/stocks/<int:sid>/price")
@admin_required("stocks")
def a_stock_price(sid):
    price = number(body(), "price", "가격", 1, 10**8, True)
    with db.tx() as con:
        st = base_stock(con, sid)
        lo, hi = engine.limits(st)
        if not lo - 1 < price < hi + 1:
            raise Fail(f"상하한가 범위({won(lo):,}~{won(hi):,}원)를 벗어났습니다. 종목 설정에서 상하한가를 0으로 하면 제한이 없어집니다.")
        con.execute("UPDATE stocks SET pending=?, path=NULL, news_left=0 WHERE id=?", (price, sid))
        audit(con, "가격 변경", f"{st['name']} {won(st['price']):,}→{price:,}원")
    return jsonify(ok=True)


@app.post("/api/admin/stocks/<int:sid>/path")
@admin_required("stocks")
def a_stock_path(sid):
    """그린 차트: points는 현재가 대비 등락률(%) 목록. 비우면 취소."""
    b = body()
    pts = b.get("points")
    with db.tx() as con:
        st = base_stock(con, sid)
        if not pts:
            con.execute("UPDATE stocks SET path=NULL WHERE id=?", (sid,))
            audit(con, "차트 시나리오 취소", st["name"])
            return jsonify(ok=True)
        if not isinstance(pts, list) or not 2 <= len(pts) <= 500:
            raise Fail("차트를 다시 그려 주세요.")
        pts = [number({"p": p}, "p", "등락률", -99, 1000) for p in pts]
        minutes = number(b, "minutes", "진행 시간(분)", 1, 10080)
        con.execute("UPDATE stocks SET path=?, path_base=price, path_dur=?, path_pos=0, pending=NULL, news_left=0 WHERE id=?",
                    (json.dumps(pts), minutes * 60, sid))
        audit(con, "차트 시나리오", f"{st['name']} {minutes:g}분, 최종 {pts[-1]:+.1f}%")
    return jsonify(ok=True)


@app.post("/api/admin/stocks/<int:sid>/status")
@admin_required("stocks")
def a_stock_status(sid):
    status = choice(body(), "status", "상태", ("LISTED", "HALTED", "DELISTED"))
    with db.tx() as con:
        st = get_stock(con, sid)
        if status == "DELISTED":
            for o in con.execute("SELECT name,components FROM stocks WHERE status!='DELISTED'"):
                if sid in [c[0] for c in json.loads(o["components"])]:
                    raise Fail(f"'{o['name']}'의 기초 종목이라 폐지할 수 없습니다. 그 상품을 먼저 폐지하세요.")
            trade.delist(con, st)
        else:
            con.execute("UPDATE stocks SET status=? WHERE id=?", (status, sid))
        audit(con, {"LISTED": "거래 재개", "HALTED": "거래 정지", "DELISTED": "상장폐지"}[status], st["name"])
    return jsonify(ok=True)


@app.post("/api/admin/stocks/<int:sid>/dividend")
@admin_required("stocks")
def a_dividend(sid):
    per = number(body(), "amount", "주당 배당금", 1, 10**6, True)
    with db.tx() as con:
        st = get_stock(con, sid)
        hs = con.execute("SELECT * FROM holdings WHERE stock_id=?", (sid,)).fetchall()
        for h in hs:
            db.move_cash(con, h["user_id"], per * h["qty"], "배당금", f"{st['name']} {h['qty']:,}주 × {per:,}원")
        audit(con, "배당 지급", f"{st['name']} 주당 {per:,}원, {len(hs)}명")
    return jsonify(count=len(hs))


# ---------- 관리자: 시장·뉴스·기록 ----------
@app.post("/api/admin/settings")
@admin_required("market")
def a_settings():
    b, new = body(), {}
    for k in ("market_open", "signup_open", "transfer_open"):
        if k in b:
            new[k] = "1" if b[k] else "0"
    if "signup_bonus" in b:
        new["signup_bonus"] = number(b, "signup_bonus", "가입 지원금", 0, 10**10, True)
    if "transfer_fee" in b:
        new["transfer_fee"] = number(b, "transfer_fee", "이체 수수료", 0, 10**7, True)
    if "news_per_hour" in b:
        new["news_per_hour"] = number(b, "news_per_hour", "시간당 자동 뉴스", 0, 60)
        new["news_power"] = number(b, "news_power", "뉴스 영향 세기", 0, 500)
    for k, label in (("fee_rate", "매매 수수료"), ("lev_fee_rate", "레버리지 수수료"), ("tax_rate", "매도세")):
        if k in b:
            new[k] = number(b, k, label, 0, 10)
    with db.tx() as con:
        for k, v in new.items():
            con.execute("UPDATE settings SET v=? WHERE k=?", (str(v), k))
        audit(con, "시장 설정", ", ".join(f"{k}={v}" for k, v in new.items()))
    return jsonify(ok=True)


@app.post("/api/admin/news")
@admin_required("news")
def a_news():
    b = body()
    cat = choice(b, "category", "종류", ("NOTICE", "COMPANY", "SECTOR", "WORLD"))
    title, content = text(b, "title", "제목", 1, 80), text(b, "body", "내용", 0, 2000)
    sid = number(b, "stock_id", "종목", 1, 10**9, True) if cat == "COMPANY" else None
    sector = text(b, "sector", "업종", 1, 20) if cat == "SECTOR" else ""
    impact = number(b, "impact", "주가 영향", -90, 300) if cat != "NOTICE" and b.get("impact") not in (None, "") else 0
    mode = choice(b, "mode", "반영 방식", ("now", "slow", "auto")) if b.get("mode") else "now"
    if impact and "stocks" not in perms_of(g.user):
        raise Fail("주가를 움직이려면 종목 관리 권한이 필요합니다.")
    with db.tx() as con:
        if sid:
            get_stock(con, sid)
        if impact:
            hit = newsroom.targets(con, cat, sid, sector)
            if not hit:
                raise Fail("영향을 받을 주식이 없습니다. ETF와 레버리지 상품은 기초 종목을 고르세요.")
            for st in hit:
                if st["path"]:  # 회사 뉴스는 그린 차트보다 우선한다
                    con.execute("UPDATE stocks SET path=NULL WHERE id=?", (st["id"],))
                newsroom.push(con, st, impact, mode)
        newsroom.publish(con, time.time(), cat, title, content, sid, sector, impact, 1 if b.get("popup") else 0)
        if b.get("notify"):
            db.broadcast(con, title, "공지" if cat == "NOTICE" else "새 뉴스", "#/news/" + (
                "notice" if cat == "NOTICE" else ""))
        audit(con, "뉴스 등록", title + (f" (주가 {impact:+g}%)" if impact else ""))
    return jsonify(ok=True)


@app.post("/api/admin/news/<int:nid>/delete")
@admin_required("news")
def a_news_delete(nid):
    with db.tx() as con:
        con.execute("DELETE FROM news WHERE id=?", (nid,))
        audit(con, "뉴스 삭제", f"#{nid}")
    return jsonify(ok=True)


@app.get("/api/admin/logs")
@admin_required("owner")
def a_logs():
    with db.ro() as con:
        return jsonify(rows(con.execute("""SELECT a.*,u.email FROM audit a JOIN users u ON u.id=a.admin_id
            ORDER BY a.id DESC LIMIT 200""")))


# ---------- 알림 ----------
@app.get("/api/notifs")
@login_required
def notifs():
    with db.ro() as con:
        return jsonify(rows(con.execute("SELECT * FROM notifs WHERE user_id=? ORDER BY id DESC LIMIT 50",
                                        (g.user["id"],))))


@app.post("/api/notifs/seen")
@login_required
def notifs_seen():
    with db.tx() as con:
        con.execute("UPDATE notifs SET seen=1 WHERE user_id=? AND seen=0", (g.user["id"],))
    return jsonify(ok=True)


@app.post("/api/alerts")
@login_required
def alert_add():
    b = body()
    sid = number(b, "stock_id", "종목", 1, 10**9, True)
    price = number(b, "price", "목표 가격", 1, 10**9, True)
    with db.tx() as con:
        st = get_stock(con, sid)
        now_price = won(st["price"])
        if price == now_price:
            raise Fail("지금 가격과 다른 가격을 입력하세요.")
        if con.execute("SELECT COUNT(*) FROM alerts WHERE user_id=?", (g.user["id"],)).fetchone()[0] >= 50:
            raise Fail("가격 알림은 50개까지 만들 수 있습니다.")
        con.execute("INSERT INTO alerts(user_id,stock_id,price,up,created) VALUES(?,?,?,?,?)",
                    (g.user["id"], sid, price, 1 if price > now_price else 0, time.time()))
    return jsonify(ok=True)


@app.post("/api/alerts/<int:aid>/delete")
@login_required
def alert_delete(aid):
    with db.tx() as con:
        con.execute("DELETE FROM alerts WHERE id=? AND user_id=?", (aid, g.user["id"]))
    return jsonify(ok=True)


# ---------- 랭킹·이벤트·대회 ----------
_rank = {"t": 0, "rows": []}


@app.get("/api/ranking")
def ranking():
    by = "rate" if request.args.get("by") == "rate" else "total"
    if time.time() - _rank["t"] > 5:
        with db.ro() as con:
            _rank.update(rows=contest.ranking(con), t=time.time())
    u = load_user()
    board = sorted(_rank["rows"], key=lambda r: -r[by])
    out = [{"rank": i + 1, "name": "익명" if r["hide_rank"] else r["name"], "total": r["total"],
            "rate": round(r["rate"], 2), "me": bool(u and u["id"] == r["id"])} for i, r in enumerate(board)]
    return jsonify(top=out[:50], me=next((r for r in out if r["me"]), None), count=len(out))


@app.get("/api/events")
def events():
    u, now = load_user(), time.time()
    uid, today = u["id"] if u else 0, engine.bucket(now, 86400)
    with db.ro() as con:
        ev = rows(con.execute("""SELECT * FROM events WHERE ends IS NULL OR ends>?
            ORDER BY starts>?, ends IS NULL, ends, id DESC""", (now, now)))
        for e in ev:
            e["claimed"] = bool(con.execute("SELECT 1 FROM claims WHERE event_id=? AND user_id=? AND day=?",
                                            (e["id"], uid, today if e["kind"] == "DAILY" else 0)).fetchone())
        cs = [contest.summary(con, c, uid) for c in con.execute(
            "SELECT * FROM contests WHERE status!='CANCELED' ORDER BY status='DONE', id DESC LIMIT 30")]
    return jsonify(events=ev, contests=cs, now=now)


@app.post("/api/events/<int:eid>/claim")
@active_required
def event_claim(eid):
    now = time.time()
    with db.tx() as con:
        e = con.execute("SELECT * FROM events WHERE id=? AND (ends IS NULL OR ends>?)", (eid, now)).fetchone()
        if not e:
            raise Fail("끝난 이벤트입니다.")
        if e["starts"] > now:
            raise Fail("아직 시작하지 않은 이벤트입니다.")
        day = engine.bucket(now, 86400) if e["kind"] == "DAILY" else 0
        if not con.execute("INSERT OR IGNORE INTO claims VALUES(?,?,?)", (eid, g.user["id"], day)).rowcount:
            raise Fail("이미 받았습니다." + (" 내일 다시 받을 수 있어요." if day else ""))
        db.move_cash(con, g.user["id"], e["reward"], "이벤트 보상", e["title"])
    return jsonify(reward=e["reward"])


@app.get("/api/contests/<int:cid>")
def contest_detail(cid):
    u = load_user()
    with db.ro() as con:
        c = con.execute("SELECT * FROM contests WHERE id=? AND status!='CANCELED'", (cid,)).fetchone()
        if not c:
            return jsonify(error="없는 대회입니다."), 404
        board = contest.board(con, c)
        d = contest.summary(con, c, u["id"] if u else 0)
    out = [{"rank": r["rank"], "name": "익명" if r["hide_rank"] else r["name"], "rate": round(r["rate"], 2),
            "prize": r["prize"], "me": bool(u and u["id"] == r["id"])} for r in board]
    return jsonify(contest=d, board=out[:100], me=next((r for r in out if r["me"]), None), now=time.time())


@app.post("/api/contests/<int:cid>/join")
@active_required
def contest_join(cid):
    if g.user["role"] != "user":
        raise Fail("관리자는 대회에 참가할 수 없습니다.")
    with db.tx() as con:
        contest.join(con, cid, g.user["id"])
    return jsonify(ok=True)


@app.post("/api/admin/events")
@admin_required("events")
def a_event():
    b = body()
    title, content = text(b, "title", "제목", 1, 60), text(b, "body", "내용", 0, 1000)
    kind = choice(b, "kind", "종류", ("ONCE", "DAILY"))
    reward = number(b, "reward", "보상", 1, 10**10, True)
    now = time.time()
    starts = max(now, number(b, "starts", "시작 시각", 0, 10**11)) if b.get("starts") else now
    ends = number(b, "ends", "종료 시각", 0, 10**11) if b.get("ends") else None
    if ends and ends <= starts:
        raise Fail("종료 시각은 시작 시각과 지금보다 뒤여야 합니다.")
    with db.tx() as con:
        con.execute("INSERT INTO events(title,body,kind,reward,starts,ends,popup,stage,created) VALUES(?,?,?,?,?,?,?,?,?)",
                    (title, content, kind, reward, starts, ends, 1 if b.get("popup") else 0,
                     0 if b.get("notify") else 1, now))
        audit(con, "이벤트 등록", f"{title} · {reward:,}원")
    return jsonify(ok=True)


@app.post("/api/admin/events/<int:eid>/end")
@admin_required("events")
def a_event_end(eid):
    with db.tx() as con:
        con.execute("UPDATE events SET ends=? WHERE id=?", (time.time(), eid))
        audit(con, "이벤트 종료", f"#{eid}")
    return jsonify(ok=True)


@app.post("/api/admin/contests")
@admin_required("events")
def a_contest():
    b, now = body(), time.time()
    title, content = text(b, "title", "대회 이름", 1, 60), text(b, "body", "설명", 0, 1000)
    starts = number(b, "starts", "시작 시각", 0, 10**11)
    ends = number(b, "ends", "종료 시각", 0, 10**11)
    if ends <= max(now, starts):
        raise Fail("종료 시각은 시작 시각과 지금보다 뒤여야 합니다.")
    p = b.get("prizes")
    if not isinstance(p, list) or not 1 <= len(p) <= 10:
        raise Fail("상금을 1~10등까지 입력하세요.")
    prizes = [number({"p": x}, "p", "상금", 0, 10**11, True) for x in p]
    with db.tx() as con:
        cid = con.execute("INSERT INTO contests(title,body,prizes,starts,ends,created) VALUES(?,?,?,?,?,?)",
                          (title, content, json.dumps(prizes), max(starts, now), ends, now)).lastrowid
        if b.get("notify"):
            db.broadcast(con, f"새 투자 대회: {title}", f"1등 상금 {prizes[0]:,}원", f"#/contest/{cid}")
        audit(con, "대회 개최", title)
    return jsonify(ok=True)


@app.post("/api/admin/contests/<int:cid>/cancel")
@admin_required("events")
def a_contest_cancel(cid):
    with db.tx() as con:
        if not con.execute("UPDATE contests SET status='CANCELED' WHERE id=? AND status='OPEN'", (cid,)).rowcount:
            raise Fail("이미 끝난 대회입니다.")
        audit(con, "대회 취소", f"#{cid}")
    return jsonify(ok=True)


# ---------- 화면 ----------
@app.get("/")
def index():
    return send_from_directory("static", "index.html")


@app.get("/sw.js")
def sw():
    return send_from_directory("static", "sw.js")


# ---------- 시작 ----------
SEED = [  # 모두 지어낸 회사
    ("WHALE", "고래전자", "반도체", 71400, 6, 5_000_000, 10, "반도체를 만드는 회사"),
    ("BOLT", "번개차", "자동차", 214500, 9, 1_200_000, 10, "전기차를 만드는 회사"),
    ("MOSS", "이끼제약", "제약", 38250, 16, 2_000_000, 5, "약을 만드는 회사"),
    ("RABBIT", "토끼게임", "게임", 52800, 12, 1_500_000, 5, "게임을 만드는 회사"),
    ("TIGER", "호랑이식품", "식품", 18900, 4, 3_000_000, 5, "과자를 만드는 회사"),
    ("CLOUD", "구름항공", "항공", 9870, 8, 8_000_000, 5, "비행기를 띄우는 회사"),
]


def seed(con):
    ids = [insert_stock(con, c, "STOCK", p, dict(name=n, sector=s, volatility=v, shares=sh, max_leverage=ml, descr=d))
           for c, n, s, p, v, sh, ml, d in SEED]
    etf = insert_stock(con, "MOCK6", "ETF", 10000, dict(
        name="대표 6 ETF", sector="지수", max_leverage=10, descr="주식 6개를 나눠 담은 상품",
        components=json.dumps([[i, w] for i, w in zip(ids, (30, 20, 15, 15, 10, 10))])))
    for code, name, base, m in (("MOCK2X", "대표 6 2배", etf, 2), ("MOCKINV", "대표 6 인버스", etf, -1),
                                ("WHALE3X", "고래전자 3배", ids[0], 3)):
        insert_stock(con, code, "LEVERAGE", 10000, dict(
            name=name, sector="레버리지" if m > 0 else "인버스", components=json.dumps([[base, 100]]), multiplier=m,
            descr=f"{'대표 6 ETF' if base == etf else '고래전자'}의 {m}배로 움직이는 상품. 오래 들고 있으면 정확히 {m}배가 아닐 수 있어요."))
    now = time.time()
    start = now - 12 * 3600
    con.execute("UPDATE stocks SET day=?", (engine.bucket(start, 86400),))
    for i in range(12 * 60):  # 차트가 비어 보이지 않게 12시간치를 미리 진행
        engine.step(con, start + i * 60, 60)
        newsroom.advance(con, start + i * 60, 60)


def setup():
    db.init()
    key = os.path.join(db.DATA_DIR, "secret.key")
    if not os.path.exists(key):
        with open(os.open(key, os.O_CREAT | os.O_WRONLY, 0o600), "w") as f:
            f.write(secrets.token_hex(32))
    app.secret_key = open(key).read()
    with db.tx() as con:
        if not con.execute("SELECT 1 FROM users WHERE role='owner'").fetchone():
            pw = os.environ.get("ADMIN_PASSWORD") or secrets.token_urlsafe(9)
            email = os.environ.get("ADMIN_EMAIL", "admin@vend.vip")
            create_user(con, email, pw, "운영자", "owner")
            print(f"\n  소유자 계정이 만들어졌습니다.\n  이메일: {email}\n  비밀번호: "
                  f"{'(ADMIN_PASSWORD 값)' if os.environ.get('ADMIN_PASSWORD') else pw}\n", flush=True)
        if not con.execute("SELECT 1 FROM stocks").fetchone():
            seed(con)
            now = time.time()
            con.execute("INSERT INTO events(title,body,kind,reward,created) VALUES(?,?,'DAILY',10000,?)",
                        ("매일 출석하고 용돈 받기", "하루에 한 번, 자정에 다시 열려요.", now))


if __name__ == "__main__":
    from waitress import serve
    setup()
    engine.start()
    port = int(os.environ.get("PORT", 8000))
    print(f"  http://localhost:{port}", flush=True)
    serve(app, host=os.environ.get("HOST", "0.0.0.0"), port=port, threads=8)
