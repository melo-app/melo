import { ChatRecommendationCandidateFinder } from './chat-recommendation-candidate-finder';

// 추천 후보 조회·필터(묶음 03, #59에서 ChatService에서 옮김) provider 직접 테스트.
describe('ChatRecommendationCandidateFinder', () => {
  const createMenuRepository = (rows: Array<{ id: number; name: string }>) => {
    const queryBuilder: any = {
      leftJoinAndSelect: jest.fn(() => queryBuilder),
      where: jest.fn(() => queryBuilder),
      andWhere: jest.fn(() => queryBuilder),
      getMany: jest.fn(async () => rows),
    };

    return {
      repository: { createQueryBuilder: jest.fn(() => queryBuilder) },
      queryBuilder,
    };
  };

  it('getMenusByIds는 요청한 id 순서대로 돌려주고 없는 id는 뺀다', async () => {
    const { repository, queryBuilder } = createMenuRepository([
      { id: 3, name: '(식약처_음식) 비빔밥' },
      { id: 1, name: '(식약처_음식) 김치찌개' },
    ]);
    const finder = new ChatRecommendationCandidateFinder(repository as never);

    const menus = await finder.getMenusByIds(7, [1, 404, 3]);

    expect(menus.map((menu) => menu.id)).toEqual([1, 3]);
    expect(queryBuilder.where).toHaveBeenCalledWith(
      'menu.id IN (:...menuIds)',
      { menuIds: [1, 404, 3] },
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'menu.is_deleted = :isDeleted',
      { isDeleted: 0 },
    );
  });

  it('getMenusByIds는 id가 없으면 DB를 읽지 않는다', async () => {
    const { repository } = createMenuRepository([]);
    const finder = new ChatRecommendationCandidateFinder(repository as never);

    await expect(finder.getMenusByIds(7, [])).resolves.toEqual([]);
    expect(repository.createQueryBuilder).not.toHaveBeenCalled();
  });
});
