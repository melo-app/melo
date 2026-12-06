import { BadRequestException } from '@nestjs/common';
import { ChatUserRecordReader } from './chat-user-record-reader';

// 앞의 6건은 chat.service.spec.ts에서 사용자 기록 조회를 직접 검사하던 테스트를 provider로 옮긴 것이다(#48). 입력·기대값은 그대로다.
// 마지막 'requires a saved user profile'은 이번에 새로 더했다.
// 저장소는 테스트마다 필요한 메서드만 가진 객체를 필드에 넣는다(DB 없음).
const createReader = (): any =>
  new ChatUserRecordReader(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

describe('ChatUserRecordReader', () => {
  it('calculates recorded nutrition from saved weight regardless of input mode', () => {
    const reader = createReader();
    const menu = {
      weight: 200,
      calories: 400,
      carbs: 50,
      protein: 20,
      fat: 10,
      sugars: 8,
      dietary_fiber: 6,
      sodium: 500,
    };

    expect(reader.calculateRecordedMenuNutrition(menu, 100)).toEqual({
      calories: 200,
      carbs: 25,
      protein: 10,
      fat: 5,
      sugars: 4,
      dietary_fiber: 3,
      sodium: 250,
    });
    expect(reader.calculateRecordedMenuNutrition(menu, 2)).toEqual({
      calories: 4,
      carbs: 0.5,
      protein: 0.2,
      fat: 0.1,
      sugars: 0.1,
      dietary_fiber: 0.1,
      sodium: 5,
    });
  });

  it('calculates the daily snapshot from stored weight instead of raw quantity', async () => {
    const reader = createReader();
    reader.mealRepository = {
      find: jest.fn().mockResolvedValue([
        {
          mealMenus: [
            {
              quantity: 150,
              menu_input_mode: 0,
              menu: {
                name: '테스트 메뉴',
                weight: 100,
                calories: 80,
                carbs: 20,
                protein: 10,
                fat: 4,
              },
            },
          ],
        },
      ]),
    };

    const snapshot = await reader.getDailyMealSnapshot(9, new Date());

    expect(snapshot.nutrition).toEqual({
      calories: 120,
      carbs: 30,
      protein: 15,
      fat: 6,
    });
  });

  it('uses today and the previous two calendar days for record context', () => {
    const reader = createReader();
    const referenceDate = new Date(2026, 7, 24, 12, 30, 0);

    const range = reader.getRecentRecordDateRange(referenceDate);

    expect(reader.formatLocalDate(range.start)).toBe('2026-08-22');
    expect(reader.formatLocalDate(range.end)).toBe('2026-08-24');
    expect(range.start.getHours()).toBe(0);
    expect(range.end.getHours()).toBe(23);
  });

  it('uses today and the previous six calendar days for weight context', () => {
    const reader = createReader();
    const referenceDate = new Date(2026, 7, 24, 12, 30, 0);

    const range = reader.getRecentRecordDateRange(referenceDate, 7);

    expect(reader.formatLocalDate(range.start)).toBe('2026-08-18');
    expect(reader.formatLocalDate(range.end)).toBe('2026-08-24');
  });

  it('estimates calories burned from steps using the current weight', () => {
    const reader = createReader();

    expect(reader.estimateStepBurnedCalories(9099, 64.2)).toBe(292.1);
    expect(reader.estimateStepBurnedCalories(0, 64.2)).toBe(0);
    expect(reader.estimateStepBurnedCalories(9099, 0)).toBe(0);
  });

  it('loads water intake for the requested chat context period', async () => {
    const reader = createReader();
    const rangeSpy = jest
      .spyOn(reader, 'getRecentRecordDateRange')
      .mockReturnValue({
        start: new Date(2026, 8, 16, 0, 0, 0),
        end: new Date(2026, 8, 22, 23, 59, 59),
      });
    reader.waterIntakeRepository = {
      find: jest.fn().mockResolvedValue([
        { id: 1, date: '2026-09-21', amountMl: 1500 },
        { id: 2, date: '2026-09-22', amountMl: 1800 },
      ]),
    };

    const records = await reader.getRecentWaterIntakeContext(51, 7);

    expect(rangeSpy).toHaveBeenCalledWith(expect.any(Date), 7);
    expect(records).toEqual([
      { date: '2026-09-21', amount_ml: 1500 },
      { date: '2026-09-22', amount_ml: 1800 },
    ]);
  });

  it('requires a saved user profile', async () => {
    const reader = createReader();
    reader.userInfoRepository = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    await expect(reader.getRequiredUserInfo(7)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(reader.userInfoRepository.findOne).toHaveBeenCalledWith({
      where: { user: { id: 7 } },
      relations: { user: true },
    });
  });
});
