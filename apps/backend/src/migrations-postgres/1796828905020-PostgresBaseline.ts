import { MigrationInterface, QueryRunner } from 'typeorm';

// PostgreSQL 주 DB의 시작 스키마(#80). MySQL 마이그레이션 45개(src/migrations)를 모두 적용한 스키마와 같은 테이블·컬럼·
// 인덱스·FK 이름을 만든다. DB_TYPE=postgres 일 때 TypeORM이 엔티티로 만든 결과이고, 컬럼 타입 대응은
// src/config/db-column-types.ts, 근거는 이슈 #80 "## 결정"이다. 기록 테이블은 migrations_postgres.
// - MySQL에만 있고 엔티티가 없는 옛 테이블 profile_inquiry(코드가 쓰지 않음)는 만들지 않는다.
// - authority·sign_with 시드는 MySQL처럼 마이그레이션에 넣지 않는다(apps/backend/CLAUDE.md "데이터·스키마 메모").
// - 이 뒤로 스키마를 바꾸면 MySQL(src/migrations)과 PostgreSQL(이 폴더) 마이그레이션을 함께 만든다.
export class PostgresBaseline1796828905020 implements MigrationInterface {
  name = 'PostgresBaseline1796828905020';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 대소문자를 구분하지 않는 문자열 타입(MySQL utf8mb4_0900_ai_ci와 같은 비교). PostgreSQL 기본 확장이고
    // PostgreSQL 13부터 trusted라 DB에 CREATE 권한이 있는 계정이면 설치할 수 있다(RDS 포함).
    await queryRunner.query(`
            CREATE EXTENSION IF NOT EXISTS citext
        `);
    await queryRunner.query(`
            CREATE TABLE "restaurant_menu" (
                "id" SERIAL NOT NULL,
                "restaurant_id" integer NOT NULL,
                "name" citext NOT NULL,
                "menu_category" citext,
                "unit" smallint NOT NULL,
                "weight" numeric(12, 3),
                "unit_quantity" citext NOT NULL,
                "calories" numeric(12, 3) NOT NULL,
                "carbs" numeric(12, 3),
                "sugars" numeric(12, 3),
                "sugar_alcohol" numeric(12, 3),
                "dietary_fiber" numeric(12, 3),
                "protein" numeric(12, 3),
                "fat" numeric(12, 3),
                "sat_fat" numeric(12, 3),
                "trans_fat" numeric(12, 3),
                "unsat_fat" numeric(12, 3),
                "sodium" numeric(12, 3),
                "caffeine" numeric(12, 3),
                "potassium" numeric(12, 3),
                "cholesterol" numeric(12, 3),
                "alcohol" numeric(12, 3),
                "source_key" citext NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_5a6420c3086d9d50d001cc01713" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_restaurant_menu_source_key" ON "restaurant_menu" ("source_key")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_restaurant_menu_category" ON "restaurant_menu" ("menu_category")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_restaurant_menu_restaurant" ON "restaurant_menu" ("restaurant_id")
        `);
    await queryRunner.query(`
            CREATE TABLE "restaurant" (
                "id" SERIAL NOT NULL,
                "name" citext NOT NULL,
                "normalized_name" citext NOT NULL,
                "category" citext,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_649e250d8b8165cb406d99aa30f" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_restaurant_normalized_name" ON "restaurant" ("normalized_name")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_restaurant_name" ON "restaurant" ("name")
        `);
    await queryRunner.query(`
            CREATE TABLE "restaurant_menu_nutrition_estimate" (
                "id" SERIAL NOT NULL,
                "normalized_name" citext NOT NULL,
                "sample_name" citext NOT NULL,
                "source" citext NOT NULL,
                "calories" numeric(12, 3),
                "carbs" numeric(12, 3),
                "protein" numeric(12, 3),
                "fat" numeric(12, 3),
                "sugars" numeric(12, 3),
                "sat_fat" numeric(12, 3),
                "unit" smallint NOT NULL DEFAULT '0',
                "weight" numeric(12, 3),
                "unit_quantity" citext NOT NULL,
                "confidence" numeric(4, 3),
                "estimate_path" citext,
                "rag_confidence" numeric(4, 3),
                "model" citext,
                "prompt_version" citext,
                "reference_menus" jsonb,
                "input_tokens" integer,
                "output_tokens" integer,
                "estimated_at" TIMESTAMP(6) NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_21d4666cbcafa64c7d01f2d4497" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_restaurant_menu_nutrition_estimate_name" ON "restaurant_menu_nutrition_estimate" ("normalized_name")
        `);
    await queryRunner.query(`
            CREATE TABLE "restaurant_menu_classification" (
                "id" SERIAL NOT NULL,
                "menu_key" citext NOT NULL,
                "scope" citext NOT NULL,
                "menu_name" citext NOT NULL,
                "portion" citext NOT NULL,
                "restaurant_side" citext NOT NULL,
                "brand_key" citext,
                "brand_menu_category" citext,
                "sample_name" citext NOT NULL,
                "restaurant_category" citext,
                "status" citext NOT NULL,
                "menu_class" citext,
                "menu_type" citext,
                "protein_score" smallint,
                "balance_score" smallint,
                "lightness_score" smallint,
                "tag_basis" citext,
                "low_confidence" boolean,
                "tag_rule" citext,
                "model" citext,
                "prompt_version" citext NOT NULL,
                "input_tokens" integer,
                "output_tokens" integer,
                "error" citext,
                "classified_at" TIMESTAMP(6) NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_64d2c7d3eae90acbd950deea0ed" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_restaurant_menu_classification_key" ON "restaurant_menu_classification" ("menu_key")
        `);
    await queryRunner.query(`
            CREATE TABLE "restaurant_branch" (
                "id" SERIAL NOT NULL,
                "kakao_place_id" citext NOT NULL,
                "restaurant_id" integer,
                "place_name" citext NOT NULL,
                "address" citext,
                "kakao_category" citext,
                "match_source" citext,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_4f781e50056a593edf84f340542" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_restaurant_branch_kakao_place_id" ON "restaurant_branch" ("kakao_place_id")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_restaurant_branch_restaurant" ON "restaurant_branch" ("restaurant_id")
        `);
    await queryRunner.query(`
            CREATE TABLE "restaurant_branch_menu" (
                "id" SERIAL NOT NULL,
                "branch_id" integer NOT NULL,
                "sort_order" smallint NOT NULL,
                "name" citext NOT NULL,
                "photo_url" citext,
                CONSTRAINT "PK_37e6d7350778ba5931324306719" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_restaurant_branch_menu_branch_order" ON "restaurant_branch_menu" ("branch_id", "sort_order")
        `);
    await queryRunner.query(`
            CREATE TABLE "sign_with" (
                "platform" citext NOT NULL,
                CONSTRAINT "PK_e14809b1c9bd675a6f622794caf" PRIMARY KEY ("platform")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "kakao_key" (
                "id" SERIAL NOT NULL,
                "kakaoId" citext NOT NULL,
                "userId" integer NOT NULL,
                CONSTRAINT "UQ_a8f1a17b3e173a59f848dd4f20a" UNIQUE ("kakaoId"),
                CONSTRAINT "REL_caaf7025e7a1ed8b92d648f51f" UNIQUE ("userId"),
                CONSTRAINT "PK_dc4cb46fa3fb51c085e6c881f13" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "apple_key" (
                "id" SERIAL NOT NULL,
                "appleid" citext NOT NULL,
                "appleRefreshToken" citext NOT NULL,
                "userId" integer NOT NULL,
                CONSTRAINT "UQ_8d634f3829322974f3560ac36d8" UNIQUE ("appleid"),
                CONSTRAINT "UQ_5cd585fa38300f3938f62b5d9f3" UNIQUE ("appleRefreshToken"),
                CONSTRAINT "REL_880bb8b0c26d959702cd31176d" UNIQUE ("userId"),
                CONSTRAINT "PK_7981624141c7c3a54217c64d39d" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "authority" (
                "role" citext NOT NULL,
                CONSTRAINT "PK_54704aed4690ca62b1f6cd65b18" PRIMARY KEY ("role")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "refresh_token" (
                "id" SERIAL NOT NULL,
                "token" citext NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "expiresAt" TIMESTAMP(0) NOT NULL,
                "userId" integer,
                CONSTRAINT "UQ_c31d0a2f38e6e99110df62ab0af" UNIQUE ("token"),
                CONSTRAINT "PK_b575dd3c21fb0831013c909e7fe" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_refresh_token_user_id" ON "refresh_token" ("userId")
        `);
    await queryRunner.query(`
            CREATE TABLE "user_info" (
                "id" SERIAL NOT NULL,
                "gender" smallint NOT NULL,
                "birthYear" integer NOT NULL,
                "height" real NOT NULL,
                "weight" real NOT NULL,
                "activity" smallint NOT NULL,
                "goal" smallint NOT NULL,
                "target_weight" real NOT NULL,
                "target_calories" integer NOT NULL,
                "target_ratio" jsonb NOT NULL,
                "subCode" citext,
                "diet_management_status" jsonb,
                "persona_type" integer,
                "eating_out_freq_weekly" integer,
                "job_type" integer,
                "lunch_location" integer,
                "userId" integer NOT NULL,
                CONSTRAINT "REL_3a7fa0c3809d19eaf2fb4f6594" UNIQUE ("userId"),
                CONSTRAINT "PK_273a06d6cdc2085ee1ce7638b24" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "menu_set_menu" (
                "id" SERIAL NOT NULL,
                "quantity" real NOT NULL,
                "menu_input_mode" smallint NOT NULL DEFAULT '0',
                "sort_order" integer NOT NULL DEFAULT '0',
                "menuSetId" integer NOT NULL,
                "menuId" integer NOT NULL,
                CONSTRAINT "PK_68d8c2b14e7d3e44e76c5269f24" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menu_set_menu_menu_id" ON "menu_set_menu" ("menuId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menu_set_menu_set_order" ON "menu_set_menu" ("menuSetId", "sort_order")
        `);
    await queryRunner.query(`
            CREATE TABLE "menu_set" (
                "id" SERIAL NOT NULL,
                "name" citext NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_f2745119da402b356e40ca536e5" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menu_set_user_id_id" ON "menu_set" ("userId", "id")
        `);
    await queryRunner.query(`
            CREATE TABLE "meal_set" (
                "id" SERIAL NOT NULL,
                "sort_order" integer NOT NULL DEFAULT '0',
                "mealId" integer NOT NULL,
                "menuSetId" integer NOT NULL,
                CONSTRAINT "PK_4aaf5a4fcec28e727f21dd20f3f" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_meal_set_set_id" ON "meal_set" ("menuSetId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_meal_set_meal_order" ON "meal_set" ("mealId", "sort_order")
        `);
    await queryRunner.query(`
            CREATE TABLE "meal" (
                "id" SERIAL NOT NULL,
                "date" TIMESTAMP(0) NOT NULL,
                "time" smallint NOT NULL,
                "mealTime" citext,
                "image" citext,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_ada510a5aba19e6bb500f8f7817" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_meal_user_date_time" ON "meal" ("userId", "date", "time")
        `);
    await queryRunner.query(`
            CREATE TABLE "meal_menu" (
                "id" SERIAL NOT NULL,
                "quantity" real NOT NULL,
                "menu_input_mode" smallint NOT NULL DEFAULT '0',
                "mealId" integer NOT NULL,
                "menuId" integer NOT NULL,
                CONSTRAINT "PK_fe9f686f38932c21ec13ecba592" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_meal_menu_menu_id" ON "meal_menu" ("menuId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_meal_menu_meal_id" ON "meal_menu" ("mealId")
        `);
    await queryRunner.query(`
            CREATE TABLE "menu" (
                "id" SERIAL NOT NULL,
                "data_source" smallint NOT NULL,
                "is_deleted" smallint NOT NULL DEFAULT '0',
                "name" citext NOT NULL,
                "search_name" citext,
                "canonical_name" citext,
                "brand" citext,
                "category" citext,
                "unit" smallint NOT NULL,
                "weight" real NOT NULL,
                "unit_quantity" citext NOT NULL,
                "calories" real NOT NULL,
                "carbs" real,
                "sugars" real,
                "sugar_alchol" real,
                "dietary_fiber" real,
                "protein" real,
                "fat" real,
                "sat_fat" real,
                "trans_fat" real,
                "un_sat_fat" real,
                "sodium" real,
                "caffeine" real,
                "potassium" real,
                "cholesterol" real,
                "alcohol" real,
                "userId" integer,
                CONSTRAINT "PK_35b2a8f47d153ff7a41860cceeb" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menu_user_id" ON "menu" ("userId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menu_canonical_name" ON "menu" ("canonical_name")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menu_search_name" ON "menu" ("search_name")
        `);
    await queryRunner.query(`
            CREATE TABLE "weight_steps" (
                "id" SERIAL NOT NULL,
                "date" TIMESTAMP(0) NOT NULL,
                "weight" real,
                "steps" real,
                "userId" integer NOT NULL,
                CONSTRAINT "PK_acc0c622aa996797d43e2a258cf" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_weight_steps_user_date" ON "weight_steps" ("userId", "date")
        `);
    await queryRunner.query(`
            CREATE TABLE "brand_add" (
                "id" SERIAL NOT NULL,
                "brand" citext NOT NULL,
                "userId" integer,
                CONSTRAINT "PK_2787a927c14c753973669633c9f" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_brand_add_user_id" ON "brand_add" ("userId")
        `);
    await queryRunner.query(`
            CREATE TABLE "chat_history" (
                "id" SERIAL NOT NULL,
                "input_text" citext NOT NULL,
                "response_payload" jsonb NOT NULL,
                "meal_record" jsonb,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_cf76a7693b0b075dd86ea05f21d" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_chat_history_user_id" ON "chat_history" ("userId")
        `);
    await queryRunner.query(`
            CREATE TABLE "user_goal" (
                "id" SERIAL NOT NULL,
                "activity" smallint NOT NULL,
                "goal" smallint NOT NULL,
                "target_weight" real NOT NULL,
                "target_calories" integer NOT NULL,
                "target_ratio" jsonb NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_84360b0204dadb8fd1e6823f247" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_user_goal_user_id" ON "user_goal" ("userId")
        `);
    await queryRunner.query(`
            CREATE TABLE "user" (
                "id" SERIAL NOT NULL,
                "nickname" citext NOT NULL,
                "name" citext,
                "email" citext NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "signWithPlatform" citext NOT NULL,
                "authorityRole" citext NOT NULL,
                CONSTRAINT "PK_cace4a159ff9f2512dd42373760" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_user_sign_with_platform" ON "user" ("signWithPlatform")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_user_authority_role" ON "user" ("authorityRole")
        `);
    await queryRunner.query(`
            CREATE TABLE "inquiry" (
                "id" SERIAL NOT NULL,
                "content" citext NOT NULL,
                "app_version" citext,
                "os_name" citext,
                "os_version" citext,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_3e226d0994e8bd24252dd65e1b6" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_inquiry_user_id" ON "inquiry" ("userId")
        `);
    await queryRunner.query(`
            CREATE TABLE "menstrual_cycle" (
                "id" SERIAL NOT NULL,
                "start_date" date NOT NULL,
                "end_date" date NOT NULL,
                "is_end" boolean NOT NULL DEFAULT false,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_6e443e9fc5dd77f7eef62d581d3" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menstrual_cycle_user_start" ON "menstrual_cycle" ("userId", "start_date")
        `);
    await queryRunner.query(`
            CREATE TABLE "menstrual_record" (
                "id" SERIAL NOT NULL,
                "date" date NOT NULL,
                "menstruation_status" citext NOT NULL,
                "flow" citext,
                "symptoms" jsonb,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "cycleId" integer NOT NULL,
                "userId" integer NOT NULL,
                CONSTRAINT "PK_e72c6ecc53c143ad44780f41d1c" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_menstrual_record_cycle_date" ON "menstrual_record" ("cycleId", "date")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_menstrual_record_user_date" ON "menstrual_record" ("userId", "date")
        `);
    await queryRunner.query(`
            CREATE TABLE "workout_record_set" (
                "id" SERIAL NOT NULL,
                "set_order" integer NOT NULL,
                "weight" real NOT NULL,
                "reps" integer NOT NULL,
                "workoutRecordId" integer NOT NULL,
                CONSTRAINT "PK_b8f3c0f6cb82485493d8ce23d42" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_workout_record_set_record_order" ON "workout_record_set" ("workoutRecordId", "set_order")
        `);
    await queryRunner.query(`
            CREATE TABLE "workout_record" (
                "id" SERIAL NOT NULL,
                "date" date NOT NULL,
                "workout_duration" real NOT NULL,
                "burned_calories" real NOT NULL,
                "workout_type" citext NOT NULL,
                "intensity" smallint,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                "workoutId" integer NOT NULL,
                CONSTRAINT "PK_7a9bf86307fb3501e5d8191dfb1" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_workout_record_workout_id" ON "workout_record" ("workoutId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_workout_record_user_date" ON "workout_record" ("userId", "date")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "IDX_workout_record_user_date_workout" ON "workout_record" ("userId", "date", "workoutId")
        `);
    await queryRunner.query(`
            CREATE TABLE "workout" (
                "id" SERIAL NOT NULL,
                "name" citext NOT NULL,
                "image" citext,
                "gif" citext,
                "workout_type" citext NOT NULL,
                "met" real,
                "body_part_major" citext,
                "body_part_minor" text,
                "equipment_category" citext,
                "equipment_detail" citext,
                "equipment_original_detail" citext,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_ea37ec052825688082b19f0d939" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_workout_type_id" ON "workout" ("workout_type", "id")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_workout_name" ON "workout" ("name")
        `);
    await queryRunner.query(`
            CREATE TABLE "water_setting" (
                "id" SERIAL NOT NULL,
                "cup_size_ml" integer NOT NULL DEFAULT '100',
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "UQ_water_setting_user" UNIQUE ("userId"),
                CONSTRAINT "PK_6166928a65730093eb978b86c47" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "water_intake" (
                "id" SERIAL NOT NULL,
                "date" date NOT NULL,
                "amount_ml" integer NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_36219bfb716c2976e272c0ab907" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_water_intake_user_date" ON "water_intake" ("userId", "date")
        `);
    await queryRunner.query(`
            CREATE TABLE "folder_menu" (
                "id" SERIAL NOT NULL,
                "quantity" real NOT NULL,
                "menu_input_mode" smallint NOT NULL DEFAULT '0',
                "sort_order" integer NOT NULL DEFAULT '0',
                "folderId" integer NOT NULL,
                "menuId" integer NOT NULL,
                CONSTRAINT "PK_af493c9c3853f2fae9bdf28327c" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_folder_menu_menu_id" ON "folder_menu" ("menuId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_folder_menu_folder_order" ON "folder_menu" ("folderId", "sort_order")
        `);
    await queryRunner.query(`
            CREATE TABLE "folder" (
                "id" SERIAL NOT NULL,
                "name" citext NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                CONSTRAINT "PK_6278a41a706740c94c02e288df8" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_folder_user_id_id" ON "folder" ("userId", "id")
        `);
    await queryRunner.query(`
            CREATE TABLE "chat_user_memory" (
                "id" SERIAL NOT NULL,
                "userId" integer NOT NULL,
                "profileTraits" citext,
                "lastCompactedAt" TIMESTAMP(0),
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_95642fa5720a9d9417dbbd8f0b9" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_chat_user_memory_user" ON "chat_user_memory" ("userId")
        `);
    await queryRunner.query(`
            CREATE TABLE "chat_conversation_session" (
                "id" SERIAL NOT NULL,
                "userId" integer NOT NULL,
                "firstHistoryId" integer NOT NULL,
                "lastHistoryId" integer NOT NULL,
                "startedAt" TIMESTAMP(0) NOT NULL,
                "lastMessageAt" TIMESTAMP(0) NOT NULL,
                "closedAt" TIMESTAMP(0),
                "messageCount" integer NOT NULL DEFAULT '0',
                "summarizedMessageCount" integer NOT NULL DEFAULT '0',
                "summary" citext,
                "summaryStatus" citext NOT NULL DEFAULT 'PENDING',
                "summaryUpdatedAt" TIMESTAMP(0),
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_fd3db7b177be3a1d04703ddfb62" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "UQ_chat_conversation_session_user_first_history" ON "chat_conversation_session" ("userId", "firstHistoryId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_chat_conversation_session_user_summary_closed" ON "chat_conversation_session" ("userId", "summaryStatus", "closedAt")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_chat_conversation_session_user_last_message" ON "chat_conversation_session" ("userId", "lastMessageAt")
        `);
    await queryRunner.query(`
            CREATE TABLE "subscription_code" (
                "id" SERIAL NOT NULL,
                "code" citext NOT NULL,
                "type" citext NOT NULL DEFAULT 'PROMOTION',
                "status" citext NOT NULL DEFAULT 'ACTIVE',
                "max_uses" integer NOT NULL DEFAULT '1',
                "used_count" integer NOT NULL DEFAULT '0',
                "starts_at" TIMESTAMP(0),
                "expires_at" TIMESTAMP(0),
                "benefit_days" integer NOT NULL DEFAULT '30',
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                CONSTRAINT "PK_08b8245d13d445e3c6077f98247" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "IDX_subscription_code_code" ON "subscription_code" ("code")
        `);
    await queryRunner.query(`
            CREATE TABLE "user_subscription" (
                "id" SERIAL NOT NULL,
                "status" citext NOT NULL DEFAULT 'ACTIVE',
                "starts_at" TIMESTAMP(0) NOT NULL,
                "expires_at" TIMESTAMP(0) NOT NULL,
                "createdAt" TIMESTAMP(6) NOT NULL DEFAULT now(),
                "userId" integer NOT NULL,
                "subscriptionCodeId" integer NOT NULL,
                CONSTRAINT "PK_ec4e57f4138e339fb111948a16f" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_user_subscription_code_id" ON "user_subscription" ("subscriptionCodeId")
        `);
    await queryRunner.query(`
            CREATE INDEX "IDX_user_subscription_user_status_expires" ON "user_subscription" ("userId", "status", "expires_at")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "IDX_user_subscription_user_code" ON "user_subscription" ("userId", "subscriptionCodeId")
        `);
    await queryRunner.query(`
            ALTER TABLE "restaurant_menu"
            ADD CONSTRAINT "FK_restaurant_menu_restaurant" FOREIGN KEY ("restaurant_id") REFERENCES "restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "restaurant_branch"
            ADD CONSTRAINT "FK_restaurant_branch_restaurant" FOREIGN KEY ("restaurant_id") REFERENCES "restaurant"("id") ON DELETE
            SET NULL ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "restaurant_branch_menu"
            ADD CONSTRAINT "FK_restaurant_branch_menu_branch" FOREIGN KEY ("branch_id") REFERENCES "restaurant_branch"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "kakao_key"
            ADD CONSTRAINT "FK_caaf7025e7a1ed8b92d648f51f9" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "apple_key"
            ADD CONSTRAINT "FK_880bb8b0c26d959702cd31176db" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "refresh_token"
            ADD CONSTRAINT "FK_8e913e288156c133999341156ad" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "user_info"
            ADD CONSTRAINT "FK_3a7fa0c3809d19eaf2fb4f65949" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menu_set_menu"
            ADD CONSTRAINT "FK_menu_set_menu_set" FOREIGN KEY ("menuSetId") REFERENCES "menu_set"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menu_set_menu"
            ADD CONSTRAINT "FK_menu_set_menu_menu" FOREIGN KEY ("menuId") REFERENCES "menu"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menu_set"
            ADD CONSTRAINT "FK_menu_set_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_set"
            ADD CONSTRAINT "FK_meal_set_meal" FOREIGN KEY ("mealId") REFERENCES "meal"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_set"
            ADD CONSTRAINT "FK_meal_set_menu_set" FOREIGN KEY ("menuSetId") REFERENCES "menu_set"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "meal"
            ADD CONSTRAINT "FK_419ad998c5e3b37a7cce0f872f5" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_menu"
            ADD CONSTRAINT "FK_8420b97b45213264fea278e86b6" FOREIGN KEY ("mealId") REFERENCES "meal"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_menu"
            ADD CONSTRAINT "FK_8429b3b6302ab4b368205fcb3d8" FOREIGN KEY ("menuId") REFERENCES "menu"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menu"
            ADD CONSTRAINT "FK_4567d47472c13f6d5145c0443a2" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "weight_steps"
            ADD CONSTRAINT "FK_8d10811638d6d482e6dbbc2ac69" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "brand_add"
            ADD CONSTRAINT "FK_c1b1cf569f7e6b7c1d8e850aab4" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "chat_history"
            ADD CONSTRAINT "FK_6bac64204c7b416f465e17957ed" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "user_goal"
            ADD CONSTRAINT "FK_7c3b2323b52a353a984754e5c41" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "user"
            ADD CONSTRAINT "FK_4f4a2f96c15ab6d200dbdf1e7f6" FOREIGN KEY ("signWithPlatform") REFERENCES "sign_with"("platform") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "user"
            ADD CONSTRAINT "FK_26e70e189a08c6cb4cd0afbb6bb" FOREIGN KEY ("authorityRole") REFERENCES "authority"("role") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "inquiry"
            ADD CONSTRAINT "FK_7806c6fea3e0ff475bb422ba0c0" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menstrual_cycle"
            ADD CONSTRAINT "FK_menstrual_cycle_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menstrual_record"
            ADD CONSTRAINT "FK_menstrual_record_cycle" FOREIGN KEY ("cycleId") REFERENCES "menstrual_cycle"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "menstrual_record"
            ADD CONSTRAINT "FK_menstrual_record_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "workout_record_set"
            ADD CONSTRAINT "FK_workout_record_set_record" FOREIGN KEY ("workoutRecordId") REFERENCES "workout_record"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "workout_record"
            ADD CONSTRAINT "FK_workout_record_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "workout_record"
            ADD CONSTRAINT "FK_workout_record_workout" FOREIGN KEY ("workoutId") REFERENCES "workout"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "water_setting"
            ADD CONSTRAINT "FK_water_setting_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "water_intake"
            ADD CONSTRAINT "FK_water_intake_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "folder_menu"
            ADD CONSTRAINT "FK_folder_menu_folder" FOREIGN KEY ("folderId") REFERENCES "folder"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "folder_menu"
            ADD CONSTRAINT "FK_folder_menu_menu" FOREIGN KEY ("menuId") REFERENCES "menu"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "folder"
            ADD CONSTRAINT "FK_folder_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "chat_user_memory"
            ADD CONSTRAINT "FK_chat_user_memory_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "chat_conversation_session"
            ADD CONSTRAINT "FK_chat_conversation_session_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "user_subscription"
            ADD CONSTRAINT "FK_user_subscription_user" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    await queryRunner.query(`
            ALTER TABLE "user_subscription"
            ADD CONSTRAINT "FK_user_subscription_code" FOREIGN KEY ("subscriptionCodeId") REFERENCES "subscription_code"("id") ON DELETE RESTRICT ON UPDATE CASCADE
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "user_subscription" DROP CONSTRAINT "FK_user_subscription_code"
        `);
    await queryRunner.query(`
            ALTER TABLE "user_subscription" DROP CONSTRAINT "FK_user_subscription_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "chat_conversation_session" DROP CONSTRAINT "FK_chat_conversation_session_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "chat_user_memory" DROP CONSTRAINT "FK_chat_user_memory_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "folder" DROP CONSTRAINT "FK_folder_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "folder_menu" DROP CONSTRAINT "FK_folder_menu_menu"
        `);
    await queryRunner.query(`
            ALTER TABLE "folder_menu" DROP CONSTRAINT "FK_folder_menu_folder"
        `);
    await queryRunner.query(`
            ALTER TABLE "water_intake" DROP CONSTRAINT "FK_water_intake_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "water_setting" DROP CONSTRAINT "FK_water_setting_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "workout_record" DROP CONSTRAINT "FK_workout_record_workout"
        `);
    await queryRunner.query(`
            ALTER TABLE "workout_record" DROP CONSTRAINT "FK_workout_record_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "workout_record_set" DROP CONSTRAINT "FK_workout_record_set_record"
        `);
    await queryRunner.query(`
            ALTER TABLE "menstrual_record" DROP CONSTRAINT "FK_menstrual_record_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "menstrual_record" DROP CONSTRAINT "FK_menstrual_record_cycle"
        `);
    await queryRunner.query(`
            ALTER TABLE "menstrual_cycle" DROP CONSTRAINT "FK_menstrual_cycle_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "inquiry" DROP CONSTRAINT "FK_7806c6fea3e0ff475bb422ba0c0"
        `);
    await queryRunner.query(`
            ALTER TABLE "user" DROP CONSTRAINT "FK_26e70e189a08c6cb4cd0afbb6bb"
        `);
    await queryRunner.query(`
            ALTER TABLE "user" DROP CONSTRAINT "FK_4f4a2f96c15ab6d200dbdf1e7f6"
        `);
    await queryRunner.query(`
            ALTER TABLE "user_goal" DROP CONSTRAINT "FK_7c3b2323b52a353a984754e5c41"
        `);
    await queryRunner.query(`
            ALTER TABLE "chat_history" DROP CONSTRAINT "FK_6bac64204c7b416f465e17957ed"
        `);
    await queryRunner.query(`
            ALTER TABLE "brand_add" DROP CONSTRAINT "FK_c1b1cf569f7e6b7c1d8e850aab4"
        `);
    await queryRunner.query(`
            ALTER TABLE "weight_steps" DROP CONSTRAINT "FK_8d10811638d6d482e6dbbc2ac69"
        `);
    await queryRunner.query(`
            ALTER TABLE "menu" DROP CONSTRAINT "FK_4567d47472c13f6d5145c0443a2"
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_menu" DROP CONSTRAINT "FK_8429b3b6302ab4b368205fcb3d8"
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_menu" DROP CONSTRAINT "FK_8420b97b45213264fea278e86b6"
        `);
    await queryRunner.query(`
            ALTER TABLE "meal" DROP CONSTRAINT "FK_419ad998c5e3b37a7cce0f872f5"
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_set" DROP CONSTRAINT "FK_meal_set_menu_set"
        `);
    await queryRunner.query(`
            ALTER TABLE "meal_set" DROP CONSTRAINT "FK_meal_set_meal"
        `);
    await queryRunner.query(`
            ALTER TABLE "menu_set" DROP CONSTRAINT "FK_menu_set_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "menu_set_menu" DROP CONSTRAINT "FK_menu_set_menu_menu"
        `);
    await queryRunner.query(`
            ALTER TABLE "menu_set_menu" DROP CONSTRAINT "FK_menu_set_menu_set"
        `);
    await queryRunner.query(`
            ALTER TABLE "user_info" DROP CONSTRAINT "FK_3a7fa0c3809d19eaf2fb4f65949"
        `);
    await queryRunner.query(`
            ALTER TABLE "refresh_token" DROP CONSTRAINT "FK_8e913e288156c133999341156ad"
        `);
    await queryRunner.query(`
            ALTER TABLE "apple_key" DROP CONSTRAINT "FK_880bb8b0c26d959702cd31176db"
        `);
    await queryRunner.query(`
            ALTER TABLE "kakao_key" DROP CONSTRAINT "FK_caaf7025e7a1ed8b92d648f51f9"
        `);
    await queryRunner.query(`
            ALTER TABLE "restaurant_branch_menu" DROP CONSTRAINT "FK_restaurant_branch_menu_branch"
        `);
    await queryRunner.query(`
            ALTER TABLE "restaurant_branch" DROP CONSTRAINT "FK_restaurant_branch_restaurant"
        `);
    await queryRunner.query(`
            ALTER TABLE "restaurant_menu" DROP CONSTRAINT "FK_restaurant_menu_restaurant"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_user_subscription_user_code"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_user_subscription_user_status_expires"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_user_subscription_code_id"
        `);
    await queryRunner.query(`
            DROP TABLE "user_subscription"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_subscription_code_code"
        `);
    await queryRunner.query(`
            DROP TABLE "subscription_code"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_chat_conversation_session_user_last_message"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_chat_conversation_session_user_summary_closed"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_chat_conversation_session_user_first_history"
        `);
    await queryRunner.query(`
            DROP TABLE "chat_conversation_session"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_chat_user_memory_user"
        `);
    await queryRunner.query(`
            DROP TABLE "chat_user_memory"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_folder_user_id_id"
        `);
    await queryRunner.query(`
            DROP TABLE "folder"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_folder_menu_folder_order"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_folder_menu_menu_id"
        `);
    await queryRunner.query(`
            DROP TABLE "folder_menu"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_water_intake_user_date"
        `);
    await queryRunner.query(`
            DROP TABLE "water_intake"
        `);
    await queryRunner.query(`
            DROP TABLE "water_setting"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_workout_name"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_workout_type_id"
        `);
    await queryRunner.query(`
            DROP TABLE "workout"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_workout_record_user_date_workout"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_workout_record_user_date"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_workout_record_workout_id"
        `);
    await queryRunner.query(`
            DROP TABLE "workout_record"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_workout_record_set_record_order"
        `);
    await queryRunner.query(`
            DROP TABLE "workout_record_set"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_menstrual_record_user_date"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menstrual_record_cycle_date"
        `);
    await queryRunner.query(`
            DROP TABLE "menstrual_record"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menstrual_cycle_user_start"
        `);
    await queryRunner.query(`
            DROP TABLE "menstrual_cycle"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_inquiry_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "inquiry"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_user_authority_role"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_user_sign_with_platform"
        `);
    await queryRunner.query(`
            DROP TABLE "user"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_user_goal_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "user_goal"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_chat_history_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "chat_history"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_brand_add_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "brand_add"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_weight_steps_user_date"
        `);
    await queryRunner.query(`
            DROP TABLE "weight_steps"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menu_search_name"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menu_canonical_name"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menu_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "menu"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_meal_menu_meal_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_meal_menu_menu_id"
        `);
    await queryRunner.query(`
            DROP TABLE "meal_menu"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_meal_user_date_time"
        `);
    await queryRunner.query(`
            DROP TABLE "meal"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_meal_set_meal_order"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_meal_set_set_id"
        `);
    await queryRunner.query(`
            DROP TABLE "meal_set"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menu_set_user_id_id"
        `);
    await queryRunner.query(`
            DROP TABLE "menu_set"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menu_set_menu_set_order"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_menu_set_menu_menu_id"
        `);
    await queryRunner.query(`
            DROP TABLE "menu_set_menu"
        `);
    await queryRunner.query(`
            DROP TABLE "user_info"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_refresh_token_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "refresh_token"
        `);
    await queryRunner.query(`
            DROP TABLE "authority"
        `);
    await queryRunner.query(`
            DROP TABLE "apple_key"
        `);
    await queryRunner.query(`
            DROP TABLE "kakao_key"
        `);
    await queryRunner.query(`
            DROP TABLE "sign_with"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_restaurant_branch_menu_branch_order"
        `);
    await queryRunner.query(`
            DROP TABLE "restaurant_branch_menu"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_restaurant_branch_restaurant"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_restaurant_branch_kakao_place_id"
        `);
    await queryRunner.query(`
            DROP TABLE "restaurant_branch"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_restaurant_menu_classification_key"
        `);
    await queryRunner.query(`
            DROP TABLE "restaurant_menu_classification"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_restaurant_menu_nutrition_estimate_name"
        `);
    await queryRunner.query(`
            DROP TABLE "restaurant_menu_nutrition_estimate"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_restaurant_name"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_restaurant_normalized_name"
        `);
    await queryRunner.query(`
            DROP TABLE "restaurant"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_restaurant_menu_restaurant"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_restaurant_menu_category"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."UQ_restaurant_menu_source_key"
        `);
    await queryRunner.query(`
            DROP TABLE "restaurant_menu"
        `);
    // citext 확장은 지우지 않는다(같은 DB의 다른 객체가 쓸 수 있다).
  }
}
