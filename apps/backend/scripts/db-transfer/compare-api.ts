import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as dotenv from 'dotenv';
import * as jwt from 'jsonwebtoken';
import { failureMessage } from './db-transfer-core';
import { openMysql, parseArgs, requireArg } from './db-transfer-db';

// 같은 사용자의 조회 API 응답을 두 DB(MySQL로 띄운 서버 ↔ PostgreSQL로 띄운 서버)에서 비교한다(#81).
// 서버는 한 번에 하나만 이슈 포트로 띄우므로 두 번 나눠 실행한다(절차는 docs/postgres-cutover.md "로컬 리허설").
//
//   1) MySQL 서버로:      … compare-api.ts --mysql-db melo_dev_81 --user-id 12 --save <스냅샷>
//   2) PostgreSQL 서버로: … compare-api.ts --mysql-db melo_dev_81 --user-id 12 --compare-with <스냅샷>
//
// - 토큰은 앱과 같은 방식(payload id·email·role, ACCESS_SECRET)으로 여기서 만든다. 로그인 API(카카오·Apple)를 부르지 않는다.
//   사용자 email·role과 기본 날짜(그 사용자의 마지막 식사 기록 날짜)는 로컬 MySQL에서 읽는다.
// - 외부 API(Gemini·S3·카카오)를 부르지 않는 조회 라우트만 부른다. 서버는 VECTOR_SEARCH_ENABLED=false로 띄운다.
// - 스냅샷 파일에는 응답 값이 아니라 "키 경로 → sha256(값)"만 저장한다. 비교 결과도 다른 경로만 출력한다(값은 출력하지 않는다).

type Endpoint = {
  name: string;
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
};
type Snapshot = Record<
  string,
  { status: number; leaves: Record<string, string> }
>;

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function endpointsFor(date: string): Endpoint[] {
  const month = date.slice(0, 7);
  const monthStart = `${month}-01`;
  const nextMonthStart = `${addDays(monthStart, 31).slice(0, 7)}-01`;
  const list: Endpoint[] = [
    { name: 'getProfile', method: 'GET', path: '/profile/getProfile' },
    {
      name: 'getUserGoalSnapshot',
      method: 'POST',
      path: '/profile/getUserGoalSnapshot',
      body: { date },
    },
    {
      name: 'hasUserInfo',
      method: 'POST',
      path: '/userAuth/hasUserInfo',
      body: {},
    },
    {
      name: 'menstrualRecords',
      method: 'POST',
      path: '/menstrual/records',
      body: { from_date: addDays(date, -90), to_date: date },
    },
    { name: 'chatHistory', method: 'GET', path: '/chat/history' },
    {
      name: 'getMealRecord',
      method: 'POST',
      path: '/home/getMealRecord',
      body: { date },
    },
    {
      name: 'getMealRecordedDates',
      method: 'POST',
      path: '/home/getMealRecordedDates',
      body: { startDate: monthStart, endDate: nextMonthStart },
    },
    {
      name: 'weightSteps',
      method: 'POST',
      path: '/home/weightSteps',
      body: { date },
    },
    { name: 'water', method: 'POST', path: '/home/water', body: { date } },
    {
      name: 'getWorkoutRecord',
      method: 'POST',
      path: '/home/getWorkoutRecord',
      body: { date },
    },
    {
      name: 'folders',
      method: 'POST',
      path: '/home/folders',
      body: { limit: 50 },
    },
    { name: 'sets', method: 'POST', path: '/home/sets', body: { limit: 50 } },
    {
      name: 'registeredMenus',
      method: 'POST',
      path: '/home/registeredMenus',
      body: { limit: 50 },
    },
    {
      name: 'frequentlyRecordedMenus',
      method: 'POST',
      path: '/home/frequentlyRecordedMenus',
      body: {},
    },
    {
      name: 'recentMenus',
      method: 'POST',
      path: '/home/recentMenus',
      body: {},
    },
  ];
  for (const mode of ['intake', 'workout', 'weight', 'water']) {
    list.push({
      name: `monthlyCalendar:${mode}`,
      method: 'POST',
      path: '/home/monthlyCalendar',
      body: { date: month, mode },
    });
  }
  for (const mode of ['intake', 'weight', 'burned', 'deficit']) {
    list.push({
      name: `recent30DaysAnalysis:${mode}`,
      method: 'POST',
      path: '/home/recent30DaysAnalysis',
      body: { date, mode },
    });
  }
  return list;
}

