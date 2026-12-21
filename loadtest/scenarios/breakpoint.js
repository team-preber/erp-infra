// 브레이크포인트 테스트 (TEST 2단계): 처리량을 계단식으로 올려 시스템 임계점을 찾음
//   총 50 RPS(읽기 80%, 쓰기 20%)에서 시작해 3분마다 50 RPS씩 올림
//   API별 P95 목표를 넘거나 5xx와 타임아웃이 0.1%를 넘으면 바로 멈춤(abortOnFail)
//   멈춘 시각의 단계가 임계점. 그 직전 단계의 처리량으로 부하 테스트(load-rps.js)를 돌린다
//   처음부터 목표를 넘는 API가 있으면 첫 단계에서 멈추므로 ABORT_EXCLUDE로 중단 대상에서 뺀다
//     예: -e ABORT_EXCLUDE=stock_all,stock_warehouse (P95 판정 결과는 그대로 남고, 5xx와 타임아웃 중단 조건은 유지)
//
// 환경 변수
//   START_RATE (50), STEP_RATE (50), STEP_DURATION (3m), MAX_RATE (1000), MAX_VUS (2000)
//   ABORT_DELAY (1m, 시작 직후 판정을 미루는 시간), ABORT_EXCLUDE (빈 값, 중단 대상에서 뺄 api 태그 목록)
//   SCALE (current), PAGE_SIZE (20)
import { kpiThresholds, intEnv, listEnv } from './lib/config.js';
import { readIteration, writeIteration } from './lib/workload.js';

const START_RATE = intEnv('START_RATE', 50);
const STEP_RATE = intEnv('STEP_RATE', 50);
const STEP_DURATION = __ENV.STEP_DURATION || '3m';
const MAX_RATE = intEnv('MAX_RATE', 1000);
const MAX_VUS = intEnv('MAX_VUS', 2000);
const ABORT_DELAY = __ENV.ABORT_DELAY || '1m';
const READ_SHARE = 0.8;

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

function arrivalScenario(share, exec) {
  return {
    executor: 'ramping-arrival-rate',
    exec,
    startRate: Math.max(1, Math.round(START_RATE * share)),
    timeUnit: '1s',
    preAllocatedVUs: Math.max(10, Math.round(START_RATE * share * 2)),
    maxVUs: Math.round(MAX_VUS * share),
    stages: stages(share),
  };
}

export const options = {
  scenarios: {
    reads: arrivalScenario(READ_SHARE, 'reads'),
    writes: arrivalScenario(1 - READ_SHARE, 'writes'),
  },
  thresholds: kpiThresholds({ abortOnFail: true, delayAbortEval: ABORT_DELAY, abortExclude: listEnv('ABORT_EXCLUDE') }),
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function reads() {
  readIteration();
}

export function writes() {
  writeIteration('mixed');
}
