import os
import sys
import tempfile
import time

os.environ["STOCK_DATA_DIR"] = tempfile.mkdtemp()
os.environ["ADMIN_PASSWORD"] = "owner-pass-1"
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import pytest

import app as A
import contest
import db
import engine

H = {"X-App": "1"}
n = 0


class C:
    def __init__(self, name=None, login=None):
        self.c = A.app.test_client()
        if name:
            self.post("/api/register", email=name + "@test.kr", password="password1")
        if login:
            self.post("/api/login", email=login[0], password=login[1])
        self.u = self.get("/api/me")["user"]

    def get(self, p):
        return self.c.get(p).get_json()

    def post(self, p, ok=True, **b):
        r = self.c.post(p, json=b, headers=H)
        assert (r.status_code == 200) == ok, r.get_json()
        return r.get_json()

    @property
    def cash(self):
        return self.get("/api/me")["user"]["cash"]


@pytest.fixture(scope="session", autouse=True)
def boot():
    A.setup()


@pytest.fixture
def owner():
    return C(login=("admin@vend.vip", "owner-pass-1"))


@pytest.fixture
def user():
    global n
    n += 1
    return C(f"user{n}")


@pytest.fixture
def user2():
    global n
    n += 1
    return C(f"user{n}")


def new_stock(owner, price=1000, **k):
    global n
    n += 1
    b = dict(kind="STOCK", code=f"T{n}", name=f"테스트{n}", price=price, shares=1000, max_leverage=10,
             volatility=0, drift=0, limit_pct=0, sector="", descr="")
    return owner.post("/api/admin/stocks", **{**b, **k})["id"]


def tick(dt=2):
    with db.tx() as con:
        engine.step(con, time.time(), dt)


def set_price(owner, sid, p):
    owner.post(f"/api/admin/stocks/{sid}/price", price=p)
    tick()


def price(c, sid):
    return c.get(f"/api/stocks/{sid}")["stock"]["price"]


@pytest.fixture(autouse=True)
def books_balance():
    """어떤 테스트 뒤에도 잔액은 거래내역의 합과 같아야 한다."""
    yield
    with db.ro() as con:
        for u in con.execute("SELECT id,cash,locked FROM users"):
            assert u["cash"] == con.execute("SELECT COALESCE(SUM(amount),0) FROM ledger WHERE user_id=?", (u["id"],)).fetchone()[0]
            assert u["locked"] == con.execute("SELECT COALESCE(SUM(reserved),0) FROM orders WHERE status='OPEN' AND user_id=?", (u["id"],)).fetchone()[0]


def test_unique_accounts_and_transfer(user, user2):
    assert user.u["account"] != user2.u["account"]
    user.post("/api/transfer", account=user2.u["account"], amount=300_000)
    assert (user.cash, user2.cash) == (700_000, 1_300_000)
    for bad in (700_001, 0, -5, 1.5, True, "nan"):
        user.post("/api/transfer", ok=False, account=user2.u["account"], amount=bad)
    user.post("/api/transfer", ok=False, account=user.u["account"], amount=1)


def test_market_and_limit_orders(owner, user):
    sid = new_stock(owner)
    user.post("/api/orders", stock_id=sid, side="BUY", type="MARKET", qty=100)
    assert user.cash == 1_000_000 - 100_000 - 15
    user.post("/api/orders", ok=False, stock_id=sid, side="SELL", type="MARKET", qty=101)
    user.post("/api/orders", ok=False, stock_id=sid, side="BUY", type="MARKET", qty=10_000)
    r = user.post("/api/orders", stock_id=sid, side="BUY", type="LIMIT", qty=100, limit=900)
    assert r["status"] == "OPEN"
    before = user.cash
    set_price(owner, sid, 890)
    assert user.cash == before - 89_000 - 13  # 지정가보다 유리한 현재가로 체결
    user.post("/api/orders", stock_id=sid, side="SELL", type="LIMIT", qty=200, limit=2000)
    user.post("/api/orders", ok=False, stock_id=sid, side="SELL", type="MARKET", qty=1)
    oid = user.get("/api/portfolio")["orders"][0]["id"]
    user.post(f"/api/orders/{oid}/cancel")
    user.post(f"/api/orders/{oid}/cancel", ok=False)
    user.post("/api/orders", stock_id=sid, side="SELL", type="MARKET", qty=200)
    assert user.get("/api/portfolio")["holdings"] == []


