import { DefaultNamingStrategy, Table } from 'typeorm';

// TypeORM 기본 이름 규칙에서 한 가지만 바꾼다(#80 결정 1).
// @OneToOne 관계의 unique 제약 이름은 데코레이터로 지정할 수 없어 TypeORM이 REL_<해시>로 만든다. 실제 MySQL 스키마는
// 마이그레이션이 붙인 이름을 쓰므로, 그 이름을 돌려줘서 migration:generate가 이름 차이를 내지 않고
// PostgreSQL baseline도 같은 이름을 갖게 한다. 새 @OneToOne 관계는 이 표에 없으면 기본 이름(REL_...)을 쓴다.
const RELATION_UNIQUE_NAMES: Record<string, string> = {
  // 1782700000000-AddWaterTracking
  'water_setting(userId)': 'UQ_water_setting_user',
};

export class MeloNamingStrategy extends DefaultNamingStrategy {
  relationConstraintName(
    tableOrName: Table | string,
    columnNames: string[],
    where?: string,
  ): string {
    const tableName = this.getTableName(tableOrName).split('.').pop() ?? '';
    const fixed =
      RELATION_UNIQUE_NAMES[`${tableName}(${columnNames.join(',')})`];
    return (
      fixed ?? super.relationConstraintName(tableOrName, columnNames, where)
    );
  }
}