/** JSON을 "키 경로 → sha256(값)"으로 펼친다. 빈 객체·배열도 잎으로 남긴다. */
export function flattenLeaves(
  value: unknown,
  path = '$',
  out: Record<string, string> = {},
): Record<string, string> {
  if (Array.isArray(value)) {
    if (value.length === 0) out[path] = digest('[]');
    value.forEach((item, i) => flattenLeaves(item, `${path}[${i}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length === 0) out[path] = digest('{}');
    for (const key of keys)
      flattenLeaves(
        (value as Record<string, unknown>)[key],
        `${path}.${key}`,
        out,
      );
    return out;
  }
  out[path] = digest(JSON.stringify(value === undefined ? null : value));
  return out;
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

async function capture(
  baseUrl: string,
  token: string,
  date: string,
): Promise<Snapshot> {
  const snapshot: Snapshot = {};
  for (const endpoint of endpointsFor(date)) {
    const response = await fetch(`${baseUrl}${endpoint.path}`, {
      method: endpoint.method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body:
        endpoint.method === 'POST'
          ? JSON.stringify(endpoint.body ?? {})
          : undefined,
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = { nonJsonBodyLength: text.length };
    }
    snapshot[endpoint.name] = {
      status: response.status,
      leaves: flattenLeaves(json),
    };
  }
  return snapshot;
}

export function diffSnapshots(a: Snapshot, b: Snapshot): string[] {
  const problems: string[] = [];
  for (const name of [
    ...new Set([...Object.keys(a), ...Object.keys(b)]),
  ].sort()) {
    const x = a[name];
    const y = b[name];
    if (!x || !y) {
      problems.push(`${name}: 한쪽에만 있음`);
      continue;
    }
    if (x.status !== y.status)
      problems.push(`${name}: 상태 코드 ${x.status} ↔ ${y.status}`);
    const paths = [
      ...new Set([...Object.keys(x.leaves), ...Object.keys(y.leaves)]),
    ].sort();
    const differing = paths.filter((p) => x.leaves[p] !== y.leaves[p]);
    if (differing.length > 0) {
      const shown = differing
        .slice(0, 10)
        .map((p) =>
          p in x.leaves && p in y.leaves
            ? p
            : `${p}(${p in x.leaves ? 'PG에 없음' : 'MySQL에 없음'})`,
        );
      problems.push(
        `${name}: 다른 경로 ${differing.length}개: ${shown.join(', ')}${differing.length > 10 ? ' …' : ''}`,
      );
    }
  }
  return problems;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = args.get('base-url') ?? 'http://127.0.0.1:13081';
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseUrl)) {
    throw new Error(
      `--base-url은 로컬 서버(http://127.0.0.1:<포트>)만 받습니다: ${baseUrl}`,
    );
  }
  const userId = Number(requireArg(args, 'user-id'));
  const savePath = args.get('save');
  const comparePath = args.get('compare-with');
  if (!savePath === !comparePath)
    throw new Error('--save 또는 --compare-with 중 하나가 필요합니다');

  // 토큰 서명 키: worktree의 apps/backend/.env(make backend-env가 메인 .env에서 복사). 값은 출력하지 않는다.
  dotenv.config({ path: join(__dirname, '../../.env') });
  const secret = process.env.ACCESS_SECRET;
  if (!secret) throw new Error('apps/backend/.env에 ACCESS_SECRET이 없습니다');

  const mysql = await openMysql({
    host: '127.0.0.1',
    port: Number(args.get('mysql-port') ?? 3306),
    database: requireArg(args, 'mysql-db'),
  });
  let email: string;
  let role: string;
  let date: string;
  try {
    const users = await mysql.query(
      'SELECT email, authorityRole AS role FROM `user` WHERE id = ?',
      [userId],
    );
    if (users.length === 0) throw new Error(`user ${userId}가 없습니다`);
    email = String(users[0].email);
    role = String(users[0].role);
    const dates = await mysql.query(
      "SELECT DATE_FORMAT(MAX(`date`), '%Y-%m-%d') AS d FROM meal WHERE userId = ?",
      [userId],
    );
    date =
      args.get('date') ??
      (dates[0].d ? String(dates[0].d) : new Date().toISOString().slice(0, 10));
  } finally {
    await mysql.close();
  }

  const token = jwt.sign({ id: userId, email, role }, secret, {
    expiresIn: '10m',
  });
  const snapshot = await capture(baseUrl, token, date);
  const statuses = Object.values(snapshot).map((s) => s.status);
  console.log(
    `응답 ${statuses.length}개(${[...new Set(statuses)]
      .sort()
      .map((s) => `${s}: ${statuses.filter((x) => x === s).length}`)
      .join(', ')}), 기준 날짜는 출력하지 않음`,
  );
  if (statuses.some((s) => s === 401)) {
    throw new Error(
      '401: 토큰이 거부되었습니다(서버 .env의 ACCESS_SECRET·사용자 확인)',
    );
  }

  if (savePath) {
    writeFileSync(
      savePath,
      `${JSON.stringify({ userId, snapshot }, null, 1)}\n`,
    );
    console.log(`스냅샷 저장(값 없이 경로별 해시): ${savePath}`);
    return;
  }
  const saved = JSON.parse(readFileSync(comparePath, 'utf8')) as {
    userId: number;
    snapshot: Snapshot;
  };
  if (saved.userId !== userId)
    throw new Error(
      `스냅샷 사용자(${saved.userId})와 --user-id(${userId})가 다릅니다`,
    );
  const problems = diffSnapshots(saved.snapshot, snapshot);
  if (problems.length > 0) {
    throw new Error(
      `API 응답이 다릅니다(앞: 스냅샷, 뒤: 지금 서버):\n- ${problems.join('\n- ')}`,
    );
  }
  console.log(
    `API 응답 일치: 엔드포인트 ${Object.keys(snapshot).length}개, 잎 ${Object.values(snapshot).reduce((n, s) => n + Object.keys(s.leaves).length, 0)}개`,
  );
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(`API 비교 실패: ${failureMessage(error)}`);
    process.exit(1);
  });
}
