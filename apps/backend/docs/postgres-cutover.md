# PostgreSQL 전환 절차서(MySQL → PostgreSQL)

> **상태: 2026-12-12 전환 완료**(쓰기 중단 약 9분 30초, 단계별 결과는 #13 댓글). 관찰 기간은 2026-12-19까지이고, 그동안 옛 MySQL 인스턴스·`shared/.env.mysql-backup-20261212`·전환 전 스냅샷을 지우지 않습니다. 아래 "운영 전환" 단계는 다시 할 일이 아니라 기록과 되돌리기 참고용입니다.

운영 주 DB를 RDS MySQL에서 RDS `melo-vector` 인스턴스의 새 PostgreSQL 데이터베이스(`melo`)로 옮기는 절차입니다. 코드는 이미 두 DB를 지원합니다(`DB_TYPE`, `docs/deployment.md` "DB 마이그레이션"). 이 문서는 데이터를 옮기고, 검증하고, 운영 `shared/.env`를 바꾸고, 문제가 생기면 되돌리는 순서를 다룹니다.

- 결정: #81 "## 결정"(이전 방법, 쓰기 중단, 되돌리기, DB 로케일, 남는 차이), #80 "## 결정"(타입 대응, 세션 시간대, `citext`), #13(PostgreSQL로 일원화)
- 운영 서버·운영 DB 작업은 메인 체크아웃 세션에서 합니다. 아래 **[승인]** 표시가 있는 단계는 실행 직전에 사용자 승인을 받습니다.

## 방식 요약

무거운 작업은 노트북(로컬 DB)에서 하고, 운영 EC2(메모리 911MB)는 `mysqldump`와 `psql`만 돌립니다. 이전 스크립트는 로컬 DB에만 붙습니다.

```
[EC2] mysqldump(RDS MySQL) ─gzip─▶ [노트북] 로컬 MySQL 복원
                                    └▶ make db-transfer: 로컬 MySQL → 로컬 PostgreSQL(baseline)
                                    └▶ make db-transfer-verify: 두 로컬 DB 비교
                                    └▶ pg_dump(평문 SQL) ─gzip─▶ [EC2] psql로 RDS PostgreSQL에 적재
                                    └▶ pg-table-checksums.sql: 로컬 PG ↔ RDS PG 행 수·체크섬 diff
```

리허설과 운영 전환은 같은 명령을 같은 순서로 씁니다. 다른 점은 덤프를 받는 곳과 마지막 적재 대상뿐입니다.

## 구성 요소

| 파일 | 역할 |
|---|---|
| `scripts/db-transfer/transfer.ts`(`make db-transfer`) | 로컬 MySQL ↔ 로컬 PostgreSQL 행 이전. 대상 DB의 외래 키로 적재 순서를 정하고, 대상 테이블이 모두 비어 있어야 시작하며, 전체를 트랜잭션 하나로 넣는다. PostgreSQL로 옮기면 SERIAL 시퀀스를 `MAX(id)`로 맞춘다. `TRANSFER_FROM=postgres`면 반대 방향(되돌리기 B. 적재 전에 MySQL 컬럼 한도를 넘는 값을 세고 있으면 멈춤) |
| `scripts/db-transfer/verify.ts`(`make db-transfer-verify`) | 두 로컬 DB 비교: 테이블별 행 수, 숫자 컬럼 합계(DB 안에서 계산), 모든 행을 기본 키 순서로 정규화해 비교한 테이블 해시, 날짜 컬럼 MIN·MAX와 표본(DB 안에서 서식화), PostgreSQL 시퀀스 |
| `scripts/db-transfer/compare-api.ts` | 같은 사용자의 조회 API 응답 23개를 두 DB로 띄운 서버에서 비교(키 경로별 해시만 저장) |
| `scripts/db-transfer/pg-table-checksums.sql` | PostgreSQL 두 DB(로컬 ↔ RDS)의 테이블별 행 수·md5와 시퀀스 값. `psql`만으로 돈다 |
| `scripts/db-transfer/seed-synthetic.ts` | 운영 덤프 없이 스크립트를 시험하는 합성 데이터(경계값) 생성기. 이슈 DB에만 쓴다 |
| `make db-transfer-pg-schema` | 이름을 정한 로컬 PostgreSQL DB(`TRANSFER_PG_DB`)를 만들고 마이그레이션(`src/migrations-postgres`)만 적용. `.env`를 쓰지 않아 메인 체크아웃에서도 쓴다 |
| `scripts/db-transfer/db-transfer-core.ts`·`db-transfer-db.ts` | 타입 대응·값 변환·정규화(단위 테스트 `db-transfer-core.spec.ts`), DB 연결(로컬 호스트만 허용) |

### 이전이 다루는 것

- **스키마는 만들지 않는다.** PostgreSQL은 baseline 마이그레이션(`src/migrations-postgres`)으로 만든 빈 DB에 행만 넣는다. 두 DB의 테이블·컬럼 이름이나 기본 키가 하나라도 다르면 시작하기 전에 모든 차이를 출력하고 멈춘다.
- **옮기지 않는 테이블**: MySQL `migrations`(PostgreSQL은 `migrations_postgres`에 baseline 기록이 따로 있음), `profile_inquiry`(코드가 쓰지 않는 옛 테이블, baseline에 없음). 그 밖에 한쪽에만 있는 테이블이 있으면 멈춘다.
- **외래 키 순서**: 대상 DB의 FK로 위상 정렬(참조되는 테이블 먼저). 자기 참조·순환은 없고, 생기면 멈춘다.
- **시퀀스**: id를 그대로 옮기므로 적재 뒤 `setval(seq, MAX(id))`. 행이 없으면 다음 값 1.
- **타입 변환**(대응표는 `src/config/db-column-types.ts`): `tinyint` → `smallint` 그대로, boolean 엔티티(`menstrual_cycle.is_end`, `restaurant_menu_classification.low_confidence`)는 0·1 → `false`·`true`(다른 값이면 멈춤), `json` → `jsonb`(원문 JSON 문자열 그대로), `float` → `real`(MySQL은 `CAST(… AS DOUBLE)`로 저장된 float32 값을 그대로 읽음), `decimal`은 문자열 그대로.
- **날짜**: 두 DB 모두 시간대 없는 타입이다. MySQL은 문자열로 읽고(`dateStrings`) PostgreSQL에도 문자열로 넣어 **시간대 변환이 끼지 않는다.** 미국 DST 경계 시각처럼 시간대가 끼면 바뀌는 값도 합성 데이터로 확인했다. `0000-00-00`은 PostgreSQL에 넣을 수 없어 멈춘다.
- **개인정보**: 출력·보고서에는 테이블 이름, 행 수, 합계, 해시, 개수만 나온다. DB 드라이버 오류는 따옴표 안의 값을 가리고 출력한다.

## 로컬 리허설

이슈 worktree에서 이슈 DB 이름을 쓰거나, 메인 체크아웃에서 `melo_dev_rehearsal`처럼 이름을 정해 씁니다. 로컬 MySQL 계정 권한이 `melo_dev_%`뿐이므로(README "로컬 DB") 이름은 `melo_dev_`로 시작해야 합니다. 아래는 이름을 정하는 경우입니다.

```sh
# 0) 덤프(운영 전환 3단계와 같은 명령. 받는 것은 메인 세션)
D=~/melo-dumps; DB=melo_dev_rehearsal

# 1) 로컬 MySQL에 복원
mysql -h 127.0.0.1 -e "CREATE DATABASE $DB CHARACTER SET utf8mb4"
time (gunzip -c $D/<덤프>.sql.gz | mysql -h 127.0.0.1 $DB)

# 2) 로컬 PostgreSQL에 baseline만 적용한 빈 DB
make db-transfer-pg-schema TRANSFER_PG_DB=$DB

# 3) 이전 → 검증
make db-transfer TRANSFER_MYSQL_DB=$DB TRANSFER_PG_DB=$DB
make db-transfer-verify TRANSFER_MYSQL_DB=$DB TRANSFER_PG_DB=$DB TRANSFER_REPORT=$D/verify-$DB.json

# 4) 운반 시험: pg_dump → 새 PG DB에 적재 → 체크섬 diff(운영 5단계와 같은 명령, RDS 대신 로컬)
pg_dump -h 127.0.0.1 --format=plain --no-owner --no-privileges --no-comments $DB | gzip -1 > $D/$DB-pg.sql.gz
psql -X -q -h 127.0.0.1 -d postgres -c "CREATE DATABASE ${DB}_restore ENCODING 'UTF8' TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'und' LOCALE 'C.UTF-8'"
gunzip -c $D/$DB-pg.sql.gz | psql -X -q -h 127.0.0.1 -d ${DB}_restore -v ON_ERROR_STOP=1 --single-transaction > /dev/null
for d in $DB ${DB}_restore; do
  psql -X -q -At -v ON_ERROR_STOP=1 -h 127.0.0.1 -d $d -f apps/backend/scripts/db-transfer/pg-table-checksums.sql > $D/checksums-$d.txt
done
diff $D/checksums-$DB.txt $D/checksums-${DB}_restore.txt && echo 같음
```

5) **API 응답 비교**: 백엔드를 MySQL로 한 번, PostgreSQL로 한 번 띄워 같은 사용자의 응답을 비교합니다. 백엔드는 `dotenv.config({ override: true })`라 셸 변수가 아니라 cwd의 `.env`가 DB를 정하므로, 운영처럼 `.env`만 다른 폴더 두 개에서 `dist/main.js`를 띄웁니다. `make backend-env`가 메인 체크아웃에서는 거부하므로 이 단계는 이슈 worktree에서 합니다(포트는 `make dev-env`의 API 포트).

