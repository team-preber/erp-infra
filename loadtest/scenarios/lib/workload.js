// 시나리오 파일이 공통으로 쓰는 VU 사용자 배정과 반복 함수
import { sleep } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';
import { intEnv } from './config.js';
import { HqUser, BranchUser, runRead, runWrite } from './actions.js';
import { mixedRole } from './tokens.js';
import { hqAccount } from './seed.js';

// 도착률 시나리오에서 세션 풀에 자기 세션이 없어 VU가 직접 로그인하게 된 횟수 (VU 번호가 풀보다 크거나 setup 로그인 실패)
export const lazyLogins = new Counter('lazy_logins');

const WRITE_PERCENT = intEnv('WRITE_PERCENT', 20);
const THINK_MIN = intEnv('THINK_MIN', 1);
const THINK_MAX = intEnv('THINK_MAX', 3);

// VU마다 사용자 하나. VU 번호로 시드 계정에 배정하고 계정 수를 넘으면 순환
//   지점 사용자는 지점 전체에 고르게 퍼짐 (seed.js branchAccount)
let user = null;

function hqUserOfVu() {
  if (!user) {
    user = new HqUser(exec.vu.idInTest);
  }
  return user;
}

function branchUserOfVu() {
  if (!user) {
    user = new BranchUser(exec.vu.idInTest);
  }
  return user;
}

// 도착률 시나리오용: VU 번호 5개 중 1개는 본사, 4개는 지점 (본사 50 : 지점 200 비율)
//   data: setup()의 세션 풀. VU 번호 id의 세션 sessions[id - 1]을 넘겨받음
export function mixedUserOfVu(data) {
  if (!user) {
    const id = exec.vu.idInTest;
    const role = mixedRole(id);
    const pooled = data && data.sessions ? data.sessions[id - 1] || null : null;
    const missing = !pooled || !pooled.primary || (role.hq && !pooled.manager && !hqAccount(role.n).manager);
    if (data && data.sessions && missing) {
      lazyLogins.add(1);
    }
    user = role.hq ? new HqUser(role.n, pooled) : new BranchUser(role.n, pooled);
  }
  return user;
}

function think() {
  if (THINK_MAX > 0) {
    sleep(THINK_MIN + Math.random() * (THINK_MAX - THINK_MIN));
  }
}

function userIteration(current) {
  if (Math.random() * 100 < WRITE_PERCENT) {
    runWrite(current);
  } else {
    runRead(current);
  }
  think();
}

// 동시 사용자 시나리오: 본사 사용자, 지점 사용자 VU 한 번 반복
export function hqUserIteration() {
  userIteration(hqUserOfVu());
}

export function branchUserIteration() {
  userIteration(branchUserOfVu());
}

// 도착률 시나리오: 반복 한 번이 읽기 하나 또는 쓰기 하나
export function readIteration(data) {
  runRead(mixedUserOfVu(data));
}

export function writeIteration(data, mode) {
  runWrite(mixedUserOfVu(data), mode);
}

// 동시 사용자 시나리오의 단계: 램프업 뒤 예열 시간까지 유지, 측정 시간 유지, 램프다운
export function userStages(target, { ramp, warmup, duration }) {
  return [
    { duration: ramp, target },
    { duration: warmup, target },
    { duration, target },
    { duration: '30s', target: 0 },
  ];
}

// 전체 VU 수를 본사 20%, 지점 80%로 나눔 (250명이면 본사 50, 지점 200)
export function splitUsers(total) {
  const hq = Math.max(1, Math.round(total * 0.2));
  return { hq, branch: Math.max(1, total - hq) };
}