def test_reserved_cash_cannot_be_moved(owner, user, user2):
    sid = new_stock(owner)
    user.post("/api/orders", stock_id=sid, side="BUY", type="LIMIT", qty=1000, limit=900)
    user.post("/api/transfer", ok=False, account=user2.u["account"], amount=200_000)
    owner.post(f"/api/admin/users/{user.u['id']}/money", ok=False, kind="OUT", amount=200_000)


def test_etf_and_leverage_track_base(owner, user):
    a, b = new_stock(owner), new_stock(owner)
    etf = new_stock(owner, 10000, kind="ETF", components=[{"id": a, "weight": 60}, {"id": b, "weight": 40}])
    x3 = new_stock(owner, 10000, kind="LEVERAGE", multiplier=3, components=[{"id": a}])
    inv = new_stock(owner, 10000, kind="LEVERAGE", multiplier=-2, components=[{"id": etf}])
    set_price(owner, a, 1100)
    assert [price(user, i) for i in (etf, x3, inv)] == [10600, 13000, 8800]
    owner.post(f"/api/admin/stocks/{a}/status", ok=False, status="DELISTED")
    owner.post(f"/api/admin/stocks/{etf}/price", ok=False, price=5)
    new = dict(kind="ETF", components=[{"id": a, "weight": 60}])
    owner.post("/api/admin/stocks", ok=False, code="BAD", name="x", price=1, shares=1, max_leverage=1, **new)


def test_leveraged_position_and_liquidation(owner, user):
    sid = new_stock(owner)
    user.post("/api/positions", stock_id=sid, side="LONG", leverage=10, qty=1000)
    assert user.cash == 1_000_000 - 100_000 - 500
    set_price(owner, sid, 1050)
    pid = user.get("/api/portfolio")["positions"][0]["id"]
    user.post(f"/api/positions/{pid}/close")
    assert user.cash == 1_000_000 - 500 + 50_000 - 525
    user.post(f"/api/positions/{pid}/close", ok=False)
    user.post("/api/positions", stock_id=sid, side="SHORT", leverage=10, qty=1000)
    before = user.cash
    set_price(owner, sid, 3000)
    assert user.cash == before and user.get("/api/portfolio")["positions"] == []
    user.post("/api/positions", ok=False, stock_id=sid, side="LONG", leverage=11, qty=1)


def test_drawn_path_and_limits(owner, user):
    sid = new_stock(owner)
    owner.post(f"/api/admin/stocks/{sid}/path", points=[0, 20, -10], minutes=2)
    tick(60)
    assert price(user, sid) == 1200
    tick(60)
    assert price(user, sid) == 900
    tick(60)
    assert price(user, sid) == 900
    lim = new_stock(owner, limit_pct=30)
    owner.post(f"/api/admin/stocks/{lim}/price", ok=False, price=1400)
    owner.post("/api/admin/news", title="급등", category="COMPANY", stock_id=lim, impact=50, mode="now")
    tick()
    assert price(user, lim) == 1300


def test_dividend_and_delist(owner, user):
    sid = new_stock(owner)
    user.post("/api/orders", stock_id=sid, side="BUY", type="MARKET", qty=100)
    user.post("/api/orders", stock_id=sid, side="SELL", type="LIMIT", qty=50, limit=5000)
    owner.post(f"/api/admin/stocks/{sid}/dividend", amount=10)
    before = user.cash
    owner.post(f"/api/admin/stocks/{sid}/status", status="DELISTED")
    assert user.cash == before + 100_000
    assert user.c.get(f"/api/stocks/{sid}").status_code == 404


