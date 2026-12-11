import {
  canonicalJson,
  canonicalValue,
  convertValue,
  describeDbError,
  failureMessage,
  insertBatchSize,
  mysqlColumnKind,
  mysqlColumnLimit,
  normalizeDateTime,
  normalizeDecimal,
  orderTablesByReferences,
  pairKind,
  planTables,
  postgresColumnKind,
  postgresOverLimitCondition,
  sumsEqual,
  TableHasher,
  TableInfo,
} from './db-transfer-core';
import { diffSnapshots, flattenLeaves } from './compare-api';

// MySQL ↔ PostgreSQL 이전·검증 스크립트(#81)의 순수 함수. 실제 DB 리허설 결과는 docs/postgres-cutover.md에 있다.

describe('컬럼 종류', () => {
  it('MySQL 타입을 종류로 바꾸고, 다루지 않는 타입은 멈춘다', () => {
    expect(mysqlColumnKind('tinyint')).toBe('integer');
    expect(mysqlColumnKind('DATETIME')).toBe('datetime');
    expect(mysqlColumnKind('json')).toBe('json');
    expect(mysqlColumnKind('char')).toBe('string');
    expect(() => mysqlColumnKind('blob')).toThrow('blob');
    expect(() => mysqlColumnKind('timestamp')).toThrow('timestamp');
  });

  it('PostgreSQL citext는 문자열, timestamptz는 멈춘다(baseline에 없음)', () => {
    expect(postgresColumnKind('USER-DEFINED', 'citext')).toBe('string');
    expect(postgresColumnKind('real', 'float4')).toBe('float');
    expect(postgresColumnKind('timestamp without time zone', 'timestamp')).toBe(
      'datetime',
    );
    expect(() =>
      postgresColumnKind('timestamp with time zone', 'timestamptz'),
    ).toThrow();
    expect(() => postgresColumnKind('USER-DEFINED', 'vector')).toThrow(
      'vector',
    );
  });

  it('MySQL tinyint ↔ PostgreSQL boolean은 boolean 짝, 다른 짝은 멈춘다', () => {
    expect(pairKind('integer', 'boolean')).toBe('boolean');
    expect(pairKind('boolean', 'integer')).toBe('boolean');
    expect(pairKind('float', 'float')).toBe('float');
    expect(() => pairKind('float', 'double')).toThrow('float ↔ double');
    expect(() => pairKind('string', 'json')).toThrow();
  });
});

describe('planTables', () => {
  const table = (
    name: string,
    columns: Array<[string, TableInfo['columns'][number]['kind']]>,
    primaryKey = ['id'],
  ): TableInfo => ({
    name,
    columns: columns.map(([n, kind]) => ({ name: n, kind, nullable: false })),
    primaryKey,
  });

  it('한쪽 전용으로 정한 테이블(migrations·profile_inquiry·migrations_postgres)만 건너뛴다', () => {
    const plans = planTables(
      {
        kind: 'mysql',
        tables: [
          table('user', [
            ['id', 'integer'],
            ['email', 'string'],
          ]),
          table('migrations', [['id', 'integer']]),
          table('profile_inquiry', [['id', 'integer']]),
        ],
      },
      {
        kind: 'postgres',
        tables: [
          table('user', [
            ['id', 'integer'],
            ['email', 'string'],
          ]),
          table('migrations_postgres', [['id', 'integer']]),
        ],
      },
    );
    expect(plans.map((p) => p.name)).toEqual(['user']);
  });

  it('테이블·컬럼·기본 키 차이를 모두 모아 멈춘다', () => {
    expect(() =>
      planTables(
        {
          kind: 'mysql',
          tables: [
            table('user', [
              ['id', 'integer'],
              ['email', 'string'],
              ['old', 'string'],
            ]),
            table('extra', [['id', 'integer']]),
          ],
        },
        {
          kind: 'postgres',
          tables: [
            table(
              'user',
              [
                ['id', 'integer'],
                ['email', 'string'],
                ['new', 'string'],
              ],
              ['email'],
            ),
            table('only_pg', [['id', 'integer']]),
          ],
        },
      ),
    ).toThrow(
      /postgres에만 있는 테이블: only_pg[\s\S]*mysql에만 있는 테이블: extra[\s\S]*user\.old: postgres에 없는 컬럼[\s\S]*user\.new: mysql에 없는 컬럼[\s\S]*기본 키가 다릅니다/,
    );
  });

  it('tinyint ↔ boolean 컬럼의 짝 종류를 담는다', () => {
    const [plan] = planTables(
      {
        kind: 'mysql',
        tables: [
          table('menstrual_cycle', [
            ['id', 'integer'],
            ['is_end', 'integer'],
          ]),
        ],
      },
      {
        kind: 'postgres',
        tables: [
          table('menstrual_cycle', [
            ['id', 'integer'],
            ['is_end', 'boolean'],
          ]),
        ],
      },
    );
    expect(plan.columns[1]).toEqual({
      name: 'is_end',
      kind: 'boolean',
      source: 'integer',
      target: 'boolean',
    });
  });
});

