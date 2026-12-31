"""주문 체결, 레버리지 포지션, 상장폐지 정산."""
import math
import time

from db import move_cash, notify, settings

LIQUIDATION = 0.1  # 평가 증거금이 처음의 10% 이하가 되면 강제청산


class Fail(Exception):
    """사용자에게 그대로 보여줄 오류."""


def won(price):
    return max(1, int(price + 0.5))


def pct(amount, rate):
    return int(amount * float(rate) / 100)


def available(con, uid):
    r = con.execute("SELECT cash-locked FROM users WHERE id=?", (uid,)).fetchone()
    return r[0]


def add_volume(con, sid, qty):
    from engine import TFS, bucket
    now = time.time()
    con.execute("UPDATE stocks SET day_volume=day_volume+? WHERE id=?", (qty, sid))
    for tf in TFS:
        con.execute("UPDATE candles SET v=v+? WHERE stock_id=? AND tf=? AND t=?", (qty, sid, tf, bucket(now, tf)))


def add_shares(con, uid, sid, qty, price):
    con.execute("""INSERT INTO holdings(user_id,stock_id,qty,avg) VALUES(?,?,?,?)
        ON CONFLICT(user_id,stock_id) DO UPDATE SET
        avg=(avg*qty+excluded.avg*excluded.qty)/(qty+excluded.qty), qty=qty+excluded.qty""", (uid, sid, qty, price))


def _buy(con, uid, st, qty, price, s):
    cost = qty * price
    fee = pct(cost, s["fee_rate"])
    if available(con, uid) < cost + fee:
        raise Fail("주문 가능 금액이 부족합니다.")
    move_cash(con, uid, -(cost + fee), "매수", f"{st['name']} {qty:,}주 × {price:,}원 (수수료 {fee:,}원)")
    add_shares(con, uid, st["id"], qty, price)
    add_volume(con, st["id"], qty)


def _sell(con, uid, st, qty, price, s, type_="매도"):
    r = con.execute("SELECT qty-locked FROM holdings WHERE user_id=? AND stock_id=?", (uid, st["id"])).fetchone()
    if not r or r[0] < qty:
        raise Fail("매도 가능 수량이 부족합니다.")
    gross = qty * price
    cut = pct(gross, s["fee_rate"]) + (pct(gross, s["tax_rate"]) if st["kind"] == "STOCK" else 0)
    con.execute("UPDATE holdings SET qty=qty-? WHERE user_id=? AND stock_id=?", (qty, uid, st["id"]))
    con.execute("DELETE FROM holdings WHERE user_id=? AND stock_id=? AND qty=0", (uid, st["id"]))
    move_cash(con, uid, gross - cut, type_, f"{st['name']} {qty:,}주 × {price:,}원 (수수료·세금 {cut:,}원)")
    add_volume(con, st["id"], qty)


def tradable(con, sid, need_open=True):
    st = con.execute("SELECT * FROM stocks WHERE id=?", (sid,)).fetchone()
    if not st or st["status"] == "DELISTED":
        raise Fail("없는 종목입니다.")
    if st["status"] == "HALTED":
        raise Fail("거래가 정지된 종목입니다.")
    if need_open and settings(con)["market_open"] != "1":
        raise Fail("지금은 장이 닫혀 있습니다.")
    return st


def place(con, uid, sid, side, type_, qty, limit=None):
    s = settings(con)
    st = tradable(con, sid, need_open=type_ == "MARKET")
    price, now = won(st["price"]), time.time()
    if type_ == "MARKET":
        (_buy if side == "BUY" else _sell)(con, uid, st, qty, price, s)
        con.execute("""INSERT INTO orders(user_id,stock_id,side,type,qty,status,fill_price,created,done)
            VALUES(?,?,?,?,?,'FILLED',?,?,?)""", (uid, sid, side, type_, qty, price, now, now))
        return {"status": "FILLED", "price": price}
    reserved = 0
    if side == "BUY":
        reserved = qty * limit + pct(qty * limit, s["fee_rate"])
        if available(con, uid) < reserved:
            raise Fail("주문 가능 금액이 부족합니다.")
        con.execute("UPDATE users SET locked=locked+? WHERE id=?", (reserved, uid))
    else:
        r = con.execute("SELECT qty-locked FROM holdings WHERE user_id=? AND stock_id=?", (uid, sid)).fetchone()
        if not r or r[0] < qty:
            raise Fail("매도 가능 수량이 부족합니다.")
        con.execute("UPDATE holdings SET locked=locked+? WHERE user_id=? AND stock_id=?", (qty, uid, sid))
    oid = con.execute("""INSERT INTO orders(user_id,stock_id,side,type,qty,limit_price,reserved,status,created)
        VALUES(?,?,?,?,?,?,?,'OPEN',?)""", (uid, sid, side, type_, qty, limit, reserved, now)).lastrowid
    if s["market_open"] == "1":
        match(con, st, s)
    o = con.execute("SELECT status,fill_price FROM orders WHERE id=?", (oid,)).fetchone()
    return {"status": o["status"], "price": o["fill_price"]}


def _release(con, o):
    if o["side"] == "BUY":
        con.execute("UPDATE users SET locked=locked-? WHERE id=?", (o["reserved"], o["user_id"]))
    else:
        con.execute("UPDATE holdings SET locked=locked-? WHERE user_id=? AND stock_id=?",
                    (o["qty"], o["user_id"], o["stock_id"]))