def test_market_closed_and_halt(owner, user):
    sid = new_stock(owner)
    owner.post("/api/admin/settings", market_open=False)
    try:
        user.post("/api/orders", ok=False, stock_id=sid, side="BUY", type="MARKET", qty=1)
        assert user.post("/api/orders", stock_id=sid, side="BUY", type="LIMIT", qty=1, limit=1000)["status"] == "OPEN"
    finally:
        owner.post("/api/admin/settings", market_open=True)
    tick()
    assert user.get("/api/portfolio")["holdings"][0]["qty"] == 1
    owner.post(f"/api/admin/stocks/{sid}/status", status="HALTED")
    user.post("/api/orders", ok=False, stock_id=sid, side="SELL", type="MARKET", qty=1)


def test_permissions(owner, user, user2):
    uid, uid2 = user.u["id"], user2.u["id"]
    user.post(f"/api/admin/users/{uid}/money", ok=False, kind="IN", amount=1)
    assert user.c.get("/api/admin/users").status_code == 403
    owner.post(f"/api/admin/users/{uid}/perms", perms=["money"])
    user.post(f"/api/admin/users/{uid2}/money", kind="IN", amount=500)
    assert user2.cash == 1_000_500
    user.post(f"/api/admin/users/{uid}/money", ok=False, kind="IN", amount=1)  # 자기 계좌
    user.post(f"/api/admin/users/{owner.u['id']}/money", ok=False, kind="IN", amount=1)
    user.post(f"/api/admin/users/{uid2}/update", ok=False, name="x", status="banned")
    user.post(f"/api/admin/users/{uid}/perms", ok=False, perms=["users"])
    user.post("/api/admin/settings", ok=False, market_open=False)


def test_freeze_ban_and_password_reset(owner, user, user2):
    p = f"/api/admin/users/{user.u['id']}/update"
    owner.post(p, name=user.u["name"], status="frozen")
    user.post("/api/transfer", ok=False, account=user2.u["account"], amount=1)
    owner.post(p, name=user.u["name"], status="active", password="brandnew1")
    assert user.get("/api/me")["user"] is None  # 기존 로그인 만료
    c = C(login=(user.u["email"], "brandnew1"))
    owner.post(p, name=user.u["name"], status="banned")
    assert c.get("/api/me")["user"] is None


def test_csrf_header_required(user):
    assert user.c.post("/api/logout", json={}).status_code == 403


def test_email_signup_and_profile(owner, user, user2):
    import re
    assert re.fullmatch(r"\d{4}-\d{4}", user.u["account"])
    C().post("/api/register", ok=False, email=user.u["email"].upper(), password="password1")
    C().post("/api/register", ok=False, email="notanemail", password="password1")
    C().post("/api/register", ok=False, email="ok@test.kr", password="short")
    user.post("/api/profile", ok=False, name=user2.u["name"])
    user.post("/api/profile", name="새이름", hide_rank=True)
    assert user.get("/api/me")["user"]["name"] == "새이름"


def test_event_claim_once(owner, user):
    owner.post("/api/admin/events", title="쿠폰", kind="ONCE", reward=5000)
    eid = user.get("/api/events")["events"][0]["id"]
    user.post(f"/api/events/{eid}/claim")
    user.post(f"/api/events/{eid}/claim", ok=False)
    assert user.cash == 1_005_000


def test_transfer_fee(owner, user, user2):
    owner.post("/api/admin/settings", transfer_fee=500)
    try:
        user.post("/api/transfer", ok=False, account=user2.u["account"], amount=1_000_000)
        user.post("/api/transfer", account=user2.u["account"], amount=999_500)
        assert user.cash == 0
    finally:
        owner.post("/api/admin/settings", transfer_fee=0)