```sh
make backend-build
# 폴더 두 개에 .env 만들기(메인 .env 복사 + 로컬 DB로 교체). 값은 출력하지 않는다.
make backend-env DB_TYPE=mysql    BACKEND_ENV=$D/env-mysql/.env BACKEND_ENV_SRC=<메인 체크아웃>/apps/backend/.env DB_NAME=$DB
make backend-env DB_TYPE=postgres BACKEND_ENV=$D/env-pg/.env    BACKEND_ENV_SRC=<메인 체크아웃>/apps/backend/.env DB_NAME=$DB
# 두 .env 끝에 PORT=<이슈 포트>, VECTOR_SEARCH_ENABLED=false, GEMINI_API_KEY=(빈 값)을 더한다(외부 API를 부르지 않게).
# MySQL .env의 DB_USERNAME·DB_PASSWORD는 로컬 MySQL 계정(~/.my.cnf)과 같아야 한다.

(cd $D/env-mysql && node <저장소>/apps/backend/dist/main.js) &   # PID를 적어 두고 그 PID로만 끈다
npm run db:transfer:compare-api -w apps/backend -- --mysql-db $DB --user-id <사용자 id> --base-url http://127.0.0.1:<포트> --save $D/api-<id>.json
kill <PID>
(cd $D/env-pg && node <저장소>/apps/backend/dist/main.js) &
npm run db:transfer:compare-api -w apps/backend -- --mysql-db $DB --user-id <사용자 id> --base-url http://127.0.0.1:<포트> --compare-with $D/api-<id>.json
kill <PID>
```

