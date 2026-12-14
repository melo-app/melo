import { MigrationInterface, QueryRunner } from 'typeorm';

// 채팅 식사 기록·일반 메뉴 매칭이 menu 전체를 읽지 않게 하는 식 인덱스(#98, #95의 AddMenuSearchIndexes와 같은 방식).
// - PostgreSQL에만 있다. MySQL 쿼리·스키마는 바꾸지 않으므로 src/migrations에는 짝이 없다.
// - 식은 src/chat/chat-meal-record-menu-name.util.ts의 buildNormalizedMenuNameSqlExpression('menu')이 만드는 식과
//   같아야 쓰인다. 그 함수를 바꾸면 새 마이그레이션으로 인덱스도 바꾼다(이 파일은 적용된 기록이라 고치지 않는다).
// - 일반 CREATE INDEX라 끝날 때까지 menu 쓰기(INSERT·UPDATE·DELETE)가 기다린다. 읽기는 막지 않는다.
const NORMALIZED_NAME = [
  `REPLACE(LOWER("name"), '(식약처_음식)', '')`,
  `REPLACE(%s, '(식약처_가공)', '')`,
  `REPLACE(%s, '계란', '달걀')`,
  `REPLACE(%s, '후라이', '프라이')`,
  `REPLACE(%s, ' ', '')`,
  `REPLACE(%s, '\t', '')`,
  `REPLACE(%s, '\n', '')`,
].reduce((expression, template) => template.replace('%s', expression));

export class AddMenuNormalizedNameIndexes1797212434864 implements MigrationInterface {
  name = 'AddMenuNormalizedNameIndexes1797212434864';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.limitLockWait(queryRunner);
    // 정확 일치용. hash는 값의 길이 제한이 없다(btree는 약 2,700바이트를 넘는 이름의 저장을 거부한다).
    await queryRunner.query(
      `CREATE INDEX "IDX_menu_normalized_name_hash" ON "menu" USING hash ((${NORMALIZED_NAME}))`,
    );
    // 부분 일치(LIKE '%키워드%')용. pg_trgm 확장은 AddMenuSearchIndexes가 만든다.
    await queryRunner.query(
      `CREATE INDEX "IDX_menu_normalized_name_trgm" ON "menu" USING gin ((${NORMALIZED_NAME}) gin_trgm_ops)`,
    );
    // 식 인덱스의 통계는 ANALYZE 전까지 없어, 그동안 플래너가 행 수를 잘못 짐작한다.
    await queryRunner.query('ANALYZE "menu"');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await this.limitLockWait(queryRunner);
    await queryRunner.query('DROP INDEX "IDX_menu_normalized_name_trgm"');
    await queryRunner.query('DROP INDEX "IDX_menu_normalized_name_hash"');
  }

  // 잠금을 기다리는 동안 뒤에 온 쓰기(down은 읽기까지)도 함께 줄을 서므로, 5초 안에 못 얻으면 실패하고 전부 되돌린다.
  private async limitLockWait(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
  }
}