describe('orderTablesByReferences', () => {
  it('참조되는 테이블을 먼저 둔다(같은 단계는 이름순)', () => {
    expect(
      orderTablesByReferences(
        ['meal_menu', 'meal', 'user', 'menu', 'authority'],
        [
          { table: 'meal_menu', refTable: 'meal' },
          { table: 'meal_menu', refTable: 'menu' },
          { table: 'meal', refTable: 'user' },
          { table: 'menu', refTable: 'user' },
          { table: 'user', refTable: 'authority' },
          { table: 'user', refTable: 'not_planned' },
        ],
      ),
    ).toEqual(['authority', 'user', 'meal', 'menu', 'meal_menu']);
  });

  it('순환과 자기 참조는 멈춘다', () => {
    expect(() =>
      orderTablesByReferences(
        ['a', 'b'],
        [
          { table: 'a', refTable: 'b' },
          { table: 'b', refTable: 'a' },
        ],
      ),
    ).toThrow('순환');
    expect(() =>
      orderTablesByReferences(['a'], [{ table: 'a', refTable: 'a' }]),
    ).toThrow('자기 참조');
  });
});

describe('convertValue', () => {
  const col = (
    kind: Parameters<typeof canonicalValue>[1],
    source = kind,
    target = kind,
  ) => ({ kind, source, target });

  it('MySQL 0·1 → PostgreSQL boolean, 반대 방향은 1·0', () => {
    expect(
      convertValue(1, col('boolean', 'integer', 'boolean'), 'postgres'),
    ).toBe(true);
    expect(
      convertValue(0, col('boolean', 'integer', 'boolean'), 'postgres'),
    ).toBe(false);
    expect(
      convertValue(true, col('boolean', 'boolean', 'integer'), 'mysql'),
    ).toBe(1);
    expect(
      convertValue(false, col('boolean', 'boolean', 'integer'), 'mysql'),
    ).toBe(0);
    expect(() =>
      convertValue(2, col('boolean', 'integer', 'boolean'), 'postgres'),
    ).toThrow('0·1');
  });

  it('날짜는 문자열 그대로(시간대 변환 없음), 0000-00-00은 멈춘다', () => {
    expect(
      convertValue('2026-03-08 02:30:00', col('datetime'), 'postgres'),
    ).toBe('2026-03-08 02:30:00');
    expect(
      convertValue('2026-03-17 10:00:00.123456', col('datetime'), 'postgres'),
    ).toBe('2026-03-17 10:00:00.123456');
    expect(() =>
      convertValue('0000-00-00 00:00:00', col('datetime'), 'postgres'),
    ).toThrow('0000-00-00');
  });

  it('JSON은 원문 문자열 그대로, 객체로 오면 직렬화한다', () => {
    expect(convertValue('{"b": 1, "a": [1]}', col('json'), 'postgres')).toBe(
      '{"b": 1, "a": [1]}',
    );
    expect(convertValue({ a: 1 }, col('json'), 'mysql')).toBe('{"a":1}');
  });

  it('decimal은 문자열 그대로, 실수는 숫자, PostgreSQL에 NUL 문자는 멈춘다(값은 메시지에 넣지 않음)', () => {
    expect(convertValue('10.50', col('decimal'), 'postgres')).toBe('10.50');
    expect(convertValue('123456.703125', col('float'), 'postgres')).toBe(
      123456.703125,
    );
    expect(() =>
      convertValue('비밀\u0000값', col('string'), 'postgres'),
    ).toThrow(/^PostgreSQL 문자열에 넣을 수 없는 NUL 문자가 있습니다$/);
    expect(convertValue('a\u0000b', col('string'), 'mysql')).toBe('a\u0000b');
    expect(convertValue(null, col('integer'), 'postgres')).toBeNull();
  });
});

