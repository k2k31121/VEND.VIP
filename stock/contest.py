"""자산 랭킹과 투자 대회. 입금·이체처럼 투자와 무관한 돈은 수익률에서 뺀다."""
import json
import time

import db
import trade

EXTERNAL = ("가입 지원금", "관리자 입금", "관리자 출금", "이체 입금", "이체 출금", "이벤트 보상", "대회 상금")
IN_EXT = f"type IN ({','.join('?' * len(EXTERNAL))})"


def totals(con, ids=None):
    """유저별 총자산(현금 + 주식 + 레버리지 평가액). ids를 주면 그 유저만 계산한다."""
    pick, args = "", ()
    if ids is not None:
        pick, args = f" IN ({','.join('?' * len(ids))})", tuple(ids)
    where = lambda col: f" AND {col}{pick}" if pick else ""
    price = {r["id"]: trade.won(r["price"]) for r in con.execute("SELECT id,price FROM stocks")}
    out = {r["id"]: r["cash"] for r in con.execute("SELECT id,cash FROM users WHERE 1" + where("id"), args)}
    for h in con.execute("SELECT * FROM holdings WHERE 1" + where("user_id"), args):
        out[h["user_id"]] += h["qty"] * price[h["stock_id"]]
    for p in con.execute("SELECT * FROM positions WHERE status='OPEN'" + where("user_id"), args):
        out[p["user_id"]] += max(0, p["margin"] + trade.pnl_of(p, price[p["stock_id"]]))
    return out


def rate_of(total, base, net, inflow):
    """수익률 % = (현재 자산 - 원금) / 투입한 돈. 늦게 넣은 돈도 투입금에 포함한다."""
    return (total - base - net) / max(1, base + inflow) * 100


def ranking(con):
    total = totals(con)
    flow = {r[0]: (r[1], r[2]) for r in con.execute(
        f"SELECT user_id, SUM(amount), SUM(max(amount,0)) FROM ledger WHERE {IN_EXT} GROUP BY user_id", EXTERNAL)}
    out = []
    for u in con.execute("SELECT id,name,hide_rank,granted FROM users WHERE role='user' AND status='active'"):
        net, inflow = flow.get(u["id"], (0, 0))
        g = u["granted"]
        out.append(dict(u, total=total[u["id"]], rate=rate_of(total[u["id"]], 0, net + g, inflow + max(0, g))))
    return out


def record_grant(con, uid, value):
    con.execute("UPDATE users SET granted=granted+? WHERE id=?", (value, uid))
    con.execute("""UPDATE entries SET base=max(0,base+?) WHERE user_id=? AND base IS NOT NULL
        AND contest_id IN (SELECT id FROM contests WHERE status='OPEN')""", (value, uid))


def set_base(con, cid, uid):
    last = con.execute("SELECT COALESCE(MAX(id),0) FROM ledger").fetchone()[0]
    con.execute("UPDATE entries SET base=?, base_ledger=? WHERE contest_id=? AND user_id=?",
                (totals(con, [uid])[uid], last, cid, uid))


def join(con, cid, uid):
    c, now = con.execute("SELECT * FROM contests WHERE id=?", (cid,)).fetchone(), time.time()
    if not c or c["status"] != "OPEN" or now >= c["ends"]:
        raise trade.Fail("참가할 수 없는 대회입니다.")
    if not con.execute("INSERT OR IGNORE INTO entries(contest_id,user_id,joined) VALUES(?,?,?)",
                       (cid, uid, now)).rowcount:
        raise trade.Fail("이미 참가한 대회입니다.")
    if now >= c["starts"]:
        if totals(con, [uid])[uid] <= 0:
            raise trade.Fail("자산이 있어야 참가할 수 있습니다.")
        set_base(con, cid, uid)


