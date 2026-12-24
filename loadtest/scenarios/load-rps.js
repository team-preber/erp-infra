// 부하 테스트 3-3: 목표 처리량 기반 (KPI 2.2 처리량 목표, 3.2 혼합 부하 처리량)
//   읽기 200 RPS, 쓰기 50 RPS(총 250 RPS)를 고정 도착률로 보냄
//   읽기 반복 한 번은 요청 하나, 쓰기 반복 한 번은 쓰기 요청 하나와 그에 필요한 목록, 상세 조회
//   예열 5분 동안 목표 도착률까지 올린 뒤 30분 측정. 예열 구간은 KPI 판정에서 뺀다
//   TEST 3단계(임계점 기반 부하)는 -e BREAKPOINT_RATE=<브레이크포인트에서 KPI를 지킨 마지막 단계의 처리량> 으로 준다
//     읽기는 그 값의 80%, 쓰기는 20%가 되어 그 단계와 같은 처리량을 30분 유지한다 (예: 100이면 읽기 80, 쓰기 20)
//     READ_RATE, WRITE_RATE를 직접 주면 그 값이 우선이다
//   입출고 단독 처리량(KPI 3.2, 50 RPS): -e READ_RATE=0 -e WRITE_RATE=50 -e WRITE_MODE=stock-io
//
// 세션: setup()에서 VU마다 쓸 세션을 초당 LOGIN_RATE건씩 미리 로그인해 둔다 (lib/tokens.js)
//   VU 상한(MAX_VUS)만큼 시작할 때 모두 만들어 두고(preAllocatedVUs = maxVUs) 실행 중에는 늘리지 않는다
//   VU가 모자라 목표 처리량을 못 맞추면 dropped_iterations로 드러나며, 이것이 도착률 방식의 정상 동작이다
//
// 환경 변수
//   BREAKPOINT_RATE (없음), READ_RATE (200 또는 BREAKPOINT_RATE x 0.8), WRITE_RATE (50 또는 BREAKPOINT_RATE x 0.2)
//   WRITE_MODE (mixed 또는 stock-io)
//   WARMUP (5m), DURATION (30m), MAX_VUS (600, 읽기와 쓰기 처리량 비율대로 나눔)
//   LOGIN_POOL (MAX_VUS), LOGIN_RATE (5), SCALE (current), PAGE_SIZE (20)
import { setWarmup, durationMs, kpiThresholds, intEnv, loadDefault } from './lib/config.js';
import { readIteration, writeIteration } from './lib/workload.js';
import { createSessionPool, poolSize } from './lib/tokens.js';

const READ_RATE = intEnv('READ_RATE', loadDefault(200, 0.8));
const WRITE_RATE = intEnv('WRITE_RATE', loadDefault(50, 0.2));
const WRITE_MODE = __ENV.WRITE_MODE || 'mixed';
const WARMUP = __ENV.WARMUP || '5m';
const DURATION = __ENV.DURATION || '30m';
const MAX_VUS = intEnv('MAX_VUS', 600);
const TOTAL_RATE = Math.max(1, READ_RATE + WRITE_RATE);
const READ_VUS = READ_RATE > 0 ? Math.max(1, Math.round((MAX_VUS * READ_RATE) / TOTAL_RATE)) : 0;
const WRITE_VUS = WRITE_RATE > 0 ? Math.max(1, MAX_VUS - READ_VUS) : 0;

setWarmup(durationMs(WARMUP));

function arrivalScenario(rate, exec, vus) {
  return {
    executor: 'ramping-arrival-rate',
    exec,
    startRate: 0,
    timeUnit: '1s',
    preAllocatedVUs: vus,
    maxVUs: vus,
    stages: [
      { duration: WARMUP, target: rate },
      { duration: DURATION, target: rate },
    ],
  };
}

const scenarios = {};
if (READ_RATE > 0) {
  scenarios.reads = arrivalScenario(READ_RATE, 'reads', READ_VUS);
}
if (WRITE_RATE > 0) {
  scenarios.writes = arrivalScenario(WRITE_RATE, 'writes', WRITE_VUS);
}

export const options = {
  setupTimeout: '15m',
  scenarios,
  thresholds: Object.assign(kpiThresholds({ phase: 'main' }), {
    // 목표 도착률을 못 맞춘 반복(VU 부족)이 있으면 처리량 목표 미달
    dropped_iterations: ['count<1'],
  }),
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  return createSessionPool(poolSize(READ_VUS + WRITE_VUS));
}

export function reads(data) {
  readIteration(data);
}

export function writes(data) {
  writeIteration(data, WRITE_MODE);
}