`compare-api`는 토큰을 앱과 같은 방식(`ACCESS_SECRET`, payload `id`·`email`·`role`)으로 만들고, 기준 날짜는 그 사용자의 마지막 식사 기록 날짜입니다(`--date`로 바꿀 수 있음). 부르는 API: 프로필, 목표 스냅샷, 생리 기록, 채팅 기록, 식사 기록·기록 날짜, 체중·걸음, 물, 운동 기록, 폴더·세트·등록 메뉴·자주·최근 메뉴, 월간 캘린더 4종, 30일 분석 4종.

6) **정리**: 덤프 파일, 복원한 로컬 DB(MySQL·PostgreSQL), 서버용 `.env` 두 개, API 스냅샷을 지웁니다. 남겨도 되는 것은 집계뿐인 `verify-*.json`·`checksums-*.txt`입니다.

```sh
mysql -h 127.0.0.1 -e "DROP DATABASE $DB"
psql -X -q -h 127.0.0.1 -d postgres -c "DROP DATABASE $DB WITH (FORCE)" -c "DROP DATABASE ${DB}_restore WITH (FORCE)"
rm -f $D/<덤프>.sql.gz $D/$DB-pg.sql.gz $D/api-*.json && rm -rf $D/env-mysql $D/env-pg
# 로컬 MySQL 8.0은 binlog가 기본으로 켜져 있어 복원한 행이 /var/lib/mysql/binlog.*에 30일 남는다. 앱 계정에는 권한이 없어 root로 지운다.
sudo mysql -e "FLUSH BINARY LOGS; PURGE BINARY LOGS BEFORE NOW()"
```

## 리허설 결과

2026-12-11, 운영 덤프(2026-12-10 11:28 UTC, `mysqldump --single-transaction`, RDS MySQL 8.4.8, gzip 159MB, 테이블 39개)로 노트북(WSL2, 로컬 MySQL 8.0.46·PostgreSQL 16.16)에서 했습니다. 집계 결과(행 값 없음)는 `~/melo-dumps/81-rehearsal/`에 있습니다(`verify-rehearsal-20261210.json`, `checksums-rehearsal-*.txt`, `locale-order.txt`).

| 단계 | 결과 | 시간 |
|---|---|---|
| 1. 로컬 MySQL 복원 | 테이블 39개, 882MB(데이터+인덱스) | 86초 |
| 2. PostgreSQL baseline | 테이블 38개(`migrations_postgres` 포함) | 5초 |
| 3. 이전 | 테이블 37개, 5,594,578행, 행 수 일치, 시퀀스 36개 | 100초 |
| 3. 검증 | 37개 테이블 모두 OK(행 수·합계·행 해시·날짜 MIN·MAX·표본), 시퀀스 OK | 69초 |
| 4. `pg_dump` + gzip | 162MB | 5초 |
| 4. 체크섬(로컬) | 74줄(테이블 38 + 시퀀스 36) | 15초 |
| 4. 새 DB 적재(ICU `und` 로케일 DB) | 오류 없음 | 30초 |
| 4. 체크섬(적재한 DB) · diff | 같음 | 15초 |
| 5. API 응답 비교 | 실제 사용자 5명 × 엔드포인트 23개: 22개 같음, `recentMenus`만 4명에서 다름(아래) | - |

큰 테이블은 `restaurant_branch_menu` 415만 행(이전 40초), `restaurant_menu_classification` 44만 행, `restaurant_menu_nutrition_estimate` 41만 행, `restaurant_branch` 30만 행, `menu` 27만 행입니다. 사용자 기록 테이블은 모두 1만 행 이하입니다.

**남는 차이(이전 오류가 아니라 두 DB의 쿼리 결과 차이)**