def test_contest(owner, user, user2):
    sid, now = new_stock(owner), time.time()
    owner.post("/api/admin/contests", title="대회", starts=now, ends=now + 1000, prizes=[50000, 10000])
    cid = user.get("/api/events")["contests"][0]["id"]
    for u in (user, user2):
        u.post(f"/api/contests/{cid}/join")
    user.post(f"/api/contests/{cid}/join", ok=False)
    owner.post(f"/api/contests/{cid}/join", ok=False)
    user2.post("/api/orders", stock_id=sid, side="BUY", type="MARKET", qty=500)
    # 입금·이체·주식 지급은 수익률에 들어가지 않는다
    owner.post(f"/api/admin/users/{user.u['id']}/money", kind="IN", amount=5_000_000)
    owner.post(f"/api/admin/users/{user.u['id']}/shares", stock_id=sid, qty=10)
    assert user.get(f"/api/contests/{cid}")["me"]["rate"] == 0
    set_price(owner, sid, 1200)
    b = user2.get(f"/api/contests/{cid}")
    assert b["me"]["rank"] == 1 and 9.9 < b["me"]["rate"] < 10
    before = user2.cash
    for _ in range(2):  # 두 번 돌아도 상금은 한 번만
        with db.tx() as con:
            contest.advance(con, now + 1001)
    assert user2.cash == before + 50000
    assert user.get(f"/api/contests/{cid}")["contest"]["status"] == "DONE"
    assert user.get(f"/api/contests/{cid}")["board"][0]["prize"] == 50000


def test_contest_future_start_uses_start_assets(owner, user):
    now = time.time()
    owner.post("/api/admin/contests", title="예약", starts=now + 100, ends=now + 1000, prizes=[1])
    cid = user.get("/api/events")["contests"][0]["id"]
    user.post(f"/api/contests/{cid}/join")
    owner.post(f"/api/admin/users/{user.u['id']}/money", kind="IN", amount=1_000_000)
    with db.tx() as con:
        contest.advance(con, now + 101)
        assert con.execute("SELECT base FROM entries WHERE contest_id=?", (cid,)).fetchone()[0] == 2_000_000


def test_ranking(owner, user):
    r = user.get("/api/ranking?by=rate")
    assert r["me"] is None or r["me"]["rate"] == 0
    assert all("email" not in x for x in r["top"])


def test_notifications_and_price_alert(owner, user, user2):
    sid = new_stock(owner)
    user.post("/api/transfer", account=user2.u["account"], amount=1234)
    assert "1,234원" in user2.get("/api/notifs")[0]["title"]
    user.post("/api/alerts", stock_id=sid, price=1100)
    tick()
    assert user.get("/api/notifs") == []
    set_price(owner, sid, 1150)
    tick()
    ns = user.get("/api/notifs")
    assert len(ns) == 1 and "1,100원 도달" in ns[0]["title"]
    user.post("/api/notifs/seen")
    assert user.get("/api/notifs")[0]["seen"] == 1


def test_news_scopes_move_prices(owner, user, user2):
    a, b = new_stock(owner, sector="가업종"), new_stock(owner, sector="나업종")
    x2 = new_stock(owner, 10000, kind="LEVERAGE", multiplier=2, components=[{"id": a}])
    user.post("/api/orders", stock_id=a, side="BUY", type="MARKET", qty=1)
    news = lambda ok=True, **k: owner.post("/api/admin/news", ok=ok, title="뉴스", mode="now", **k)
    news(category="SECTOR", sector="가업종", impact=10)
    tick()
    assert [price(user, i) for i in (a, b, x2)] == [1100, 1000, 12000]
    news(category="WORLD", impact=-10, notify=True)
    tick()
    assert [price(user, i) for i in (a, b)] == [990, 900]
    assert user2.get("/api/notifs")[0]["body"] == "새 뉴스"
    news(category="COMPANY", stock_id=a)
    assert user.get("/api/notifs")[0]["body"] == "보유 종목 뉴스"
    news(ok=False, category="COMPANY", stock_id=x2, impact=5)
    got = user.get("/api/news")[1]
    assert got["impact"] == -1  # 정확한 수치는 유저에게 보내지 않는다
    assert any(n["stock_id"] == a for n in user.get(f"/api/stocks/{x2}")["news"])


