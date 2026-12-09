import { EntityMetadata } from 'typeorm';
import {
  roundHalfAwayFromZero,
  roundIntegerColumns,
} from './postgres-integer-rounding.subscriber';

describe('PostgreSQL 정수 컬럼 반올림(#80)', () => {
  it('MySQL과 같은 규칙: 0.5는 0에서 먼 쪽으로(로컬 MySQL 8.0에서 확인한 값)', () => {
    expect(
      [12.5, 12.4999, 2.5, -2.5, -0.5, 1.5, 0.4, -0.4].map(
        roundHalfAwayFromZero,
      ),
    ).toEqual([13, 12, 3, -3, -1, 2, 0, 0]);
  });

  it('정수 타입 컬럼의 소수만 바꾸고 실수 컬럼·관계 컬럼·숫자가 아닌 값은 두지 않는다', () => {
    const column = (propertyName: string, type: string, relation = false) => ({
      propertyName,
      type,
      relationMetadata: relation ? {} : undefined,
      getEntityValue: (entity: Record<string, unknown>) => entity[propertyName],
      setEntityValue: (entity: Record<string, unknown>, value: unknown) => {
        entity[propertyName] = value;
      },
    });
    const metadata = {
      columns: [
        column('reps', 'int'),
        column('sort_order', 'smallint'),
        column('unit', 'tinyint'),
        column('weight', 'real'),
        column('workoutRecord', 'int', true),
        column('set_order', 'integer'),
      ],
    } as unknown as EntityMetadata;
    const entity: Record<string, unknown> = {
      reps: 12.5,
      sort_order: -2.5,
      unit: 1,
      weight: 40.5,
      workoutRecord: 3.5,
      set_order: '2.5',
    };

    roundIntegerColumns(metadata, entity);

    expect(entity).toEqual({
      reps: 13,
      sort_order: -3,
      unit: 1,
      weight: 40.5,
      workoutRecord: 3.5,
      set_order: '2.5',
    });
    expect(() => roundIntegerColumns(metadata, undefined)).not.toThrow();
  });
});