def cancel(con, o):
    _release(con, o)
    con.execute("UPDATE orders SET status='CANCELED', done=? WHERE id=?", (time.time(), o["id"]))


def match(con, st, s):
    """현재가에 닿은 지정가 주문을 현재가로 체결한다. 정지된 회원의 주문은 대기한다."""
    price = won(st["price"])
    rows = con.execute("""SELECT o.* FROM orders o JOIN users u ON u.id=o.user_id
        WHERE o.status='OPEN' AND o.stock_id=? AND u.status='active'
        AND ((o.side='BUY' AND o.limit_price>=?) OR (o.side='SELL' AND o.limit_price<=?)) ORDER BY o.id""",
                       (st["id"], price, price)).fetchall()
    for o in rows:
        _release(con, o)
        try:
            (_buy if o["side"] == "BUY" else _sell)(con, o["user_id"], st, o["qty"], price, s)
        except Fail:  # 예약 뒤 수수료가 오른 경우
            con.execute("UPDATE orders SET status='CANCELED', done=? WHERE id=?", (time.time(), o["id"]))
            notify(con, o["user_id"], "지정가 주문이 취소됐어요", f"{st['name']} · 수수료가 올라 금액이 부족해요", "#/me")
            continue
        con.execute("UPDATE orders SET status='FILLED', fill_price=?, done=? WHERE id=?",
                    (price, time.time(), o["id"]))
        notify(con, o["user_id"], f"{st['name']} {o['qty']:,}주를 {'샀어요' if o['side'] == 'BUY' else '팔았어요'}",
               f"지정가 주문 체결 · 1주에 {price:,}원", "#/me")


def price_alerts(con, st):
    price = won(st["price"])
    for a in con.execute("""SELECT * FROM alerts WHERE stock_id=? AND ((up=1 AND price<=?) OR (up=0 AND price>=?))""",
                         (st["id"], price, price)).fetchall():
        notify(con, a["user_id"], f"{st['name']} {a['price']:,}원 도달", f"지금 {price:,}원이에요", f"#/s/{st['id']}")
        con.execute("DELETE FROM alerts WHERE id=?", (a["id"],))


# ---------- 레버리지 포지션 ----------
def pnl_of(p, price):
    return (price - p["entry"]) * p["qty"] * (1 if p["side"] == "LONG" else -1)


def open_position(con, uid, sid, side, leverage, qty):
    s = settings(con)
    st = tradable(con, sid)
    if not 2 <= leverage <= st["max_leverage"]:
        raise Fail(f"이 종목은 최대 {st['max_leverage']}배까지 가능합니다." if st["max_leverage"] > 1
                   else "레버리지 거래를 할 수 없는 종목입니다.")
    price = won(st["price"])
    margin = math.ceil(qty * price / leverage)
    fee = pct(qty * price, s["lev_fee_rate"])
    if available(con, uid) < margin + fee:
        raise Fail("증거금이 부족합니다.")
    label = "롱" if side == "LONG" else "숏"
    move_cash(con, uid, -(margin + fee), "레버리지 진입",
              f"{st['name']} {label} {leverage}배 {qty:,}주 × {price:,}원 (수수료 {fee:,}원)")
    con.execute("""INSERT INTO positions(user_id,stock_id,side,leverage,qty,entry,margin,status,created)
        VALUES(?,?,?,?,?,?,?,'OPEN',?)""", (uid, sid, side, leverage, qty, price, margin, time.time()))
    add_volume(con, sid, qty)


def close_position(con, p, st, s, status="CLOSED"):
    price = won(st["price"])
    pnl = pnl_of(p, price)
    fee = pct(p["qty"] * price, s["lev_fee_rate"])
    payout = max(0, p["margin"] + pnl - fee)  # 손실은 증거금을 넘지 않는다
    move_cash(con, p["user_id"], payout, "강제청산" if status == "LIQUIDATED" else "레버리지 청산",
              f"{st['name']} {p['leverage']}배 {p['qty']:,}주 × {price:,}원 (손익 {payout - p['margin']:+,}원)")
    con.execute("UPDATE positions SET status=?, exit_price=?, pnl=?, done=? WHERE id=?",
                (status, price, payout - p["margin"], time.time(), p["id"]))
    add_volume(con, st["id"], p["qty"])


def liquidate(con, st, s):
    price = won(st["price"])
    for p in con.execute("SELECT * FROM positions WHERE status='OPEN' AND stock_id=?", (st["id"],)).fetchall():
        if p["margin"] + pnl_of(p, price) <= p["margin"] * LIQUIDATION:
            close_position(con, p, st, s, "LIQUIDATED")


def delist(con, st):
    """미체결 주문을 취소하고, 보유분과 포지션을 현재가로 정산한 뒤 폐지한다."""
    s = dict(settings(con), fee_rate="0", lev_fee_rate="0", tax_rate="0")
    for o in con.execute("SELECT * FROM orders WHERE status='OPEN' AND stock_id=?", (st["id"],)).fetchall():
        cancel(con, o)
    for p in con.execute("SELECT * FROM positions WHERE status='OPEN' AND stock_id=?", (st["id"],)).fetchall():
        close_position(con, p, st, s)
    for h in con.execute("SELECT * FROM holdings WHERE stock_id=?", (st["id"],)).fetchall():
        _sell(con, h["user_id"], st, h["qty"], won(st["price"]), s, "상장폐지 정산")
    con.execute("DELETE FROM alerts WHERE stock_id=?", (st["id"],))
    con.execute("UPDATE stocks SET status='DELISTED' WHERE id=?", (st["id"],))
