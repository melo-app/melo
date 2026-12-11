import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import {
  createDbTestApp,
  createDbTestMenu,
  createDbTestUser,
  DbTestUser,
} from './db-test-app';
import { sql } from './db-test-sql';

// POST /home/recentMenus 정렬을 두 DB에서 같은 결과로 고정한다(#86).
// 정렬: MAX(meal.date) DESC → MAX(meal.updatedAt) DESC → MAX(meal.id) DESC → MAX(meal_menu.id) ASC, LIMIT 10.
// 한 끼니에 함께 기록한 메뉴는 앞의 세 값이 모두 같다. 마지막 기준이 없던 때는 이 동점의 순서와
// LIMIT 10에 드는 메뉴를 DB가 임의로 정해 MySQL·PostgreSQL 결과가 달랐다(#81 리허설).
// 끼니를 저장할 때마다 meal_menu를 지우고 요청의 menu_ids 순서대로 다시 넣으므로, 마지막 기준은 "끼니 안에서 기록한 순서"다.
// 메뉴 id 순서와 기록 순서를 일부러 다르게 두어, menu.id 정렬이었다면 기대값이 달라지게 한다.
describe('최근 메뉴(recentMenus) 동점 정렬', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  // menu[1]~menu[12]: id가 오름차순인 메뉴 12개(이름 '최근-01'~'최근-12'). menu[0]은 쓰지 않는다.
  const menu: number[] = [0];

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
    for (let n = 1; n <= 12; n += 1) {
      menu.push(
        await createDbTestMenu(
          dataSource,
          `최근-${String(n).padStart(2, '0')}`,
          100,
        ),
      );
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  const post = (user: DbTestUser, path: string, body: object) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${user.token}`)
      .send(body)
      .expect(201);

  // numbers: 기록할 메뉴 번호(menu[n])를 끼니에 넣을 순서대로
  const registerMeal = (
    user: DbTestUser,
    date: string,
    time: number,
    numbers: number[],
  ) =>
    post(user, '/home/registerMeal', {
      date,
      time,
      menu_ids: numbers.map((n) => menu[n]),
      menu_quantities: numbers.map(() => 100),
      menu_input_modes: numbers.map(() => 1),
    });

  const recentMenuNames = async (user: DbTestUser): Promise<string[]> => {
    const response = await post(user, '/home/recentMenus', {});
    return response.body.data.map(
      (item: { menu_name: string }) => item.menu_name,
    );
  };

  const names = (numbers: number[]) =>
    numbers.map((n) => `최근-${String(n).padStart(2, '0')}`);

  describe('두 끼니, LIMIT 10이 앞 끼니 묶음 중간을 자르는 경우', () => {
    let user: DbTestUser;

    // 3/10 아침(끼니 A): 3, 1, 4, 2, 12 순서로 기록
    // 3/11 점심(끼니 B): 9, 5, 12, 7, 6, 11, 8, 10 순서로 기록(12는 두 끼니 모두에 있다)
    const mealA = [3, 1, 4, 2, 12];
    const mealB = [9, 5, 12, 7, 6, 11, 8, 10];

    beforeAll(async () => {
      user = await createDbTestUser(dataSource);
      await registerMeal(user, '2026-03-10', 0, mealA);
      await registerMeal(user, '2026-03-11', 1, mealB);
    });

    it('DB의 meal_menu.id는 끼니 안에서 기록한 순서를 따른다', async () => {
      const rows: Array<{ menuId: number | string }> = await dataSource.query(
        sql(
          'SELECT `mm`.`menuId` AS `menuId` FROM `meal_menu` `mm` INNER JOIN `meal` `m` ON `m`.`id` = `mm`.`mealId` WHERE `m`.`userId` = ? AND `m`.`time` = 1 ORDER BY `mm`.`id`',
        ),
        [user.id],
      );
      expect(rows.map((row) => Number(row.menuId))).toEqual(
        mealB.map((n) => menu[n]),
      );
    });

    it('최근 끼니(B) 8개를 기록 순서대로, 이어서 끼니 A에서 앞쪽 2개(3, 1)만 돌려준다', async () => {
      // 손계산
      // - 끼니 B 묶음(MAX(meal.date) = 3/11): 9, 5, 12, 7, 6, 11, 8, 10 — 8개.
      //   12는 끼니 A에도 있지만 MAX(meal.date)·MAX(meal.updatedAt)·MAX(meal.id)가 모두 끼니 B 값이라 B 묶음에 들고,
      //   MAX(meal_menu.id)도 끼니 B의 세 번째 행이므로 세 번째 자리다.
      // - 끼니 A 묶음(3/10): 12를 뺀 3, 1, 4, 2 — 남은 자리는 10 - 8 = 2개라 3, 1까지만 든다.
      // (menu.id DESC였다면 12, 11, 10, 9, 8, 7, 6, 5, 4, 3이 된다.)
      await expect(recentMenuNames(user)).resolves.toEqual(
        names([9, 5, 12, 7, 6, 11, 8, 10, 3, 1]),
      );
    });
  });

  describe('끼니를 다시 저장하면 새 기록 순서를 따른다', () => {
    let user: DbTestUser;

    beforeAll(async () => {
      user = await createDbTestUser(dataSource);
      // 3/12 저녁: 1, 2, 3 순서로 기록한 뒤 같은 끼니를 3, 1, 2 순서로 다시 저장한다.
      await registerMeal(user, '2026-03-12', 2, [1, 2, 3]);
      await registerMeal(user, '2026-03-12', 2, [3, 1, 2]);
    });

    it('기존 meal_menu를 지우고 새 순서로 다시 넣으므로 3, 1, 2 순서가 된다', async () => {
      await expect(recentMenuNames(user)).resolves.toEqual(names([3, 1, 2]));
    });
  });
});