- `POST /home/recentMenus`: 정렬 키 `MAX(meal.date)`·`MAX(meal.updatedAt)`·`MAX(meal.id)`가 같은 메뉴(한 끼니에 함께 기록한 메뉴)끼리의 순서가 다르고, `LIMIT 10`이 그 묶음 중간을 자르면 10개 목록에 드는 메뉴도 달라집니다. 끼니 순서는 두 DB가 같습니다. MySQL의 동점 순서도 `menu.id`·`meal_menu.id` 같은 규칙을 따르지 않는 임의 순서라 지금 동작을 그대로 지킬 방법은 없습니다. 고치려면 정렬 기준을 하나 더 넣는 런타임 변경이 필요합니다(이 문서 범위 밖). → #86에서 끼니 안 기록 순서(`MAX(meal_menu.id) ASC`)를 마지막 정렬 기준으로 넣어 두 DB 결과를 맞췄고, `test/db/recent-menus-order.db-spec.ts`가 고정합니다. 리허설을 다시 하면 이 항목은 같아야 합니다.
- 브랜드 검색(`searchBrand`, `GROUP BY menu.brand`): 대소문자만 다른 브랜드 34개에서 대표 표기가 다르게 뽑히고(두 DB 모두 임의), MySQL `utf8mb4_0900_ai_ci`가 같은 글자로 보는 전각 문자가 든 브랜드 3개가 PostgreSQL `citext`에서는 따로 나옵니다.
- 문자열 정렬 순서는 아래 "로케일 메모"(1단계).
- 행 값은 모두 같으므로(검증의 행 해시) 이전 뒤 데이터를 고칠 필요는 없습니다.

## 운영 전환

### 역할과 승인 지점

| 단계 | 어디서 | 승인 |
|---|---|---|
| 1. 사전 점검(전날까지) | EC2·RDS 콘솔·노트북 | 새 DB·계정 생성, 로케일 결정 **[승인]** |
| 2. 쓰기 중단 | GitHub·EC2 | 점검 공지·시작 **[승인]** |
| 3. MySQL 스냅샷·덤프 | RDS 콘솔·EC2 | **[승인]** |
| 4. 로컬 복원·이전·검증 | 노트북 | 검증 결과 확인 후 진행 |
| 5. RDS PostgreSQL 적재·체크섬 | EC2 → 노트북 diff | **[승인]** |
| 6. `shared/.env` 교체·재시작 | EC2 | **[승인]** |
| 7. 확인 목록 | 앱·EC2 | 실패하면 되돌리기 A |
| 8. 점검 끝·자동 배포 재개 | GitHub | **[승인]** |

### 1. 사전 점검(전날까지)

**RDS `melo-vector`(PostgreSQL)** — 콘솔과, EC2에서 마스터 계정으로 `psql`:

```sql
SELECT version();                          -- 15 이상(DB 로케일 ICU. 13 이상이면 citext 신뢰 확장·DROP … WITH (FORCE)는 됨). 리허설은 16
SHOW max_connections;
SELECT count(*) FROM pg_stat_activity;     -- 앱 주 DB 풀(pg 기본 최대 10) + 벡터 DB 풀 + 마이그레이션 CLI 1 + psql 여유가 남는지
SHOW statement_timeout;                     -- 0이 아니면 큰 테이블 적재가 끊길 수 있다(적재 세션에서 SET statement_timeout = 0)
SHOW idle_in_transaction_session_timeout;
SHOW rds.force_ssl;                         -- 1이면 앱 DB_SSL=true 필수(어차피 켠다)
SELECT name, default_version FROM pg_available_extensions WHERE name = 'citext';
SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database;
```

