import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRestaurantMenuClassification1784100000000 implements MigrationInterface {
  name = 'AddRestaurantMenuClassification1784100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 식당 메뉴 분류·AI 태그(3hyeonS/menu-ranker#52). 지점 메뉴·브랜드 메뉴와는 FK 없이 menu_key(sha256)로 잇는다.
    await queryRunner.query(`
      CREATE TABLE \`restaurant_menu_classification\` (
        \`id\` int NOT NULL AUTO_INCREMENT,
        \`menu_key\` char(64) NOT NULL,
        \`scope\` varchar(10) NOT NULL,
        \`menu_name\` varchar(255) NOT NULL,
        \`portion\` varchar(10) NOT NULL,
        \`restaurant_side\` varchar(10) NOT NULL,
        \`brand_key\` varchar(255) NULL,
        \`brand_menu_category\` varchar(100) NULL,
        \`sample_name\` varchar(255) NOT NULL,
        \`restaurant_category\` varchar(255) NULL,
        \`status\` varchar(10) NOT NULL,
        \`menu_class\` varchar(20) NULL,
        \`menu_type\` varchar(50) NULL,
        \`protein_score\` tinyint NULL,
        \`balance_score\` tinyint NULL,
        \`lightness_score\` tinyint NULL,
        \`tag_basis\` varchar(10) NULL,
        \`low_confidence\` tinyint NULL,
        \`tag_rule\` varchar(20) NULL,
        \`model\` varchar(100) NULL,
        \`prompt_version\` varchar(50) NOT NULL,
        \`input_tokens\` int NULL,
        \`output_tokens\` int NULL,
        \`error\` varchar(500) NULL,
        \`classified_at\` datetime(6) NOT NULL,
        \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        UNIQUE KEY \`UQ_restaurant_menu_classification_key\` (\`menu_key\`),
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE `restaurant_menu_classification`');
  }
}
