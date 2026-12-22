import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { WorkoutRecordSetEntity } from '../../src/home/entity/workout-record-set.entity';
import { WorkoutEntity } from '../../src/home/entity/workout.entity';
import {
  createDbTestApp,
  createDbTestMenu,
  createDbTestUser,
  DbTestUser,
} from './db-test-app';
import { sql } from './db-test-sql';

// 하루 운동 한 번에 바꾸기(/home/workout/replace)와 폴더의 삭제된 메뉴 유지를 실제 DB에서 확인한다.
describe('하루 운동 바꾸기 · 폴더의 삭제된 메뉴', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let user: DbTestUser;

  beforeAll(async () => {
    ({ app, dataSource } = await createDbTestApp());
  });

  beforeEach(async () => {
    user = await createDbTestUser(dataSource);
  });

  afterAll(async () => {
    await app?.close();
  });

  const post = (path: string, body: object, by: DbTestUser = user) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${by.token}`)
      .send(body);

  describe('하루 운동 바꾸기', () => {
    const date = '2026-03-10';
    let ids: number[];

    beforeAll(async () => {
      const repository = dataSource.getRepository(WorkoutEntity);
      ids = [];
      for (const name of ['가', '나', '다']) {
        const workout = await repository.save(
          repository.create({ name: `운동-${name}`, workout_type: 'weight' }),
        );
        ids.push(workout.id);
      }
    });

    const item = (workoutId: number, weight = 40) => ({
      workout_id: workoutId,
      workout_duration: 30,
      burned_calories: 100,
      workout_type: 'weight',
      set_list: [
        { set_order: 1, weight, reps: 10 },
        { set_order: 2, weight, reps: 8 },
      ],
    });

    const replace = (list: object[], day = date) =>
      post('/home/workout/replace', { date: day, workout_list: list });

    const records = async (by: DbTestUser = user, day = date) => {
      const response = await post(
        '/home/getWorkoutRecord',
        { date: day },
        by,
      ).expect(201);
      return response.body.data.workout_list as {
        workout_id: number;
        set_list: { weight: number }[];
      }[];
    };

    const seed = async (by: DbTestUser = user, day = date) => {
      for (const id of ids) {
        await post(
          '/home/registerWorkout',
          { ...item(id), date: day },
          by,
        ).expect(201);
      }
    };

    it('보낸 순서와 내용으로 바꾸고, 빠진 운동과 옛 세트는 남기지 않는다', async () => {
      await seed();
      await replace([item(ids[2], 55), item(ids[0])]).expect(201);

      const saved = await records();
      expect(saved.map((record) => record.workout_id)).toEqual([
        ids[2],
        ids[0],
      ]);
      expect(saved[0].set_list.map((set) => set.weight)).toEqual([55, 55]);
    });

    it('다른 날짜와 다른 사용자의 기록은 건드리지 않는다', async () => {
      const other = await createDbTestUser(dataSource);
      await seed();
      await seed(user, '2026-03-11');
      await seed(other);
      await replace([item(ids[1])]).expect(201);

      expect(await records()).toHaveLength(1);
      expect(await records(user, '2026-03-11')).toHaveLength(3);
      expect(await records(other)).toHaveLength(3);
    });

    it('저장 도중 실패하면 원래 기록이 순서까지 그대로 남는다', async () => {
      await seed();
      // 기존 기록을 지우고 첫 운동을 넣은 뒤, 두 번째 운동의 세트를 넣을 때 실패시킨다
      let setInserts = 0;
      const subscriber = {
        listenTo: () => WorkoutRecordSetEntity,
        beforeInsert: () => {
          setInserts += 1;
          if (setInserts === 3) throw new Error('저장 도중 끊김');
        },
      };
      dataSource.subscribers.push(subscriber);
      try {
        await replace([item(ids[2]), item(ids[1]), item(ids[0])]).expect(500);
      } finally {
        dataSource.subscribers.splice(
          dataSource.subscribers.indexOf(subscriber),
          1,
        );
      }

      expect(setInserts).toBe(3);
      const saved = await records();
      expect(saved.map((record) => record.workout_id)).toEqual(ids);
      expect(saved.every((record) => record.set_list.length === 2)).toBe(true);
    });

    it.each([
      ['없는 운동이 섞이면', () => [item(ids[1]), item(99999999)], 404],
      ['같은 운동이 두 번 오면', () => [item(ids[1]), item(ids[1])], 400],
      ['빈 목록이면', () => [], 400],
    ])('%s 거절하고 기록을 남긴다', async (_name, list, status) => {
      await seed();
      await replace(list()).expect(status);
      expect(await records()).toHaveLength(3);
    });
  });

  describe('폴더의 삭제된 메뉴', () => {
    let kept: number;
    let deleted: number;
    let folderId: number;

    const body = (menuIds: number[], folder?: number) => ({
      ...(folder === undefined ? {} : { folder_id: folder }),
      folder_name: '아침',
      menu_ids: menuIds,
      menu_quantities: menuIds.map(() => 100),
      menu_input_modes: menuIds.map(() => 1),
    });

    const detail = async () => {
      const response = await post('/home/folder/detail', {
        folder_id: folderId,
      }).expect(201);
      return response.body.data.menu_list.map(
        (menu: { id: number; is_deleted: number }) => [
          menu.id,
          menu.is_deleted,
        ],
      );
    };

    beforeEach(async () => {
      kept = await createDbTestMenu(dataSource, '남는 음식', 100);
      deleted = await createDbTestMenu(dataSource, '지울 음식', 100);
      const response = await post('/home/folder', body([kept, deleted])).expect(
        201,
      );
      folderId = response.body.data.folder_id;
      await dataSource.query(
        sql('UPDATE `menu` SET `is_deleted` = 1 WHERE `id` = ?'),
        [deleted],
      );
    });

    it('폴더에 삭제됨으로 남고, 그대로 둔 채 수정하거나 직접 뺄 수 있다', async () => {
      expect(await detail()).toEqual([
        [kept, 0],
        [deleted, 1],
      ]);

      await post('/home/folder', body([deleted, kept], folderId)).expect(201);
      expect(await detail()).toEqual([
        [deleted, 1],
        [kept, 0],
      ]);

      await post('/home/folder', body([kept], folderId)).expect(201);
      expect(await detail()).toEqual([[kept, 0]]);
    });

    it('그 폴더에 없던 삭제된 메뉴는 새로 담을 수 없다', async () => {
      await post('/home/folder', body([kept, deleted])).expect(404);
      await post('/home/folder', body([kept], folderId)).expect(201);
      await post('/home/folder', body([kept, deleted], folderId)).expect(404);
    });

    it('다른 사용자는 폴더 id를 알아도 삭제된 메뉴를 담을 수 없다', async () => {
      const other = await createDbTestUser(dataSource);
      await post('/home/folder', body([kept, deleted], folderId), other).expect(
        404,
      );
      expect(await detail()).toHaveLength(2);
    });
  });
});