describe('비교용 정규화', () => {
  it('decimal 끝자리 0·부호·앞자리 0을 맞춘다', () => {
    expect(normalizeDecimal('10.50')).toBe('10.5');
    expect(normalizeDecimal('10.00')).toBe('10');
    expect(normalizeDecimal('-0.000')).toBe('0');
    expect(normalizeDecimal('+007.10')).toBe('7.1');
    expect(normalizeDecimal('-12.340')).toBe('-12.34');
  });

  it('datetime의 소수 초 끝자리 0과 T 구분자를 맞춘다', () => {
    expect(normalizeDateTime('2026-03-17 10:00:00.120000')).toBe(
      '2026-03-17 10:00:00.12',
    );
    expect(normalizeDateTime('2026-03-17 10:00:00.000000')).toBe(
      '2026-03-17 10:00:00',
    );
    expect(normalizeDateTime('2026-03-17T10:00:00')).toBe(
      '2026-03-17 10:00:00',
    );
  });

  it('JSON은 키 순서·공백과 상관없이 같다(jsonb 정규화)', () => {
    expect(canonicalJson('{"b": 1, "a": {"d": [1, 2.5], "c": null}}')).toBe(
      canonicalJson('{"a":{"c":null,"d":[1,2.5]},"b":1}'),
    );
    expect(canonicalJson('{"n": 1.0}')).toBe(canonicalJson('{"n": 1}'));
  });

  it('두 DB 표현이 같은 값이면 같은 문자열이 된다', () => {
    expect(canonicalValue(1, 'boolean')).toBe(canonicalValue(true, 'boolean'));
    expect(canonicalValue('2026-03-17', 'date')).toBe('2026-03-17');
    // MySQL FLOAT를 CAST(… AS DOUBLE)로 읽은 값과 PostgreSQL real의 최단 표기는 같은 float32다.
    expect(canonicalValue(123456.703125, 'float')).toBe(
      canonicalValue(123456.7, 'float'),
    );
    expect(canonicalValue(0.10000000149011612, 'float')).toBe(
      canonicalValue(0.1, 'float'),
    );
    expect(canonicalValue('12', 'integer')).toBe(canonicalValue(12, 'integer'));
    expect(canonicalValue(null, 'string')).toBeNull();
  });

  it('대소문자만 다른 문자열과 1마이크로초 차이는 다르다고 본다(citext 비교로 가려지지 않음)', () => {
    expect(canonicalValue('MiXeD', 'string')).not.toBe(
      canonicalValue('mixed', 'string'),
    );
    expect(canonicalValue('2026-03-17 10:00:00.000001', 'datetime')).not.toBe(
      canonicalValue('2026-03-17 10:00:00', 'datetime'),
    );
    expect(canonicalValue(0.1, 'float')).not.toBe(
      canonicalValue(0.10000001, 'float'),
    );
  });
});

