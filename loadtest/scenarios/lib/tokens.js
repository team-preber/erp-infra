// 세션 풀: 도착률 시나리오(breakpoint, load-rps)의 setup()에서 VU마다 쓸 세션을 미리 만든다
//   도착률 실행기는 응답이 느려지면 VU를 늘리는데, 새 VU마다 첫 반복에서 로그인(BCrypt, 로그인 이력,
//   Refresh Token 저장)을 하면 로그인이 한꺼번에 몰려 서버가 로그인만 처리하다 막힌다
//   그래서 시작 전에 초당 LOGIN_RATE건 이하로 천천히 로그인해 두고, VU는 자기 번호의 세션을 넘겨받는다
//
//   VU 번호와 세션은 1대1로 대응한다 (VU 번호 id의 세션은 sessions[id - 1])
//   계정 배정은 mixedRole 규칙(VU 번호 5개 중 1개는 본사, 4개는 지점)을 그대로 따른다
//   본사 VU의 계정이 HQ_MANAGER가 아니면, 승인, 반려, 재고 조정에 쓸 관리자 세션도 함께 만든다
//   setup 로그인 요청은 phase:setup 태그가 붙어 KPI 판정에서 빠진다
import http from 'k6/http';
import { sleep } from 'k6';
import { BASE_URL, REQUEST_TIMEOUT, SEED_PASSWORD, intEnv } from './config.js';
import { S, BRANCH_USERS, hqAccount, hqManagerAccountFor, branchAccount } from './seed.js';
import { REFRESH_COOKIE } from './auth.js';

const LOGIN_RATE = Math.max(1, intEnv('LOGIN_RATE', 5));

// VU 번호 id(1부터)의 역할과 계정 번호
export function mixedRole(id) {
  if (id % 5 === 0) {
    return { hq: true, n: id / 5 };
  }
  return { hq: false, n: id - Math.floor(id / 5) };
}

// VU 번호 id가 쓸 계정: 기본 계정과 (본사 직원이면) 관리자 계정
function accountsOfVu(id) {
  const role = mixedRole(id);
  if (!role.hq) {
    return { primary: branchAccount(role.n), manager: null };
  }
  const primary = hqAccount(role.n);
  return { primary, manager: primary.manager ? null : hqManagerAccountFor(role.n) };
}

// 세션 풀 로그인 건수 (VU 세션과 본사 직원 VU의 관리자 세션)
export function poolLoginCount(size) {
  let count = 0;
  for (let id = 1; id <= size; id += 1) {
    count += accountsOfVu(id).manager ? 2 : 1;
  }
  return count;
}

// 세션 풀 setup에 걸릴 시간의 넉넉한 추정(초). 응답이 느려 한 묶음이 1초를 넘는 경우를 감안해 1.5배
//   k6의 중단 판정 지연(delayAbortEval)은 setup을 포함한 테스트 시작부터 재므로, 이 값만큼 더 미뤄야 한다
export function poolSetupSeconds(size) {
  return Math.ceil((poolLoginCount(size) / LOGIN_RATE) * 1.5);
}

// 세션 풀 크기: LOGIN_POOL(기본값은 시나리오의 VU 상한 합), 시드 계정 수를 넘지 않게
export function poolSize(defaultSize) {
  return Math.min(intEnv('LOGIN_POOL', defaultSize), S.hqUsers + BRANCH_USERS);
}

function loginRequest(account) {
  return {
    method: 'POST',
    url: `${BASE_URL}/api/v1/auth/login`,
    body: JSON.stringify({
      employeeNumber: account.employeeNumber,
      password: SEED_PASSWORD,
      affiliation: account.affiliation,
    }),
    params: {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      tags: { api: 'auth_login', name: 'auth_login', scope: 'api', phase: 'setup' },
      timeout: REQUEST_TIMEOUT,
      // 요청마다 새 쿠키 저장소 (응답의 Refresh Token 쿠키를 계정끼리 섞지 않게)
      jar: new http.CookieJar(),
    },
  };
}

// 로그인 응답을 세션 값으로. 실패하면 null
function toEntry(res, issuedAt) {
  if (res.status !== 200) {
    return null;
  }
  try {
    const body = JSON.parse(res.body);
    if (!body.data || !body.data.accessToken) {
      return null;
    }
    const cookies = res.cookies[REFRESH_COOKIE];
    return {
      token: body.data.accessToken,
      user: { id: body.data.user.id },
      issuedAt,
      refreshToken: cookies && cookies.length > 0 ? cookies[0].value : null,
    };
  } catch (error) {
    return null;
  }
}

// setup()에서 호출. 반환값 { sessions } 가 시나리오 함수의 data로 전달됨
//   sessions[id - 1] = { primary: 세션 값 또는 null, manager: 세션 값 또는 null }
export function createSessionPool(size) {
  const wanted = [];
  for (let id = 1; id <= size; id += 1) {
    const accounts = accountsOfVu(id);
    wanted.push({ id, kind: 'primary', account: accounts.primary });
    if (accounts.manager) {
      wanted.push({ id, kind: 'manager', account: accounts.manager });
    }
  }

  const sessions = [];
  for (let id = 1; id <= size; id += 1) {
    sessions.push({ primary: null, manager: null });
  }

  const started = Date.now();
  let failed = 0;
  // 초당 LOGIN_RATE건씩 보내고, 1초가 안 걸렸으면 남은 시간만큼 기다림
  for (let start = 0; start < wanted.length; start += LOGIN_RATE) {
    const batch = wanted.slice(start, start + LOGIN_RATE);
    const batchStarted = Date.now();
    const responses = http.batch(batch.map((each) => loginRequest(each.account)));
    responses.forEach((res, index) => {
      const entry = toEntry(res, batchStarted);
      const target = batch[index];
      if (entry) {
        sessions[target.id - 1][target.kind] = entry;
      } else {
        failed += 1;
      }
    });
    const elapsed = (Date.now() - batchStarted) / 1000;
    if (elapsed < 1) {
      sleep(1 - elapsed);
    }
  }

  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`세션 풀: VU ${size}개, 로그인 ${wanted.length - failed}/${wanted.length}건 성공, ${seconds}초`);
  if (failed > 0) {
    console.warn(`세션 풀 로그인 실패 ${failed}건. 해당 VU는 첫 반복에서 직접 로그인함 (lazy_logins)`);
  }
  if (failed * 2 > wanted.length) {
    throw new Error(`세션 풀 로그인 실패가 너무 많습니다 (${failed}/${wanted.length}). 대상 서버 상태와 시드를 확인하세요`);
  }
  return { sessions };
}
