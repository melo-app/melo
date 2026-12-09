import {
  EntityMetadata,
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
  ObjectLiteral,
  UpdateEvent,
} from 'typeorm';

// PostgreSQL 연결에만 등록하는 TypeORM subscriber(#80). NestJS로 치면 저장 직전에 값을 고치는 전역 Interceptor 같은 자리다.
//
// MySQL은 정수 컬럼(int·tinyint·smallint)에 12.5 같은 소수가 오면 반올림해 저장하지만(0.5는 0에서 먼 쪽: 2.5 → 3, -2.5 → -3),
// PostgreSQL은 `invalid input syntax for type integer` 오류를 던진다. DTO가 @IsNumber()만 검사하는 정수 필드
// (운동 세트 reps·set_order, 메뉴 unit 등)에 소수가 오면 MySQL은 201, PostgreSQL은 500이 된다.
// 저장(insert·update, 쿼리 빌더 포함) 직전에 MySQL과 같은 규칙으로 반올림해 두 DB의 결과를 맞춘다.
// MySQL 연결에는 등록하지 않으므로 MySQL 동작은 그대로다(typeorm.config.ts buildMainDbConnectionOptions).

const INTEGER_COLUMN_TYPES = new Set<string>([
  'int',
  'int2',
  'int4',
  'int8',
  'integer',
  'smallint',
  'tinyint',
  'bigint',
]);

/** MySQL이 정수 컬럼에 소수를 넣을 때와 같은 반올림(0.5는 0에서 먼 쪽). */
export function roundHalfAwayFromZero(value: number): number {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return rounded === 0 ? 0 : rounded; // -0 대신 0
}

/** entity(저장할 값 객체)의 정수 컬럼 중 소수인 숫자만 반올림한다. 관계 FK 컬럼과 숫자가 아닌 값(식·FindOperator 등)은 두지 않는다. */
export function roundIntegerColumns(
  metadata: EntityMetadata,
  entity: ObjectLiteral | undefined,
): void {
  if (!entity) return;
  for (const column of metadata.columns) {
    if (column.relationMetadata) continue;
    if (!INTEGER_COLUMN_TYPES.has(String(column.type))) continue;
    const value: unknown = column.getEntityValue(entity);
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      !Number.isInteger(value)
    ) {
      column.setEntityValue(entity, roundHalfAwayFromZero(value));
    }
  }
}

// TypeORM은 subscribers 옵션의 클래스 중 @EventSubscriber()가 붙은 것만 등록한다.
// 데코레이터가 클래스를 전역 목록에 올리지만, 연결은 자기 subscribers 옵션에 적힌 클래스만 고르므로 MySQL 연결에는 붙지 않는다.
@EventSubscriber()
export class PostgresIntegerRoundingSubscriber implements EntitySubscriberInterface {
  beforeInsert(event: InsertEvent<ObjectLiteral>): void {
    roundIntegerColumns(event.metadata, event.entity);
  }

  beforeUpdate(event: UpdateEvent<ObjectLiteral>): void {
    roundIntegerColumns(event.metadata, event.entity);
  }
}