describe('TableHasher·sumsEqual·insertBatchSize', () => {
  it('같은 행을 같은 순서로 넣으면 해시가 같고, 하나라도 다르면 다르다', () => {
    const a = new TableHasher();
    const b = new TableHasher();
    const c = new TableHasher();
    a.add(['1', 'x', null]);
    b.add(['1', 'x', null]);
    c.add(['1', 'x', '']);
    expect(a.digest()).toEqual(b.digest());
    expect(c.digest().sha256).not.toBe(b.digest().sha256);
  });

  it('정수·decimal 합계는 정확히, 실수 합계는 상대 오차 1e-9 안에서 같다', () => {
    expect(sumsEqual('10.50', '10.5', 'decimal')).toBe(true);
    expect(sumsEqual('10.51', '10.5', 'decimal')).toBe(false);
    expect(sumsEqual('1234567.0000000001', '1234567', 'float')).toBe(true);
    expect(sumsEqual('1234567.1', '1234567', 'float')).toBe(false);
    expect(sumsEqual(null, null, 'integer')).toBe(true);
    expect(sumsEqual(null, '0', 'integer')).toBe(false);
  });

  it('한 번에 넣는 행 수는 PostgreSQL 파라미터 한도 안이다', () => {
    expect(insertBatchSize(10)).toBe(1000);
    expect(insertBatchSize(100) * 100).toBeLessThanOrEqual(65535);
    expect(insertBatchSize(0)).toBeGreaterThan(0);
  });
});

describe('오류 출력은 값을 가린다', () => {
  it('드라이버 메시지의 따옴표 안을 가리고 이름 정보만 남긴다', () => {
    const message = describeDbError(
      Object.assign(
        new Error('Duplicate entry \'me@example.com\' for key "UQ_user_email"'),
        { code: 'ER_DUP_ENTRY', errno: 1062 },
      ),
    );
    expect(message).not.toContain('me@example.com');
    expect(message).toContain('ER_DUP_ENTRY');
    expect(
      describeDbError(
        Object.assign(new Error('invalid input syntax for type json: "비밀"'), {
          code: '22P02',
          column: 'symptoms',
        }),
      ),
    ).toBe(
      'invalid input syntax for type json: … (code 22P02, column symptoms)',
    );
  });

  it("값 안에 따옴표가 있어도(O'Brien) 값 일부가 남지 않는다", () => {
    const message = describeDbError(
      Object.assign(
        new Error("Duplicate entry 'O'Brien' for key 'user.UQ_user_nickname'"),
        { code: 'ER_DUP_ENTRY', errno: 1062 },
      ),
    );
    expect(message).toBe('Duplicate entry … (code ER_DUP_ENTRY, errno 1062)');
    expect(message).not.toContain('Brien');
  });

  it('스크립트가 만든 오류는 그대로, 드라이버 오류만 가린다', () => {
    expect(
      failureMessage(new Error('대상에 이미 행이 있어 멈춥니다: user(3)')),
    ).toBe('대상에 이미 행이 있어 멈춥니다: user(3)');
    expect(
      failureMessage(
        Object.assign(new Error("Duplicate entry 'x'"), { errno: 1062 }),
      ),
    ).toBe('Duplicate entry … (errno 1062)');
  });
});

