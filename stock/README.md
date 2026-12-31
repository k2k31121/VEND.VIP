# VEND 모의투자

가상머니로 하는 24시간 모의투자 사이트. 종목은 모두 지어낸 것이며 실제 돈을 다루지 않습니다.

## 실행

```
cd stock
pip install -r requirements.txt
python app.py            # http://localhost:8000
```

처음 실행하면 소유자 계정(`admin@vend.vip`)과 비밀번호가 화면에 한 번 나옵니다. 로그인한 뒤 위쪽 방패 아이콘이 관리자 화면입니다.

| 환경 변수 | 뜻 |
|---|---|
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | 첫 소유자 계정 지정 |
| `PORT` | 포트 (기본 8000) |
| `STOCK_DATA_DIR` | 데이터 폴더 (기본 `stock/data`). **이 폴더를 백업하세요** |
| `HTTPS=1` | HTTPS로 운영할 때 켜기 (로그인 쿠키 보호) |

시세 엔진이 서버 안에서 돌기 때문에 **프로세스는 하나만** 실행해야 합니다.

## 구조

- `app.py` API, 로그인, 관리자 · `engine.py` 시세 · `trade.py` 체결·레버리지 · `contest.py` 랭킹·대회 · `db.py` 저장
- `static/` 화면 · `tests/` 테스트 (`python -m pytest`)
- 글꼴: Pretendard (SIL OFL, `static/font/LICENSE.txt`)