- 저장 공간: 콘솔 FreeStorageSpace가 MySQL 데이터 크기의 3배 이상 남는지(인덱스 포함 크기, 적재 중 WAL). MySQL 크기는 `SELECT table_schema, ROUND(SUM(data_length + index_length)/1024/1024) AS mb FROM information_schema.tables GROUP BY table_schema;`
- 인스턴스 클래스·메모리, 자동 백업 보존 기간이 켜져 있는지.
- **새 데이터베이스와 계정 [승인]**(이름은 예시):

  ```sql
  CREATE ROLE melo_app LOGIN PASSWORD '<새 비밀번호>';
  CREATE DATABASE melo OWNER melo_app ENCODING 'UTF8' TEMPLATE template0
    LOCALE_PROVIDER icu ICU_LOCALE 'und' LOCALE 'C.UTF-8';               -- 로케일은 아래 메모
  SELECT datlocprovider, daticulocale FROM pg_database WHERE datname = 'melo';  -- i | und
  ```
  - 소유자가 `melo_app`이면 적재 SQL의 `CREATE EXTENSION IF NOT EXISTS citext`를 그 계정이 실행할 수 있다(PG 13+ 신뢰 확장). 미리 만들 필요는 없다.
  - **로케일 메모**(#81 "## 결정"): 문자열 `ORDER BY`(브랜드 검색 `menu.brand`, 추천 후보 기본 정렬 `menu.name`)는 DB 기본 콜레이션을 따른다. 운영 데이터로 MySQL `utf8mb4_0900_ai_ci` 순서와 비교한 결과 ICU `und`가 가장 가까워(브랜드 24,082개 중 6개, 메뉴명 270,835개 중 34개만 위치가 다름. C.UTF-8은 146개·1,540개) DB를 ICU `und`로 만든다. `LOCALE 'C.UTF-8'`은 ICU가 다루지 않는 `LC_CTYPE` 등에 쓰인다. 15 미만이면 `LOCALE_PROVIDER` 줄을 빼고 RDS 기본 로케일로 만들어 정렬 차이를 받아들인다. RDS 메이저 버전을 올릴 때 ICU 버전이 바뀌면 PostgreSQL이 콜레이션 버전 불일치를 경고하므로 그때 문자열 인덱스를 `REINDEX`한다.
  - 로컬 리허설·CI DB는 C.UTF-8이어도 된다. 체크섬은 콜레이션과 상관없고(`pg-table-checksums.sql`), 리허설에서 C.UTF-8 DB의 덤프를 ICU `und` DB에 적재해 체크섬이 같음을 확인했다.
  - 비밀번호는 `shared/.env`에만 둔다(저장소·채팅에 남기지 않는다).
- **연결 확인**: EC2에서 새 계정으로 `psql "host=<엔드포인트> port=5432 dbname=melo user=melo_app sslmode=verify-full sslrootcert=<CA 파일>" -c 'SELECT 1'`. CA 파일은 벡터 DB와 같은 것을 `shared/`에서 쓴다(`VECTOR_DB_SSL_CA_PATH`). 보안 그룹은 벡터 DB 때문에 EC2 → 5432가 이미 열려 있다.

**EC2**:

```sh
psql --version; pg_dump --version; mysqldump --version; mysql --version
df -h /tmp ~          # 덤프 gzip 두 개(MySQL·PostgreSQL)가 들어갈 여유
free -m
crontab -l            # DB에 쓰는 예약 작업이 있으면 점검 때 같이 멈춘다
pm2 describe main     # 실행 경로·cwd가 docs/deployment.md와 같은지
```

- `psql`이 `\restrict` 메타 명령을 모르는 버전이면(16.10·15.14·14.19·13.22·17.6 이전) 5단계에서 그 두 줄을 지우고 적재한다(아래 명령에 있음). 로컬 `pg_dump` 16.16이 넣는다.
- **EC2 `pg_dump` 메이저 버전 ≥ RDS PostgreSQL 메이저 버전**이어야 한다(되돌리기 B 3단계가 EC2에서 RDS를 덤프한다. 서버보다 오래된 `pg_dump`는 "server version mismatch"로 멈춘다). 낮으면 전환 전에 PGDG 저장소의 같은 메이저 `postgresql-client`를 설치한다 **[승인]**(서버 메모리 911MB라 설치만 하고 빌드는 하지 않는다).
- `shared/.env`에서 지금 `DB_HOST`·`DB_NAME`(MySQL)과 RDS MySQL 버전을 적어 둔다.

**노트북**: 메인 체크아웃이 이 문서가 들어간 `main`이고 `make install`이 끝나 있는지, 로컬 MySQL 8.0·PostgreSQL 16이 떠 있는지, `~/melo-dumps`(권한 700)에 덤프 두 벌이 들어갈 여유가 있는지. 직전 덤프로 리허설을 한 번 더 하면 점검 시간을 다시 잴 수 있다(선택).

**공지 [승인]**: 점검 시간(아래 "예상 점검 시간")을 사용자에게 알린다. 점검 중에는 앱의 모든 기능이 네트워크 오류를 보인다.

### 2. 쓰기 중단 [승인]

```sh
# GitHub: Settings → Secrets and variables → Actions → Variables에서 DEPLOY_ENABLED=false
# (점검 중 main에 머지가 돼도 배포가 pm2를 다시 띄우지 않게)

# EC2
pm2 stop main
pm2 status                                       # main: stopped
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<PORT>/health   # 000(연결 거부)
date -u +%Y-%m-%dT%H:%M:%SZ                      # T0(점검 시작 시각)를 적어 둔다
```

앱 프로세스 안의 타이머(대화 세션 요약 등)도 함께 멈춥니다. 1단계에서 찾은 예약 작업이 있으면 같이 멈춥니다.

### 3. MySQL 스냅샷·덤프 [승인]

1. RDS 콘솔 → MySQL 인스턴스 → 작업 → 스냅샷 생성(`melo-mysql-before-pg-<날짜>`). 되돌리기의 기준점입니다. 만들어지는 동안 덤프를 같이 진행해도 됩니다(쓰기는 이미 멈춤).
2. EC2에서 덤프(`--quick`이라 행을 한 줄씩 흘려보내 메모리를 쓰지 않습니다). 비밀번호는 프롬프트에 입력합니다.

   ```sh
   umask 077
   time (mysqldump -h <MySQL 호스트> -u <계정> -p --single-transaction --quick --no-tablespaces \
     --set-gtid-purged=OFF --default-character-set=utf8mb4 <MySQL DB> | gzip -1 > /tmp/melo-cutover.sql.gz)
   ls -l /tmp/melo-cutover.sql.gz
   ```
   서버가 MySQL 8.0이 아니고 클라이언트 경고가 나면 `--column-statistics=0`을 더합니다.
3. 노트북으로 복사: `scp melo-prod:/tmp/melo-cutover.sql.gz ~/melo-dumps/`

### 4. 로컬 복원·이전·검증

```sh
D=~/melo-dumps; DB=melo_dev_cutover
mysql -h 127.0.0.1 -e "CREATE DATABASE $DB CHARACTER SET utf8mb4"
gunzip -c $D/melo-cutover.sql.gz | mysql -h 127.0.0.1 $DB
make db-transfer-pg-schema TRANSFER_PG_DB=$DB
make db-transfer TRANSFER_MYSQL_DB=$DB TRANSFER_PG_DB=$DB
make db-transfer-verify TRANSFER_MYSQL_DB=$DB TRANSFER_PG_DB=$DB TRANSFER_REPORT=$D/verify-cutover.json
```

`검증 통과`가 아니면 멈추고 되돌리기(아래 "점검 중 중단")로 갑니다. 리허설에서 API 응답 비교가 통과했다면 점검 중에는 생략해도 됩니다.

### 5. RDS PostgreSQL 적재·체크섬 [승인]

```sh
# 노트북: 평문 SQL 덤프와 로컬 체크섬
pg_dump -h 127.0.0.1 --format=plain --no-owner --no-privileges --no-comments $DB | gzip -1 > $D/melo-cutover-pg.sql.gz
psql -X -q -At -v ON_ERROR_STOP=1 -h 127.0.0.1 -d $DB -f apps/backend/scripts/db-transfer/pg-table-checksums.sql > $D/checksums-local.txt
scp $D/melo-cutover-pg.sql.gz apps/backend/scripts/db-transfer/pg-table-checksums.sql melo-prod:/tmp/
```

```sh
# EC2: 새 DB에 적재(트랜잭션 하나. 실패하면 아무것도 남지 않는다) → 체크섬
PGURL="host=<엔드포인트> port=5432 dbname=melo user=melo_app sslmode=verify-full sslrootcert=/home/ubuntu/melo-backend/shared/<CA 파일>"
time (gunzip -c /tmp/melo-cutover-pg.sql.gz | grep -vE '^\\(un)?restrict ' \
  | PGOPTIONS='-c statement_timeout=0' psql "$PGURL" -X -q -v ON_ERROR_STOP=1 --single-transaction > /tmp/pg-restore.log)
psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -f /tmp/pg-table-checksums.sql > /tmp/checksums-prod.txt
```

```sh
# 노트북: 두 체크섬이 같아야 한다(테이블 38개 + 시퀀스 36개 줄)
scp melo-prod:/tmp/checksums-prod.txt $D/
diff $D/checksums-local.txt $D/checksums-prod.txt && echo 같음
```

`grep -vE '^\\(un)?restrict '`는 `\restrict` 두 줄만 지웁니다. 이 덤프는 우리가 방금 로컬에서 만든 것이라 지워도 안전합니다.

### 6. `shared/.env` 교체·재시작 [승인]

```sh
cd ~/melo-backend/shared
cp -p .env .env.mysql-backup-<날짜>
# .env에서 바꿀 것(다른 줄은 그대로):
#   DB_TYPE=postgres
#   DB_HOST=<melo-vector 엔드포인트>   DB_PORT=5432   DB_NAME=melo
#   DB_USERNAME=melo_app   DB_PASSWORD=<새 비밀번호>
#   DB_SSL=true   DB_SSL_CA_PATH=/home/ubuntu/melo-backend/shared/<CA 파일>(절대 경로)   DB_SSL_REJECT_UNAUTHORIZED=true
# DB_SSL_CA_PATH는 절대 경로로 쓴다. 앱(pm2, cwd shared/)은 상대 경로도 찾지만 운영 마이그레이션
# (make prod-migrate-*, deploy/migrate-ec2.sh)은 cwd가 <릴리스>/apps/backend라 상대 경로면 "파일이 없습니다"로 멈춘다.
```

```sh
# 노트북(메인 체크아웃): 앱을 띄우기 전에 새 DB를 앱 설정으로 읽어 본다
make prod-migrate-show
#   "대상 DB: postgres melo @ <엔드포인트>:5432 (폴더 dist/migrations-postgres, 기록 테이블 migrations_postgres)"
#   "[X] … PostgresBaseline1796828905020"이고 미적용([ ])이 없어야 한다
```

```sh
# EC2
pm2 restart main
curl -fsS http://127.0.0.1:<PORT>/health
pm2 logs main --lines 100 --nostream   # QueryFailedError·연결 오류가 없는지
date -u +%Y-%m-%dT%H:%M:%SZ            # T1(전환 시각)
```

### 7. 확인 목록

테스터 계정으로 앱에서 직접 누릅니다. 지금은 `TESTER` 계정이 없어 팀 `ADMIN` 계정을 씁니다(`docs/tester-accounts.md`). 2026-12-12 전환 때는 앱을 누르는 대신, EC2 안에서 팀 계정 3개로 조회 API 23개를 불러 전환 전 응답 해시와 비교했고, 식사 기록 저장·조회·삭제도 확인했습니다(#13).

- [ ] `curl -fsS https://melo.ai.kr/health` 200
- [ ] 로그인(카카오 또는 Apple) → 홈 진입. 토큰 갱신(`/commonAuth/refresh`)이 되는지
- [ ] 식사 기록: 메뉴 검색 → 기록 저장 → 같은 날짜 조회에 보임 → 삭제
- [ ] 홈: 월간 캘린더(섭취·운동·체중·물), 30일 분석, 체중·물 기록
- [ ] 채팅: 대화 1회 → 채팅 기록 목록에 보임
- [ ] 새 행의 id가 이어지는지: `psql "$PGURL" -At -c 'SELECT last_value, is_called FROM meal_id_seq'`의 `last_value`가 `checksums-local.txt`의 `meal_id_seq` 값보다 크다. 위에서 기록한 식사를 지웠어도 시퀀스는 되돌아가지 않으므로 `max(id)`가 아니라 시퀀스를 본다(기존 끼니에 메뉴만 더했으면 `meal` 행이 생기지 않으니 `meal_menu_id_seq`를 본다)
- [ ] `pm2 logs main`에 DB 오류 없음

하나라도 실패하면 바로 "되돌리기 A"로 갑니다.

### 8. 점검 끝 [승인]

- GitHub 변수 `DEPLOY_ENABLED=true`. 다음 배포부터는 새 릴리스도 같은 `shared/.env`(PostgreSQL)를 읽습니다.
- 정리: EC2 `/tmp/melo-cutover*.sql.gz`·`/tmp/pg-restore.log` 삭제, 노트북 덤프 두 개와 로컬 DB `melo_dev_cutover`(MySQL·PostgreSQL) 삭제, 로컬 MySQL binlog 비우기(리허설 6번 정리와 같은 명령). `checksums-*.txt`·`verify-cutover.json`(집계만)은 되돌리기 A의 기준이므로 관찰 기간 동안 남깁니다.

### 예상 점검 시간

리허설 측정값(노트북 단계)과 추정값(네트워크·RDS 단계)을 더한 값입니다. **공지는 1시간**으로 합니다.

| 단계 | 시간 | 근거 |
|---|---|---|
| 2. 쓰기 중단 | 2분 | |
| 3. 스냅샷 시작 + `mysqldump` + 노트북으로 복사(159MB) | 5~10분 | 추정. 리허설 덤프는 메인 세션이 받았으니 그 시간을 적어 두면 바꾼다 |
| 4. 복원·baseline·이전·검증 | 약 4.5분 | 리허설 86 + 5 + 100 + 69초 |
| 5. `pg_dump`·체크섬 → EC2로 복사(162MB) → RDS 적재 → RDS 체크섬 → diff | 7~15분 | 로컬 20초 + 복사·적재·체크섬 추정(로컬 적재 30초, 체크섬 15초에 네트워크·RDS 성능을 더함) |
| 6. `.env` 교체·`prod-migrate-show`·재시작 | 3분 | |
| 7. 확인 목록 | 10분 | |
| 합계 | **약 30~45분** | |

이전·검증 시간은 데이터 양에 거의 비례합니다(대부분 `restaurant_*` 테이블). 전환 직전 덤프가 리허설보다 크게 늘었으면 비율대로 늘려 잡습니다.

## 되돌리기

### 점검 중 중단(6단계 전)

MySQL은 바뀌지 않았으므로 `pm2 start main`(또는 `pm2 restart main`)과 `DEPLOY_ENABLED=true`로 끝납니다. RDS PostgreSQL의 새 DB는 원인을 고친 뒤 `DROP DATABASE melo; CREATE DATABASE …`로 다시 만듭니다.

### A. 확인 단계 중(재시작 뒤 약 10분 안)

1. `pm2 stop main`
2. PostgreSQL에 그사이 쓰인 것을 확인합니다. 5단계와 같은 체크섬을 다시 만들어 전환 시점과 비교합니다.

   ```sh
   psql "$PGURL" -X -q -At -v ON_ERROR_STOP=1 -f /tmp/pg-table-checksums.sql > /tmp/checksums-now.txt   # EC2
   diff checksums-local.txt checksums-now.txt                                                        # 노트북
   ```
   바뀐 테이블의 행 수 차이와 시퀀스 증가분이 곧 새로 쓰인 행 수입니다. 새 행은 `id > <checksums-local.txt의 시퀀스 값>`, 수정된 행은 `"updatedAt" >= T1`로 찾습니다.
3. 바뀐 것이 테스터의 확인용 기록뿐이면 버립니다. 실제 사용자 기록이 있으면 그 행을 `psql`로 확인해 MySQL에 손으로 넣습니다(행 값은 터미널에서만 보고 저장소·채팅에 남기지 않는다). 양이 많으면 B로 갑니다.
4. `cp -p .env.mysql-backup-<날짜> .env` → `pm2 restart main` → `/health`·로그인 확인 → `DEPLOY_ENABLED=true`.

### B. 관찰 기간 중(역방향 이전)

전환 뒤 며칠이 지나 MySQL로 돌아가야 하면, PostgreSQL의 데이터를 같은 스크립트로 MySQL에 되옮깁니다(리허설에서 MySQL → PostgreSQL → MySQL 왕복 결과가 원본과 `CHECKSUM TABLE` 기준 같음을 확인. 다만 이것은 MySQL에서 온 값만으로 한 시험이라, PostgreSQL 기간에 새로 들어온 값은 아래 4단계의 사전 점검이 따로 막는다).

1. 2단계처럼 쓰기를 멈춥니다(`DEPLOY_ENABLED=false`, `pm2 stop main`).
2. 그사이 PostgreSQL에만 적용한 마이그레이션이 있으면 MySQL 쪽 마이그레이션도 같은 상태여야 합니다(스키마 변경 PR은 두 폴더에 하나씩 만든다). `make prod-migrate-show`로 두 쪽을 확인합니다.
3. EC2에서 덤프 두 개:

   ```sh
   pg_dump "$PGURL" --format=plain --no-owner --no-privileges --no-comments | gzip -1 > /tmp/melo-rollback-pg.sql.gz
   mysqldump -h <MySQL 호스트> -u <계정> -p --no-data --single-transaction --no-tablespaces --set-gtid-purged=OFF <MySQL DB> > /tmp/melo-rollback-schema.sql
   mysqldump -h <MySQL 호스트> -u <계정> -p --no-create-info --single-transaction --no-tablespaces --set-gtid-purged=OFF <MySQL DB> migrations >> /tmp/melo-rollback-schema.sql
   ```
4. 노트북: PostgreSQL 덤프를 로컬 PG `melo_dev_rollback`에, 스키마 덤프를 빈 로컬 MySQL `melo_dev_rollback`에 넣고 반대 방향으로 옮깁니다.

   ```sh
   psql -X -q -h 127.0.0.1 -d postgres -c "CREATE DATABASE melo_dev_rollback ENCODING 'UTF8' TEMPLATE template0"
   gunzip -c melo-rollback-pg.sql.gz | psql -X -q -h 127.0.0.1 -d melo_dev_rollback -v ON_ERROR_STOP=1 --single-transaction > /dev/null
   mysql -h 127.0.0.1 -e 'CREATE DATABASE melo_dev_rollback CHARACTER SET utf8mb4'
   mysql -h 127.0.0.1 melo_dev_rollback < melo-rollback-schema.sql
   make db-transfer TRANSFER_FROM=postgres TRANSFER_MYSQL_DB=melo_dev_rollback TRANSFER_PG_DB=melo_dev_rollback
   make db-transfer-verify TRANSFER_MYSQL_DB=melo_dev_rollback TRANSFER_PG_DB=melo_dev_rollback
   mysqldump -h 127.0.0.1 --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF melo_dev_rollback | gzip -1 > melo-rollback-mysql.sql.gz
   ```

   PostgreSQL을 쓰는 동안 들어온 값은 MySQL에 들어가지 않을 수 있습니다. 문자열이 `citext`(길이 제한 없음), 정수가 `smallint` 이상이고, `citext`는 악센트·전각 문자를 구분하지만 MySQL `utf8mb4_0900_ai_ci` UNIQUE는 같은 값으로 봅니다. 그래서 `make db-transfer`는 두 단계로 막습니다.
   - **사전 점검**: 적재 전에 MySQL 컬럼 한도(varchar 글자 수, text 바이트 수, 정수 범위)를 넘는 행을 모두 세고, 하나라도 있으면 아무것도 넣지 않고 `<테이블>.<컬럼>: N행이 MySQL 한도(…)를 넘음` 목록을 출력하고 멈춥니다.
   - **UNIQUE 충돌**: 적재 중 `ER_DUP_ENTRY`(errno 1062)로 멈추고 `<테이블> 적재 실패`를 출력합니다. 트랜잭션 하나라 로컬 MySQL은 빈 상태로 돌아갑니다.

   둘 다 로컬 PG `melo_dev_rollback`에서 그 행을 찾아(값은 터미널에서만 보고 저장소·채팅에 남기지 않는다) 사용자와 처리 방법을 정합니다(잘라 넣기, 한쪽 값 바꾸기 등). 그 뒤 로컬 PG에서 고치고 빈 MySQL을 다시 만들어 4단계를 반복합니다. RDS PostgreSQL 원본은 고치지 않습니다.
   - 길이 초과 찾기: `SELECT id FROM <테이블> WHERE char_length(<컬럼>::text) > <한도>`
   - `ai_ci` 중복 찾기(예: user.email): `SELECT lower(email) FROM "user" GROUP BY 1 HAVING count(*) > 1`로 대소문자 중복을 찾습니다. 악센트·전각 차이는 로컬 MySQL에 그 컬럼만 넣어 보는 쪽이 정확합니다.
5. RDS MySQL에 **새 데이터베이스**(예: `<MySQL DB>_rollback`)를 만들고 앱 계정에 권한을 준 뒤 적재합니다. 기존 DB는 비교·복구용으로 남깁니다 **[승인]**.

   ```sh
   gunzip -c /tmp/melo-rollback-mysql.sql.gz | mysql -h <MySQL 호스트> -u <계정> -p <MySQL DB>_rollback
   ```
6. `shared/.env`를 `.env.mysql-backup-<날짜>`로 되돌리고 `DB_NAME`만 새 DB로 바꿉니다 → `make prod-migrate-show`(대상 `mysql`) → `pm2 restart main` → 7단계 확인 목록 → `DEPLOY_ENABLED=true`.

걸리는 시간은 전환과 비슷합니다(덤프 → 로컬 이전 → 적재).

## 관찰과 MySQL 삭제

- 전환 뒤 **1주** 동안 오류 로그, RDS PostgreSQL 연결 수·CPU·저장 공간을 봅니다. 이 기간에는 MySQL 인스턴스·`.env.mysql-backup-*`·전환 전 스냅샷을 지우지 않습니다.
- 1주 동안 되돌리지 않았으면 **[승인]**:
  1. RDS MySQL 최종 스냅샷(`melo-mysql-final-<날짜>`)을 만들고 available이 될 때까지 기다립니다.
  2. MySQL 인스턴스를 삭제합니다(공인 IP와 그 보안 그룹 규칙도 함께 없앰). 스냅샷 보존 기간은 사용자가 정합니다.
  3. `shared/.env.mysql-backup-*`를 지웁니다. 노트북의 `checksums-*.txt`·`verify-cutover.json`도 지워도 됩니다.
- MySQL 지원 코드(`DB_TYPE=mysql`, `src/migrations`) 제거는 별도 이슈로 합니다.
