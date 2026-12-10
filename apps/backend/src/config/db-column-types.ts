import * as dotenv from 'dotenv';
import { Index } from 'typeorm';
import type { ColumnType } from 'typeorm';
import { DbType, resolveDbType } from './db-type';

// 엔티티 컬럼 타입을 DB 종류(DB_TYPE)에 맞게 고르는 helper(#80 결정 3·5).
//
// - MySQL에서는 원래 엔티티에 쓰던 옵션을 글자 그대로 돌려준다. 그래서 MySQL 스키마·메타데이터는 바뀌지 않는다
//   (근거: 로컬 MySQL에서 migration:generate 결과가 비어 있음).
// - PostgreSQL에서는 같은 의미의 타입을 돌려준다.
//     datetime(정밀도 0)      → timestamp(0)   밀리초 반올림이 같다. 시간대 없는 타입이라 벽시계 값을 그대로 저장한다
//     datetime(6)·생성/수정 시각 → timestamp(6)
//     tinyint                → smallint
//     float(4바이트)          → real           PostgreSQL의 float는 8바이트(double precision)라 쓰지 않는다
//     json                   → jsonb          MySQL JSON처럼 키를 정렬하고 중복 키를 없앤다
//     varchar·char·text      → citext         MySQL utf8mb4_0900_ai_ci처럼 LIKE·=·IN·unique가 대소문자를 구분하지 않는다.
//                                             citext에는 길이가 없어 length를 넘기지 않는다
//
// 남는 차이(#80 PR 인계, 데이터 이전 #81에서 확인):
//   - citext는 길이 제한이 없다. MySQL에서 길이 초과로 실패하던 값이 PostgreSQL에서는 들어간다(DTO 검증이 1차 방어).
//   - simple-json(workout.body_part_minor)·simple-array는 TypeORM이 text로 고정해 citext가 아니다. LIKE가 대소문자를 구분한다.
//   - 정렬(ORDER BY 문자열)은 DB 로케일을 따라 MySQL 0900_ai_ci와 순서가 다를 수 있다.
//   - ON UPDATE CURRENT_TIMESTAMP가 없다. updatedAt은 TypeORM이 save·update 때 넣으므로 raw UPDATE는 갱신하지 않는다.
//   - TypeORM이 수정 때 넣는 CURRENT_TIMESTAMP는 MySQL에서 초 단위(소수 0), PostgreSQL에서 마이크로초까지 남는다.
//
// 데코레이터는 엔티티 파일을 불러올 때 한 번 평가된다. 그래서 DB_TYPE은 엔티티를 불러오기 전에 정해져 있어야 한다.
// 엔티티가 typeorm.config.ts보다 먼저 불릴 수 있어(그 파일의 dotenv.config()는 import가 끝난 뒤 돈다) 여기서도 .env를 읽는다.
// 이미 있는 환경변수는 덮지 않는다(main.ts는 맨 앞에서 override로 읽고, 날짜 통합 테스트는 DB_TYPE을 먼저 정한다).
// 엔티티를 불러온 뒤 DB_TYPE이 달라졌으면 assertEntityDbType이 DataSource를 만들기 전에 막는다.
dotenv.config();

/** 엔티티 데코레이터가 평가될 때 쓴 DB 종류. */
export const ENTITY_DB_TYPE: DbType = resolveDbType();

const isPostgres = ENTITY_DB_TYPE === 'postgres';

type TypeOptions = { type: ColumnType; length?: number; precision?: number };

/**
 * 직접 값을 넣는 날짜·시각 컬럼(@Column). MySQL datetime(precision) ↔ PostgreSQL timestamp(precision, 기본 0).
 * MySQL에서 precision을 생략한 컬럼은 생략한 채로 둔다(datetime = 정밀도 0).
 */
export function dateTimeType(precision?: 6): TypeOptions {
  if (isPostgres) return { type: 'timestamp', precision: precision ?? 0 };
  return precision === undefined
    ? { type: 'datetime' }
    : { type: 'datetime', precision };
}

/**
 * @CreateDateColumn·@UpdateDateColumn. MySQL은 precision을 생략해도 TypeORM이 datetime(6)·CURRENT_TIMESTAMP(6)로 만든다.
 * PostgreSQL은 timestamp(6)·기본값 now()다(now()는 세션 시간대를 따르므로 연결 시간대를 UTC로 고정한다, typeorm.config.ts).
 */
export function autoDateTimeType(precision?: 6): TypeOptions {
  if (isPostgres) return { type: 'timestamp', precision: 6 };
  return precision === undefined
    ? { type: 'datetime' }
    : { type: 'datetime', precision };
}

export function tinyintType(): TypeOptions {
  return { type: isPostgres ? 'smallint' : 'tinyint' };
}

export function floatType(): TypeOptions {
  return { type: isPostgres ? 'real' : 'float' };
}

export function jsonType(): TypeOptions {
  return { type: isPostgres ? 'jsonb' : 'json' };
}

/** MySQL varchar(length 생략 시 TypeORM 기본 255) ↔ PostgreSQL citext. */
export function varcharType(length?: number): TypeOptions {
  if (isPostgres) return { type: 'citext' };
  return length === undefined
    ? { type: 'varchar' }
    : { type: 'varchar', length };
}

export function charType(length: number): TypeOptions {
  return isPostgres ? { type: 'citext' } : { type: 'char', length };
}

export function textType(): TypeOptions {
  return { type: isPostgres ? 'citext' : 'text' };
}

/**
 * PostgreSQL에서만 만드는 인덱스. MySQL(InnoDB)은 FK 컬럼에 쓸 인덱스가 없으면 FK 이름으로 인덱스를 자동으로 만들지만
 * PostgreSQL은 만들지 않는다. 그 자동 인덱스(조회·조인에 쓰임)를 PostgreSQL에도 두려고 쓴다.
 * MySQL에서는 아무것도 하지 않는다(TypeORM은 FK 이름과 같은 MySQL 인덱스를 스키마 비교에서 빼므로 선언하면 안 된다).
 */
export function postgresOnlyIndex(
  name: string,
  columns: string[],
): ClassDecorator {
  return isPostgres ? Index(name, columns) : () => undefined;
}

/** DataSource를 만들 DB 종류가 엔티티를 평가할 때의 DB 종류와 같은지 확인한다. */
export function assertEntityDbType(dbType: DbType): void {
  if (dbType !== ENTITY_DB_TYPE) {
    throw new Error(
      `엔티티는 DB_TYPE=${ENTITY_DB_TYPE}로 불러왔는데 DataSource는 ${dbType}입니다. DB_TYPE을 엔티티를 불러오기 전에 정하세요(.env를 먼저 읽기)`,
    );
  }
}