def test_slow_news_settles_to_full_impact(owner, user):
    sid = new_stock(owner)
    owner.post("/api/admin/news", title="천천히", category="COMPANY", stock_id=sid, impact=20, mode="slow")
    tick(60)
    assert 1000 < price(user, sid) < 1060
    for _ in range(60):
        tick(60)
    assert price(user, sid) == 1200


def test_auto_news_moves_price_in_its_direction():
    import newsroom
    for pct in (8, -8):
        for _ in range(500):
            assert 0.49 < sum(newsroom.react(pct)) / pct < 1.31
    with db.tx() as con:
        before = con.execute("SELECT COUNT(*) FROM news").fetchone()[0]
        for i in range(30):
            newsroom.make(con, time.time(), 1)
        assert con.execute("SELECT COUNT(*) FROM news").fetchone()[0] > before + 20
        con.execute("UPDATE stocks SET pending=NULL, news_left=0")


def test_period_event_notifies_and_opens(owner, user):
    now = time.time()
    owner.post("/api/admin/events", title="연말", kind="ONCE", reward=100, starts=now + 100, ends=now + 20000, notify=True)
    e = next(e for e in user.get("/api/events")["events"] if e["title"] == "연말")
    user.post(f"/api/events/{e['id']}/claim", ok=False)
    titles = lambda: [x["title"] for x in user.get("/api/notifs")]
    for t, want in ((now, 0), (now + 101, 1), (now + 102, 1), (now + 17000, 2), (now + 17001, 2)):
        with db.tx() as con:
            contest.announce(con, t)
        assert len([x for x in titles() if "연말" in x]) == want
    owner.post("/api/admin/events", ok=False, title="x", kind="ONCE", reward=1, starts=now + 50, ends=now + 10)


def test_migrates_old_database():
    import sqlite3
    con = sqlite3.connect(":memory:")
    con.row_factory = sqlite3.Row
    con.executescript(db.SCHEMA)
    con.execute("INSERT INTO news(title,created) VALUES('옛 공지',1)")
    db.migrate(con)
    db.migrate(con)
    assert con.execute("SELECT category FROM news").fetchone()[0] == "NOTICE"


def test_transfer_retry_sends_once(user, user2):
    for _ in range(3):
        user.post("/api/transfer", account=user2.u["account"], amount=1000, key="same")
    user.post("/api/transfer", account=user2.u["account"], amount=1000, key="other")
    assert (user.cash, user2.cash) == (998_000, 1_002_000)


def test_concurrent_transfers_never_lose_or_create_money(user, user2):
    from concurrent.futures import ThreadPoolExecutor
    def send(i):
        me, to = (user, user2) if i % 2 else (user2, user)
        c = A.app.test_client()
        c.post("/api/login", json={"email": me.u["email"], "password": "password1"}, headers=H)
        return c.post("/api/transfer", json={"account": to.u["account"], "amount": 400_000}, headers=H).status_code
    with ThreadPoolExecutor(8) as ex:
        codes = list(ex.map(send, range(24)))
    assert set(codes) <= {200, 400} and 200 in codes
    assert user.cash >= 0 and user2.cash >= 0 and user.cash + user2.cash == 2_000_000


def test_everyone_sees_the_same_market(user, user2):
    strip = lambda m: {k: v for k, v in m.items() if k != "now"}
    assert strip(user.get("/api/market")) == strip(user2.get("/api/market"))
    a, b = user.get("/api/stocks/1"), user2.get("/api/stocks/1")
    assert (a["stock"], a["candles"], a["news"]) == (b["stock"], b["candles"], b["news"])
