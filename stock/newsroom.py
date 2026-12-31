"""자동 뉴스와 뉴스의 주가 영향. 회사와 사건은 모두 지어낸 것이다."""
import math
import random

import db

SETTLE = 300  # 남은 영향이 서서히 반영되는 속도(초)

# (제목, 영향 최소 %, 최대 %). ""는 모든 업종 공통
COMPANY = {
    "": [
        ("{n} 실적 좋아졌다", 3, 8), ("{n} 실적 나빠졌다", -8, -3),
        ("{n} 큰 계약 따냈다", 4, 9), ("{n} 계약 취소됐다", -8, -4),
        ("{n} 자사주 산다", 2, 5), ("{n} 대표 물러난다", -5, -2),
        ("{n} 해외 진출한다", 2, 6), ("{n} 세무 조사 받는다", -6, -2),
    ],
    "반도체": [("{n} 새 칩 공개", 4, 9), ("{n} 공장 멈췄다", -8, -4)],
    "자동차": [("{n} 새 차 인기", 4, 9), ("{n} 차량 리콜", -9, -4)],
    "제약": [("{n} 신약 시험 성공", 7, 15), ("{n} 신약 시험 실패", -16, -7)],
    "게임": [("{n} 새 게임 대박", 5, 11), ("{n} 새 게임 연기", -10, -4)],
    "식품": [("{n} 과자 품절", 3, 7), ("{n} 재료값 올랐다", -5, -2)],
    "항공": [("{n} 표 매진", 3, 8), ("{n} 비행기 결항", -6, -3)],
}

# (제목, 전체 영향 %, {업종: 영향 %})
WORLD = [
    ("세계 증시 올랐다", 2.5, {}), ("세계 증시 내렸다", -2.5, {}),
    ("금리 내렸다", 2, {}), ("금리 올랐다", -2, {}),
    ("기름값 올랐다", -0.5, {"항공": -6, "자동차": -2}), ("기름값 내렸다", 0.5, {"항공": 5, "자동차": 1.5}),
    ("반도체 수요 늘었다", 0.5, {"반도체": 6}), ("반도체 수요 줄었다", -0.5, {"반도체": -6}),
    ("전기차 지원금 늘었다", 0.3, {"자동차": 6}), ("곡물값 내렸다", 0.3, {"식품": 4}),
    ("태풍 온다", -0.5, {"항공": -5, "식품": -2}), ("새 전염병 소식", -1.5, {"제약": 6, "항공": -5}),
]


def react(pct):
    """뉴스 영향을 (바로 반영, 이후 서서히 반영)으로 나눈다.

    합계는 늘 뉴스와 같은 방향이고 영향의 0.5~1.3배다. 이후 움직임은 대체로 같은 방향이지만 되돌림도 있다.
    """
    return pct * 0.7, pct * random.uniform(-0.2, 0.6)


def push(con, st, pct, mode):
    """mode: now=바로 전부, slow=서서히 전부, auto=실제처럼 (react 참고)"""
    if mode == "slow":
        first, later = 0, pct
    elif mode == "auto":
        first, later = react(pct)
    else:
        first, later = pct, 0
    base = st["pending"] if st["pending"] is not None else st["price"]
    con.execute("UPDATE stocks SET pending=?, news_left=news_left+? WHERE id=?",
                (base * (1 + first / 100) if first else st["pending"], math.log1p(max(later, -95) / 100), st["id"]))


def settle(left, dt):
    """이번 틱에 반영할 몫과 남는 몫(로그 수익률)."""
    part = left * (1 - math.exp(-dt / SETTLE))
    return part, (0.0 if abs(left - part) < 1e-5 else left - part)


def targets(con, category, stock_id=None, sector=""):
    """차트 시나리오가 진행 중인 종목은 업종·세계 뉴스에 반응하지 않는다."""
    rows = con.execute("SELECT * FROM stocks WHERE kind='STOCK' AND status!='DELISTED'").fetchall()
    if category == "COMPANY":
        return [s for s in rows if s["id"] == stock_id]
    return [s for s in rows if not s["path"] and (category == "WORLD" or s["sector"] == sector)]


def publish(con, now, category, title, body="", stock_id=None, sector="", impact=0, popup=0, auto=0):
    con.execute("""INSERT INTO news(category,title,body,stock_id,sector,impact,popup,auto,created)
        VALUES(?,?,?,?,?,?,?,?,?)""", (category, title, body, stock_id, sector, impact, popup, auto, now))
    if stock_id and category == "COMPANY":  # 이 종목을 가진 사람에게 알림
        con.execute("""INSERT INTO notifs(user_id,title,body,link,created)
            SELECT id,?,?,?,? FROM users WHERE news_alert=1 AND status='active' AND id IN (
              SELECT user_id FROM holdings WHERE stock_id=? UNION
              SELECT user_id FROM positions WHERE stock_id=? AND status='OPEN')""",
                    (title, "보유 종목 뉴스", f"#/s/{stock_id}", now, stock_id, stock_id))


def make(con, now, power):
    """자동 뉴스 하나를 만든다."""
    recent = {r[0] for r in con.execute("SELECT title FROM news WHERE auto=1 ORDER BY id DESC LIMIT 25")}
    stocks = [s for s in con.execute("SELECT * FROM stocks WHERE kind='STOCK' AND status='LISTED' AND auto_news=1")
              if not s["path"]]
    if not stocks:
        return
    if random.random() < 0.25:
        pool = [w for w in WORLD if w[0] not in recent]
        if not pool:
            return
        title, base, sectors = random.choice(pool)
        for s in stocks:
            push(con, s, sectors.get(s["sector"], base) * random.uniform(0.6, 1.4) * power, "auto")
        main = max(sectors.values(), key=abs) if sectors else base
        publish(con, now, "WORLD", title, impact=main if not sectors else 0, auto=1)
        return
    s = random.choice(stocks)
    own = COMPANY.get(s["sector"], []) if s["sector"] else []
    pool = [t for t in COMPANY[""] + own * 2 if t[0].format(n=s["name"]) not in recent]
    if not pool:
        return
    title, lo, hi = random.choice(pool)
    pct = random.uniform(lo, hi) * power
    push(con, s, pct, "auto")
    publish(con, now, "COMPANY", title.format(n=s["name"]), stock_id=s["id"], impact=round(pct, 2), auto=1)


def advance(con, now, dt):
    s = db.settings(con)
    if s["market_open"] == "1" and random.random() < float(s["news_per_hour"]) * dt / 3600:
        make(con, now, float(s["news_power"]) / 100)
