"""시세 엔진. 일반 종목은 랜덤워크 또는 관리자가 그린 차트를, ETF·레버리지는 기초 종목 수익률을 따른다."""
import json
import logging
import math
import random
import threading
import time

import db
import contest
import newsroom
import trade

TICK = 2.0
TFS = (60, 300, 3600, 86400)
KST = 9 * 3600
MAX_PRICE = 1e9


def bucket(t, tf):
    off = KST if tf == 86400 else 0
    return int((t + off) // tf * tf - off)


def path_at(points, frac):
    """points: 같은 간격의 등락률(%) 목록, frac: 0~1"""
    x = min(max(frac, 0), 1) * (len(points) - 1)
    i = min(int(x), len(points) - 2)
    return points[i] + (points[i + 1] - points[i]) * (x - i)


def limits(st, prev_close=None):
    prev = st["prev_close"] if prev_close is None else prev_close
    if st["kind"] != "STOCK" or not st["limit_pct"]:
        return 1.0, MAX_PRICE
    return max(1.0, prev * (1 - st["limit_pct"] / 100)), min(MAX_PRICE, prev * (1 + st["limit_pct"] / 100))


def step(con, now, dt):
    s = db.settings(con)
    is_open = s["market_open"] == "1"
    day = bucket(now, 86400)
    ratio = {}  # stock_id -> 이번 틱의 새 가격 / 이전 가격
    # 구성 종목은 항상 자기보다 먼저 만들어진 종목이라 id 순서로 계산하면 된다.
    for st in con.execute("SELECT * FROM stocks WHERE status!='DELISTED' ORDER BY id").fetchall():
        old = p = st["price"]
        new_day = st["day"] != day
        prev = old if new_day else st["prev_close"]
        path, pos, left = st["path"], st["path_pos"], st["news_left"]
        if st["kind"] == "STOCK":
            if st["pending"] is not None:
                p = st["pending"]
            elif is_open and st["status"] == "LISTED":
                if path:
                    pos += dt
                    p = st["path_base"] * (1 + path_at(json.loads(path), pos / st["path_dur"]) / 100)
                    if pos >= st["path_dur"]:
                        path = None
                else:
                    f = dt / 86400
                    vol = st["volatility"] / 100
                    p *= math.exp((st["drift"] / 100 - vol * vol / 2) * f + vol * math.sqrt(f) * random.gauss(0, 1))
                    if left:
                        part, left = newsroom.settle(left, dt)
                        p *= math.exp(part)
            lo, hi = limits(st, prev)
            p = min(max(p, lo), hi)
        else:
            ret = sum(w / 100 * (ratio.get(cid, 1) - 1) for cid, w in json.loads(st["components"]))
            p = min(max(p * (1 + st["multiplier"] * ret), 1.0), MAX_PRICE)
        ratio[st["id"]] = p / old
        con.execute("""UPDATE stocks SET price=?, prev_close=?, day=?, day_open=?, day_high=?, day_low=?, day_volume=?,
            pending=NULL, path=?, path_pos=?, news_left=? WHERE id=?""",
                    (p, prev, day, old if new_day else st["day_open"],
                     max(p, old if new_day else st["day_high"]), min(p, old if new_day else st["day_low"]),
                     0 if new_day else st["day_volume"], path, pos, left, st["id"]))
        if is_open or p != old:
            for tf in TFS:
                con.execute("""INSERT INTO candles(stock_id,tf,t,o,h,l,c) VALUES(?,?,?,?,?,?,?)
                    ON CONFLICT DO UPDATE SET h=max(h,excluded.c), l=min(l,excluded.c), c=excluded.c""",
                            (st["id"], tf, bucket(now, tf), old, max(old, p), min(old, p), p))
        trade.price_alerts(con, dict(st, price=p))
        if is_open and st["status"] == "LISTED":
            cur = dict(st, price=p)
            trade.match(con, cur, s)
            trade.liquidate(con, cur, s)


def prune(con, now):
    con.execute("DELETE FROM candles WHERE tf=60 AND t<?", (now - 3 * 86400,))
    con.execute("DELETE FROM candles WHERE tf=300 AND t<?", (now - 14 * 86400,))
    con.execute("DELETE FROM news WHERE auto=1 AND created<?", (now - 14 * 86400,))
    con.execute("DELETE FROM sent WHERE created<?", (now - 7 * 86400,))
    con.execute("DELETE FROM notifs WHERE created<?", (now - 30 * 86400,))


def until_tick():
    """다음 시세까지 남은 시간(초). 시세는 시계의 2초 눈금마다 바뀐다."""
    return TICK - time.time() % TICK


def run():
    last, last_prune = time.time(), 0
    while True:
        time.sleep(until_tick())
        now = time.time()
        try:
            with db.tx() as con:
                step(con, now, min(now - last, 60))
                contest.advance(con, now)
                contest.announce(con, now)
                newsroom.advance(con, now, min(now - last, 60))
                if now - last_prune > 3600:
                    prune(con, now)
                    last_prune = now
        except Exception:
            logging.exception("시세 갱신 실패")
        last = now


def start():
    threading.Thread(target=run, daemon=True).start()
