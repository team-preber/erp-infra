// 브레이크포인트 테스트 (TEST 2단계): 처리량을 계단식으로 올려 시스템 임계점을 찾음
//   총 50 RPS(읽기 80%, 쓰기 20%)에서 시작해 3분마다 50 RPS씩 올림
//   API별 P95 목표를 넘거나 5xx와 타임아웃이 0.1%를 넘으면 바로 멈춤(abortOnFail)
//   중단 판정은 테스트 시작부터의 누적 P95라서 실제로 꺾인 시점보다 늦게 멈춘다
//   유예(ABORT_DELAY)가 끝난 직후에는 표본이 적어 한두 건의 느린 응답으로 멈출 수 있다 (k6 threshold에 최소 표본 수 조건이 없음)
//   임계점은 중단 시각이 아니라 Grafana에서 P95가 꺾여 오르기 시작한 단계의 처리량으로 읽는다
//   그 직전 단계의 처리량으로 부하 테스트(load-rps.js)를 돌린다
//   처음부터 목표를 넘는 API가 있으면 첫 단계에서 멈추므로 ABORT_EXCLUDE로 중단 대상에서 뺀다
//     예: -e ABORT_EXCLUDE=stock_all,stock_warehouse (P95 판정 결과는 그대로 남고, 5xx와 타임아웃 중단 조건은 유지)
//
// 한계 모드(ABORT_MODE=limit): KPI로는 멈추지 않고 서비스가 요청을 더 받아내지 못할 때까지 올린다
//   P95 목표는 판정 결과만 남기고, 아래 둘 중 하나를 넘으면 멈춘다 (둘 다 부하 시작부터의 누적값)
//     FAIL_RATE_LIMIT: 5xx와 타임아웃 비율
//     DROPPED_LIMIT: 보내지 못한 반복 수(dropped_iterations). VU가 모두 응답을 기다리느라 목표 처리량을 못 보내는 상태가 이어졌다는 뜻
//
// 세션: setup()에서 VU마다 쓸 세션을 초당 LOGIN_RATE건씩 미리 로그인해 둔다 (lib/tokens.js)
//   VU 상한(MAX_VUS)만큼 시작할 때 모두 만들어 두고(preAllocatedVUs = maxVUs) 실행 중에는 늘리지 않는다
//   VU가 모자라 목표 처리량을 못 맞추면 dropped_iterations로 드러나며, 이것이 도착률 방식의 정상 동작이다
//
// 환경 변수
//   START_RATE (50), STEP_RATE (50), STEP_DURATION (3m), MAX_RATE (1000), MAX_VUS (600, 읽기와 쓰기 비율대로 나눔)
//   ABORT_DELAY (1m, 부하 시작 직후 판정을 미루는 시간. setup 예상 시간을 더해 적용), ABORT_EXCLUDE (빈 값, 중단 대상에서 뺄 api 태그 목록)
//   ABORT_MODE (kpi, 한계까지 올릴 때 limit), FAIL_RATE_LIMIT (0.01), DROPPED_LIMIT (10000). 뒤의 둘은 limit 모드에서만 쓴다
//   LOGIN_POOL (MAX_VUS), LOGIN_RATE (5), SCALE (current), PAGE_SIZE (20)
import { kpiThresholds, intEnv, listEnv, durationMs } from './lib/config.js';
import { readIteration, writeIteration } from './lib/workload.js';
import { createSessionPool, poolSize, poolSetupSeconds } from './lib/tokens.js';

const START_RATE = intEnv('START_RATE', 50);
const STEP_RATE = intEnv('STEP_RATE', 50);
const STEP_DURATION = __ENV.STEP_DURATION || '3m';
const MAX_RATE = intEnv('MAX_RATE', 1000);
const MAX_VUS = intEnv('MAX_VUS', 600);
const ABORT_DELAY = __ENV.ABORT_DELAY || '1m';
const ABORT_MODE = __ENV.ABORT_MODE || 'kpi';
const FAIL_RATE_LIMIT = Number(__ENV.FAIL_RATE_LIMIT || 0.01);
const DROPPED_LIMIT = intEnv('DROPPED_LIMIT', 10000);
if (!['kpi', 'limit'].includes(ABORT_MODE)) {
  throw new Error(`ABORT_MODE는 kpi 또는 limit 이어야 합니다: ${ABORT_MODE}`);
}
const READ_SHARE = 0.8;
const READ_VUS = Math.max(1, Math.round(MAX_VUS * READ_SHARE));
const WRITE_VUS = Math.max(1, MAX_VUS - READ_VUS);
const POOL_SIZE = poolSize(READ_VUS + WRITE_VUS);
// k6는 중단 판정 지연을 setup을 포함한 테스트 시작부터 잰다
// setup(세션 풀 로그인)이 길면 부하가 시작되자마자 첫 응답 몇 개로 중단되므로 setup 예상 시간을 더한다
const ABORT_DELAY_SEC = Math.round(durationMs(ABORT_DELAY) / 1000) + poolSetupSeconds(POOL_SIZE);

// 단계마다 처리량을 바로 올리고 STEP_DURATION 동안 유지
function stages(share) {
  const list = [];
  for (let rate = START_RATE; rate <= MAX_RATE; rate += STEP_RATE) {
    const target = Math.max(1, Math.round(rate * share));
    list.push({ duration: '10s', target });
    list.push({ duration: STEP_DURATION, target });
  }
  return list;
}

function arrivalScenario(share, exec, vus) {
  return {
    executor: 'ramping-arrival-rate',
    exec,
    startRate: Math.max(1, Math.round(START_RATE * share)),
    timeUnit: '1s',
    preAllocatedVUs: vus,
    maxVUs: vus,
    stages: stages(share),
  };
}

// 중단 조건: kpi 모드는 P95 목표와 KPI 실패율, limit 모드는 FAIL_RATE_LIMIT과 DROPPED_LIMIT
function buildThresholds() {
  const delayAbortEval = `${ABORT_DELAY_SEC}s`;
  if (ABORT_MODE === 'kpi') {
    return kpiThresholds({ phase: 'main', abortOnFail: true, delayAbortEval, abortExclude: listEnv('ABORT_EXCLUDE') });
  }
  const thresholds = kpiThresholds({ phase: 'main' });
  thresholds['http_req_failed{scope:api,phase:main}'] = [{ threshold: `rate<${FAIL_RATE_LIMIT}`, abortOnFail: true, delayAbortEval }];
  thresholds.dropped_iterations = [{ threshold: `count<${DROPPED_LIMIT}`, abortOnFail: true, delayAbortEval }];
  return thresholds;
}

export const options = {
  setupTimeout: '15m',
  scenarios: {
    reads: arrivalScenario(READ_SHARE, 'reads', READ_VUS),
    writes: arrivalScenario(1 - READ_SHARE, 'writes', WRITE_VUS),
  },
  thresholds: buildThresholds(),
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  return createSessionPool(POOL_SIZE);
}

export function reads(data) {
  readIteration(data);
}

export function writes(data) {
  writeIteration(data, 'mixed');
}