def board(con, c):
    es = con.execute("""SELECT e.*, u.id, u.name, u.hide_rank, u.status ustatus FROM entries e
        JOIN users u ON u.id=e.user_id WHERE e.contest_id=? ORDER BY e.joined""", (c["id"],)).fetchall()
    if c["status"] == "DONE":
        return sorted((dict(e) for e in es if e["rank"]), key=lambda e: e["rank"])
    es = [e for e in es if e["ustatus"] == "active"]
    total = {}
    for i in range(0, len(es), 500):
        total.update(totals(con, [e["id"] for e in es[i:i + 500]]))
    out = []
    for e in es:
        rate = 0.0
        if e["base"] is not None:
            net, inflow = con.execute(f"""SELECT COALESCE(SUM(amount),0), COALESCE(SUM(max(amount,0)),0) FROM ledger
                WHERE user_id=? AND id>? AND {IN_EXT}""", (e["id"], e["base_ledger"], *EXTERNAL)).fetchone()
            rate = rate_of(total[e["id"]], e["base"], net, inflow)
        out.append(dict(e, rate=rate))
    out.sort(key=lambda e: -e["rate"])  # 동률이면 먼저 참가한 사람이 앞선다
    for i, e in enumerate(out):
        e["rank"] = i + 1
    return out


def advance(con, now):
    """시작된 대회의 기준 자산을 기록하고, 끝난 대회를 정산한다."""
    for c in con.execute("SELECT * FROM contests WHERE status='OPEN' AND starts<=?", (now,)).fetchall():
        for e in con.execute("SELECT user_id FROM entries WHERE contest_id=? AND base IS NULL", (c["id"],)).fetchall():
            set_base(con, c["id"], e["user_id"])
        if not c["started"]:
            con.execute("UPDATE contests SET started=1 WHERE id=?", (c["id"],))
            db.broadcast(con, f"{c['title']} 시작!", "지금부터의 수익률로 겨뤄요", f"#/contest/{c['id']}",
                         "id IN (SELECT user_id FROM entries WHERE contest_id=?)", (c["id"],))
        if now < c["ends"]:
            continue
        prizes = json.loads(c["prizes"])
        for e in board(con, c):
            prize = prizes[e["rank"] - 1] if e["rank"] <= len(prizes) else 0
            con.execute("UPDATE entries SET rate=?, rank=?, prize=? WHERE contest_id=? AND user_id=?",
                        (e["rate"], e["rank"], prize, c["id"], e["user_id"]))
            db.notify(con, e["user_id"], f"{c['title']} 결과: {e['rank']}등", f"수익률 {e['rate']:+.2f}%",
                      f"#/contest/{c['id']}")
            if prize:
                db.move_cash(con, e["user_id"], prize, "대회 상금", f"{c['title']} {e['rank']}등")
        con.execute("UPDATE contests SET status='DONE' WHERE id=?", (c["id"],))


def announce(con, now):
    """기간 이벤트의 시작 알림과 마감 1시간 전 알림."""
    for e in con.execute("SELECT * FROM events WHERE stage=0 AND starts<=? AND (ends IS NULL OR ends>?)",
                         (now, now)).fetchall():
        con.execute("UPDATE events SET stage=1 WHERE id=?", (e["id"],))
        db.broadcast(con, f"이벤트 시작: {e['title']}", f"{e['reward']:,}원을 받아 가세요", "#/events")
    for e in con.execute("SELECT * FROM events WHERE stage=1 AND ends>? AND ends<=? AND ends-max(starts,created)>10800",
                         (now, now + 3600)).fetchall():
        con.execute("UPDATE events SET stage=2 WHERE id=?", (e["id"],))
        db.broadcast(con, f"곧 끝나요: {e['title']}", "마감까지 1시간도 안 남았어요", "#/events",
                     "id NOT IN (SELECT user_id FROM claims WHERE event_id=? AND day IN (0,?))",
                     (e["id"], int((now + 32400) // 86400 * 86400 - 32400)))


def summary(con, c, uid):
    count = con.execute("SELECT COUNT(*) FROM entries WHERE contest_id=?", (c["id"],)).fetchone()[0]
    joined = con.execute("SELECT 1 FROM entries WHERE contest_id=? AND user_id=?", (c["id"], uid)).fetchone()
    return dict(c, prizes=json.loads(c["prizes"]), count=count, joined=bool(joined))
