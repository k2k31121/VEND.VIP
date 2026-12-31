"""SQLite 스키마와 트랜잭션. 금액은 모두 정수(가상 원)이다."""
import os
import sqlite3
import time
from contextlib import contextmanager

DATA_DIR = os.environ.get("STOCK_DATA_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL UNIQUE,
  pw TEXT NOT NULL, account TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'user',            -- user / admin / owner
  perms TEXT NOT NULL DEFAULT '',               -- admin 권한 목록 (쉼표 구분)
  status TEXT NOT NULL DEFAULT 'active',        -- active / frozen(거래·이체 정지) / banned(로그인 차단)
  cash INTEGER NOT NULL DEFAULT 0 CHECK(cash >= 0),
  locked INTEGER NOT NULL DEFAULT 0 CHECK(locked >= 0 AND locked <= cash),  -- 매수 예약금
  granted INTEGER NOT NULL DEFAULT 0,           -- 관리자가 준 주식의 가치 (수익률에서 제외)
  hide_rank INTEGER NOT NULL DEFAULT 0,
  session_ver INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS stocks(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  kind TEXT NOT NULL,                           -- STOCK / ETF / LEVERAGE
  sector TEXT NOT NULL DEFAULT '', descr TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL, prev_close REAL NOT NULL, day INTEGER NOT NULL DEFAULT 0,
  day_open REAL NOT NULL DEFAULT 0, day_high REAL NOT NULL DEFAULT 0, day_low REAL NOT NULL DEFAULT 0,
  day_volume INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 1000000,
  volatility REAL NOT NULL DEFAULT 3, drift REAL NOT NULL DEFAULT 0,  -- 하루 기준 %
  limit_pct REAL NOT NULL DEFAULT 30,           -- 상하한가 %, 0이면 없음
  max_leverage INTEGER NOT NULL DEFAULT 1,      -- 레버리지 거래 최대 배율, 1이면 불가
  components TEXT NOT NULL DEFAULT '[]',        -- ETF/LEVERAGE 구성 [[stock_id, 비중%], ...]
  multiplier REAL NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'LISTED',        -- LISTED / HALTED / DELISTED
  pending REAL,                                 -- 다음 틱에 적용할 가격
  path TEXT, path_base REAL, path_dur REAL, path_pos REAL,  -- 관리자가 그린 차트 시나리오
  created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS candles(
  stock_id INTEGER NOT NULL, tf INTEGER NOT NULL, t INTEGER NOT NULL,
  o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL, v INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(stock_id, tf, t)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS holdings(
  user_id INTEGER NOT NULL, stock_id INTEGER NOT NULL,
  qty INTEGER NOT NULL CHECK(qty >= 0), locked INTEGER NOT NULL DEFAULT 0 CHECK(locked >= 0 AND locked <= qty),
  avg REAL NOT NULL, PRIMARY KEY(user_id, stock_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, stock_id INTEGER NOT NULL,
  side TEXT NOT NULL, type TEXT NOT NULL, qty INTEGER NOT NULL, limit_price INTEGER,
  reserved INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,  -- OPEN / FILLED / CANCELED
  fill_price INTEGER, created REAL NOT NULL, done REAL);
CREATE INDEX IF NOT EXISTS orders_open ON orders(status, stock_id);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, id);
CREATE TABLE IF NOT EXISTS positions(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, stock_id INTEGER NOT NULL,
  side TEXT NOT NULL, leverage INTEGER NOT NULL, qty INTEGER NOT NULL, entry INTEGER NOT NULL,
  margin INTEGER NOT NULL, status TEXT NOT NULL,              -- OPEN / CLOSED / LIQUIDATED
  exit_price INTEGER, pnl INTEGER, created REAL NOT NULL, done REAL);
CREATE INDEX IF NOT EXISTS positions_open ON positions(status, stock_id);
CREATE TABLE IF NOT EXISTS ledger(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, type TEXT NOT NULL,
  amount INTEGER NOT NULL, balance INTEGER NOT NULL, memo TEXT NOT NULL DEFAULT '', created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id);
CREATE TABLE IF NOT EXISTS sent(                  -- 처리한 이체 요청. 같은 요청이 다시 와도 한 번만 보낸다
  user_id INTEGER NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, created REAL NOT NULL,
  PRIMARY KEY(user_id, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS news(
  id INTEGER PRIMARY KEY, stock_id INTEGER, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  popup INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS notifs(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS notifs_user ON notifs(user_id, id);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, stock_id INTEGER NOT NULL,
  price INTEGER NOT NULL, up INTEGER NOT NULL, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS alerts_stock ON alerts(stock_id);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, admin_id INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                           -- ONCE(한 번 받기) / DAILY(매일 받기)
  reward INTEGER NOT NULL, ends REAL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS claims(
  event_id INTEGER NOT NULL, user_id INTEGER NOT NULL, day INTEGER NOT NULL,
  PRIMARY KEY(event_id, user_id, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS contests(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', prizes TEXT NOT NULL,
  starts REAL NOT NULL, ends REAL NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN',  -- OPEN / DONE / CANCELED
  created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS entries(
  contest_id INTEGER NOT NULL, user_id INTEGER NOT NULL, joined REAL NOT NULL,
  base INTEGER, base_ledger INTEGER,            -- 대회 시작 시점의 자산과 마지막 거래내역 번호
  rate REAL, rank INTEGER, prize INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(contest_id, user_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
"""

DEFAULTS = {
    "market_open": "1",       # 24시간 장. 점검 때만 닫는다
    "signup_open": "1",       # 회원가입 허용
    "transfer_open": "1",     # 유저 간 이체 허용
    "signup_bonus": "1000000",
    "fee_rate": "0.015",      # 매매 수수료 %
    "lev_fee_rate": "0.05",   # 레버리지 거래 수수료 %
    "transfer_fee": "0",      # 이체 수수료 (원)
    "news_per_hour": "4",     # 자동 뉴스 평균 개수 (0이면 끔)
    "news_power": "100",      # 자동 뉴스의 주가 영향 세기 %
    "tax_rate": "0.18",       # 주식 매도세 % (ETF·레버리지 상품 제외)
}


def connect():
    os.makedirs(DATA_DIR, exist_ok=True)
    con = sqlite3.connect(os.path.join(DATA_DIR, "stock.db"), timeout=15, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA synchronous=NORMAL")
    return con


@contextmanager
def tx():
    """쓰기 트랜잭션. 예외가 나면 전부 되돌린다."""
    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        yield con
        con.execute("COMMIT")
    except BaseException:
        if con.in_transaction:
            con.execute("ROLLBACK")
        raise
    finally:
        con.close()


@contextmanager
def ro():
    con = connect()
    try:
        con.execute("BEGIN")  # 한 화면의 가격·잔액·뉴스가 모두 같은 순간의 값이 되게 한다
        yield con
    finally:
        con.close()


# 나중에 추가된 열. 예전 데이터베이스에도 붙인다.
COLUMNS = [
    ("users", "news_alert", "INTEGER NOT NULL DEFAULT 1"),
    ("stocks", "auto_news", "INTEGER NOT NULL DEFAULT 1"),
    ("stocks", "news_left", "REAL NOT NULL DEFAULT 0"),      # 아직 반영되지 않은 뉴스 영향 (로그 수익률)
    ("news", "category", "TEXT NOT NULL DEFAULT 'COMPANY'"),  # NOTICE / COMPANY / SECTOR / WORLD
    ("news", "sector", "TEXT NOT NULL DEFAULT ''"),
    ("news", "impact", "REAL NOT NULL DEFAULT 0"),
    ("news", "auto", "INTEGER NOT NULL DEFAULT 0"),
    ("events", "starts", "REAL NOT NULL DEFAULT 0"),
    ("events", "popup", "INTEGER NOT NULL DEFAULT 0"),
    ("events", "stage", "INTEGER NOT NULL DEFAULT 1"),        # 0 시작 알림 전 / 1 시작 / 2 마감 알림 보냄
    ("contests", "started", "INTEGER NOT NULL DEFAULT 0"),
]


def migrate(con):
    for table, col, spec in COLUMNS:
        if col not in [r["name"] for r in con.execute(f"PRAGMA table_info({table})")]:
            con.execute(f"ALTER TABLE {table} ADD COLUMN {col} {spec}")
            if (table, col) == ("news", "category"):
                con.execute("UPDATE news SET category='NOTICE' WHERE stock_id IS NULL")


def init():
    con = connect()
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript(SCHEMA)
    migrate(con)
    con.executemany("INSERT OR IGNORE INTO settings VALUES(?,?)", DEFAULTS.items())
    con.close()


def settings(con):
    return {r["k"]: r["v"] for r in con.execute("SELECT * FROM settings")}


NOTIFY = {  # 거래내역 종류 -> (알림 제목, 이동할 화면)
    "이체 입금": ("{}원을 받았어요", "#/bank"), "관리자 입금": ("{}원이 입금됐어요", "#/bank"),
    "관리자 출금": ("{}원이 출금됐어요", "#/bank"), "배당금": ("배당금 {}원을 받았어요", "#/bank"),
    "대회 상금": ("대회 상금 {}원을 받았어요", "#/events"), "강제청산": ("레버리지 거래가 강제청산됐어요", "#/me"),
    "상장폐지 정산": ("상장폐지로 {}원이 정산됐어요", "#/bank"),
}


def notify(con, uid, title, body="", link=""):
    con.execute("INSERT INTO notifs(user_id,title,body,link,created) VALUES(?,?,?,?,?)",
                (uid, title, body, link, time.time()))


def broadcast(con, title, body="", link="", where="1", args=()):
    """모든 정상 유저에게 알림. where로 대상을 좁힐 수 있다."""
    con.execute(f"""INSERT INTO notifs(user_id,title,body,link,created)
        SELECT id,?,?,?,? FROM users WHERE status='active' AND {where}""", (title, body, link, time.time(), *args))


def move_cash(con, uid, amount, type_, memo=""):
    """현금을 바꾸는 유일한 통로. 항상 거래내역과 함께 기록한다."""
    con.execute("UPDATE users SET cash=cash+? WHERE id=?", (amount, uid))
    bal = con.execute("SELECT cash FROM users WHERE id=?", (uid,)).fetchone()[0]
    con.execute("INSERT INTO ledger(user_id,type,amount,balance,memo,created) VALUES(?,?,?,?,?,?)",
                (uid, type_, amount, bal, memo, time.time()))
    if type_ in NOTIFY:
        title, link = NOTIFY[type_]
        notify(con, uid, title.format(f"{abs(amount):,}"), memo, link)
    return bal
