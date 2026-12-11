-- PostgreSQL 두 DB(로컬 이전 결과 ↔ 운영 RDS에 적재한 결과)가 같은지 보는 테이블별 행 수·체크섬(#81).
-- psql만 있으면 돈다(운영 EC2에서는 Node 스크립트를 돌리지 않는다). 무거운 계산은 DB 서버가 한다.
--
--   psql -X -q -At -v ON_ERROR_STOP=1 -h <호스트> -d <DB> -f pg-table-checksums.sql > checksums.txt
--   diff 로컬.txt 운영.txt   # 출력이 같으면 두 DB의 모든 테이블 행·시퀀스가 같다
--
-- 출력: "table|<테이블>|<행 수>|<md5>" 줄과 "sequence|<시퀀스>|<last_value>|<is_called>" 줄. 행 값은 출력하지 않는다.
-- 체크섬: 행마다 md5(행 텍스트)를 만들고 그 md5들을 COLLATE "C"(바이트 순서)로 정렬해 이어 붙인 md5. DB 기본
-- 콜레이션(로컬 C.UTF-8, 운영 ICU 등)과 상관없이 두 서버에서 같은 순서가 된다. 행 텍스트 형식에 영향을 주는 설정은 아래에서 고정한다(PG 12 이상에서 같은 출력).
SET extra_float_digits = 1;
SET DateStyle = 'ISO, YMD';
SET IntervalStyle = 'postgres';
SET TimeZone = 'UTC';
SET bytea_output = 'hex';

SELECT format(
  'SELECT %L || ''|'' || %L || ''|'' || count(*) || ''|'' || md5(coalesce(string_agg(h, '''' ORDER BY h COLLATE "C"), '''')) FROM (SELECT md5(t::text) AS h FROM %I.%I t) s',
  'table', c.relname, n.nspname, c.relname)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r'
ORDER BY c.relname
\gexec

SELECT format(
  'SELECT %L || ''|'' || %L || ''|'' || last_value || ''|'' || is_called FROM %I.%I',
  'sequence', c.relname, n.nspname, c.relname)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'S'
ORDER BY c.relname
\gexec