describe('역방향 이전 사전 점검: MySQL 컬럼 한도', () => {
  it('정수 타입별 범위(signed·unsigned)', () => {
    expect(
      mysqlColumnLimit({
        dataType: 'tinyint',
        columnType: 'tinyint',
        maxChars: null,
        maxBytes: null,
      }),
    ).toEqual({ type: 'integer', min: '-128', max: '127' });
    expect(
      mysqlColumnLimit({
        dataType: 'int',
        columnType: 'int unsigned',
        maxChars: null,
        maxBytes: null,
      }),
    ).toEqual({ type: 'integer', min: '0', max: '4294967295' });
    expect(
      mysqlColumnLimit({
        dataType: 'bigint',
        columnType: 'bigint',
        maxChars: null,
        maxBytes: null,
      }),
    ).toEqual({
      type: 'integer',
      min: '-9223372036854775808',
      max: '9223372036854775807',
    });
  });

  it('varchar는 글자 수, text는 바이트 수, 그 밖에는 한도 없음', () => {
    expect(
      mysqlColumnLimit({
        dataType: 'varchar',
        columnType: 'varchar(255)',
        maxChars: '255',
        maxBytes: '1020',
      }),
    ).toEqual({ type: 'chars', max: 255 });
    expect(
      mysqlColumnLimit({
        dataType: 'text',
        columnType: 'text',
        maxChars: 65535,
        maxBytes: 65535,
      }),
    ).toEqual({ type: 'bytes', max: 65535 });
    expect(
      mysqlColumnLimit({
        dataType: 'datetime',
        columnType: 'datetime(6)',
        maxChars: null,
        maxBytes: null,
      }),
    ).toBeUndefined();
  });

  it('PostgreSQL 조건식', () => {
    expect(
      postgresOverLimitCondition('"nickname"', { type: 'chars', max: 255 }),
    ).toBe('char_length("nickname"::text) > 255');
    expect(
      postgresOverLimitCondition('"content"', { type: 'bytes', max: 65535 }),
    ).toBe('octet_length("content"::text) > 65535');
    expect(
      postgresOverLimitCondition('"gender"', {
        type: 'integer',
        min: '-128',
        max: '127',
      }),
    ).toBe('("gender" < -128 OR "gender" > 127)');
  });

  it('대상 컬럼 한도는 계획에 실린다', () => {
    const limit = { type: 'chars' as const, max: 20 };
    const [plan] = planTables(
      {
        kind: 'postgres',
        tables: [
          {
            name: 't',
            columns: [
              { name: 'id', kind: 'integer', nullable: false },
              { name: 'name', kind: 'string', nullable: false },
            ],
            primaryKey: ['id'],
          },
        ],
      },
      {
        kind: 'mysql',
        tables: [
          {
            name: 't',
            columns: [
              { name: 'id', kind: 'integer', nullable: false },
              { name: 'name', kind: 'string', nullable: false, limit },
            ],
            primaryKey: ['id'],
          },
        ],
      },
    );
    expect(plan.columns.find((c) => c.name === 'name').targetLimit).toEqual(
      limit,
    );
    expect(
      plan.columns.find((c) => c.name === 'id').targetLimit,
    ).toBeUndefined();
  });
});

describe('API 응답 비교(compare-api)', () => {
  it('응답을 키 경로별 해시로 펼치고 값은 남기지 않는다', () => {
    const leaves = flattenLeaves({
      data: { email: 'me@example.com', items: [], meta: {} },
      statusCode: 201,
    });
    expect(Object.keys(leaves).sort()).toEqual([
      '$.data.email',
      '$.data.items',
      '$.data.meta',
      '$.statusCode',
    ]);
    expect(JSON.stringify(leaves)).not.toContain('me@example.com');
  });

  it('상태 코드·다른 값·한쪽에만 있는 경로를 찾는다', () => {
    const a = {
      x: { status: 201, leaves: flattenLeaves({ a: 1, b: [1, 2] }) },
    };
    const same = {
      x: { status: 201, leaves: flattenLeaves({ a: 1, b: [1, 2] }) },
    };
    const diff = {
      x: { status: 500, leaves: flattenLeaves({ a: 2, b: [1] }) },
    };
    expect(diffSnapshots(a, same)).toEqual([]);
    expect(diffSnapshots(a, diff)).toEqual([
      'x: 상태 코드 201 ↔ 500',
      'x: 다른 경로 2개: $.a, $.b[1](PG에 없음)',
    ]);
  });
});
