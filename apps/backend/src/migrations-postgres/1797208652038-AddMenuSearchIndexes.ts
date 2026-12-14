import { MigrationInterface, QueryRunner } from 'typeorm';

// 메뉴 검색(/home/search·searchBrand·searchInBrand)이 menu 전체를 읽지 않게 하는 식 인덱스(#95).
// - PostgreSQL에만 있다. MySQL 검색 쿼리·스키마는 바꾸지 않으므로 src/migrations에는 짝이 없다.
// - 인덱스 식은 src/config/db-dialect.ts의 containsIgnoreCase(CAST(col AS text))·startsWithIgnoreCase·equalsIgnoreCase·
//   inIgnoreCase(LOWER(CAST(col AS text)))가 만드는 식과 같아야 쓰인다. 한쪽을 바꾸면 다른 쪽도 바꾼다.
// - 식 인덱스는 엔티티에 선언할 수 없고, TypeORM은 식 인덱스를 스키마 비교에서 읽지 않는다
//   (migration:generate가 지우려 하지 않는다).
// - 일반 CREATE INDEX라 끝날 때까지 menu 쓰기(INSERT·UPDATE·DELETE)가 기다린다. 읽기와 menu를 참조하는 FK 검사는 막지 않는다.

// 부분 일치(LIKE '%키워드%')용. citext의 LIKE는 전용 연산자라 trigram 인덱스를 쓰지 못해 text로 바꾼 식에 건다.
const TRIGRAM_COLUMNS = [
  'name',
  'search_name',
  'canonical_name',
  'brand',
  'category',
];
// 정확 일치·접두 일치(LIKE '키워드(%')용. text_pattern_ops라야 DB 로케일과 상관없이 접두 LIKE에 쓰인다.
const LOWER_COLUMNS = ['name', 'brand'];

export class AddMenuSearchIndexes1797208652038 implements MigrationInterface {
  name = 'AddMenuSearchIndexes1797208652038';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.limitLockWait(queryRunner);
    // PostgreSQL 13부터 trusted 확장이라 DB에 CREATE 권한이 있는 계정이면 설치할 수 있다(citext와 같음).
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    for (const column of TRIGRAM_COLUMNS) {
      await queryRunner.query(
        `CREATE INDEX "IDX_menu_${column}_trgm" ON "menu" USING gin ((CAST("${column}" AS text)) gin_trgm_ops)`,
      );
    }
    for (const column of LOWER_COLUMNS) {
      await queryRunner.query(
        `CREATE INDEX "IDX_menu_${column}_lower" ON "menu" (LOWER(CAST("${column}" AS text)) text_pattern_ops)`,
      );
    }
    // 식 인덱스의 통계는 ANALYZE 전까지 없어, 그동안 플래너가 행 수를 잘못 짐작한다.
    await queryRunner.query('ANALYZE "menu"');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await this.limitLockWait(queryRunner);
    for (const column of [...LOWER_COLUMNS].reverse()) {
      await queryRunner.query(`DROP INDEX "IDX_menu_${column}_lower"`);
    }
    for (const column of [...TRIGRAM_COLUMNS].reverse()) {
      await queryRunner.query(`DROP INDEX "IDX_menu_${column}_trgm"`);
    }
    // pg_trgm 확장은 지우지 않는다(같은 DB의 다른 객체가 쓸 수 있다).
  }

  // 잠금을 기다리는 동안 뒤에 온 쓰기(down은 읽기까지)도 함께 줄을 서므로, 5초 안에 못 얻으면 실패하고 전부 되돌린다.
  private async limitLockWait(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
  }
}
