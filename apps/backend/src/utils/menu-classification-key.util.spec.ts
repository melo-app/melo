import {
  brandMenuClassificationKey,
  kakaoMenuClassificationKey,
  kakaoMenuClassificationKeyParts,
  menuPortionOf,
  normalizeBrandName,
  restaurantSideOfBrandCategory,
  restaurantSideOfKakaoCategory,
} from './menu-classification-key.util';

describe('menuPortionOf', () => {
  it.each([
    ['보쌈(2인분)', 'multi'],
    ['보쌈정식(2인이상)', 'multi'],
    ['모둠회 2~3인', 'multi'],
    ['2인세트', 'multi'],
    ['치킨 파티팩', 'multi'],
    ['패밀리 피자', 'multi'],
    ['물냉면(대)', 'large'],
    ['아메리카노 L', 'large'],
    ['짜장면 곱빼기', 'large'],
    ['라지 피자', 'large'],
    ['물냉면', 'regular'],
    ['물냉면(소)', 'regular'],
    ['김치찌개 1인분', 'regular'],
    ['콜라 1.5L', 'regular'],
    ['대패삼겹살', 'regular'],
    ['12인치 피자', 'regular'],
    ['특수부위', 'regular'],
    ['짜장면(특대)', 'large'],
    ['족발(대자)', 'large'],
    ['피자(XL)', 'large'],
    ['짬뽕(大)', 'large'],
    ['짜장면 곱배기', 'large'],
    ['보쌈(1~2인)', 'regular'],
    ['보쌈 1 ~ 2인', 'regular'],
    ['L.A갈비', 'regular'],
    ['L.A 갈비', 'regular'],
  ])('%s → %s', (name, portion) => {
    expect(menuPortionOf(name)).toBe(portion);
  });
});

describe('restaurant side', () => {
  it.each([
    ['음식점 > 카페 > 커피전문점', 'cafe'],
    ['카페 > 커피전문점 > 스타벅스', 'cafe'],
    ['음식점 > 간식 > 제과,베이커리', 'cafe'],
    ['음식점 > 간식 > 떡,한과', 'cafe'],
    ['음식점 > 간식 > 아이스크림 > 배스킨라빈스', 'cafe'],
    ['음식점 > 간식 > 도넛', 'cafe'],
    ['음식점 > 간식 > 초콜릿', 'cafe'],
    ['음식점 > 식품판매 > 아이스크림판매', 'cafe'],
    ['음식점 > 간식 > 닭강정', 'meal'],
    ['음식점 > 간식 > 토스트', 'meal'],
    ['음식점 > 간식', 'meal'],
    ['음식점 > 술집 > 호프,요리주점', 'meal'],
    ['음식점 > 한식 > 냉면', 'meal'],
    [null, 'meal'],
  ])('kakao %s → %s', (category, side) => {
    expect(restaurantSideOfKakaoCategory(category)).toBe(side);
  });

  it('treats 카페·베이커리 brands as cafe side', () => {
    expect(restaurantSideOfBrandCategory('카페')).toBe('cafe');
    expect(restaurantSideOfBrandCategory('베이커리')).toBe('cafe');
    expect(restaurantSideOfBrandCategory('피자')).toBe('meal');
    expect(restaurantSideOfBrandCategory(null)).toBe('meal');
  });
});

describe('classification keys', () => {
  it('keeps 3hyeonS/menu-ranker#41 normalized name and separates portion and side', () => {
    const plain = kakaoMenuClassificationKeyParts('보쌈', '음식점 > 한식');
    const multi = kakaoMenuClassificationKeyParts(
      '보쌈 (2인분)',
      '음식점 > 한식',
    );
    expect(plain).toEqual({
      normalizedName: '보쌈',
      portion: 'regular',
      side: 'meal',
    });
    expect(multi.normalizedName).toBe('보쌈');
    expect(kakaoMenuClassificationKey(multi)).not.toBe(
      kakaoMenuClassificationKey(plain),
    );
    expect(kakaoMenuClassificationKey({ ...plain, side: 'cafe' })).not.toBe(
      kakaoMenuClassificationKey(plain),
    );
    // 같은 이름·등급·쪽이면 원문 표기가 달라도 같은 키다.
    expect(
      kakaoMenuClassificationKey(
        kakaoMenuClassificationKeyParts('보쌈 ', '음식점 > 한식 > 족발,보쌈'),
      ),
    ).toBe(kakaoMenuClassificationKey(plain));
    expect(kakaoMenuClassificationKey(plain)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('builds brand keys from restaurant.normalized_name, menu name and category', () => {
    const key = brandMenuClassificationKey({
      brandKey: normalizeBrandName(' 롯데 리아 '),
      menuName: '한우불고기버거 ',
      menuCategory: '버거메뉴',
    });
    expect(normalizeBrandName(' 롯데 리아 ')).toBe('롯데리아');
    expect(key).toBe(
      brandMenuClassificationKey({
        brandKey: '롯데리아',
        menuName: '한우불고기버거',
        menuCategory: '버거메뉴',
      }),
    );
    expect(
      brandMenuClassificationKey({
        brandKey: '롯데리아',
        menuName: '한우불고기버거',
        menuCategory: null,
      }),
    ).toBe(
      brandMenuClassificationKey({
        brandKey: '롯데리아',
        menuName: '한우불고기버거',
        menuCategory: ' ',
      }),
    );
    expect(key).not.toBe(
      brandMenuClassificationKey({
        brandKey: '롯데리아',
        menuName: '한우불고기버거',
        menuCategory: null,
      }),
    );
  });
});
