import { mapWithConcurrency } from './concurrency.util';

// 기대값은 #40 이동 전 ChatService.mapWithConcurrency로 먼저 통과시킨 값이다(커밋 241785c).
// ChatService는 이제 본문이 같은 이 함수에 위임한다.
describe('mapWithConcurrency', () => {
  it('keeps input order and never runs more than `concurrency` mappers at once', async () => {
    let running = 0;
    let maxRunning = 0;
    const result = await mapWithConcurrency(
      [30, 10, 20, 5],
      2,
      async (delay, index) => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((resolve) => setTimeout(resolve, delay));
        running -= 1;
        return `${index}:${delay}`;
      },
    );

    expect(result).toEqual(['0:30', '1:10', '2:20', '3:5']);
    expect(maxRunning).toBe(2);
  });

  it('treats concurrency below 1 as 1 and returns [] for no items', async () => {
    let maxRunning = 0;
    let running = 0;
    const result = await mapWithConcurrency([1, 2, 3], 0, async (value) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await Promise.resolve();
      running -= 1;
      return value * 2;
    });

    expect(result).toEqual([2, 4, 6]);
    expect(maxRunning).toBe(1);
    await expect(
      mapWithConcurrency([], 3, async (value: number) => value),
    ).resolves.toEqual([]);
  });
});
