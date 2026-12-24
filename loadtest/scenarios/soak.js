// 내구 테스트 (TEST 5단계): 동시 사용자 250명을 오래 유지해 응답 시간 증가, 메모리 누수, 커넥션 고갈을 확인
//   기본 1시간, -e DURATION=2h 로 2시간까지. 예열 5분은 KPI 판정에서 뺀다
//   판정만 하고 중단하지 않음
//   임계점 기반: -e BREAKPOINT_RATE=<브레이크포인트에서 KPI를 지킨 마지막 단계의 처리량> 을 주면 사용자 수가 그 값의 1.6배가 된다
//     그 단계 처리량의 약 80%로, 한계 바로 아래에서 오래 버티는지 본다
//
// 환경 변수
//   BREAKPOINT_RATE (없음), VUS (250 또는 BREAKPOINT_RATE x 1.6), RAMP (1m), WARMUP (5m), DURATION (1h)
//   WRITE_PERCENT (20), THINK_MIN, THINK_MAX (1, 3초), SCALE (current), PAGE_SIZE (20)
import { setWarmup, durationMs, kpiThresholds, intEnv, loadDefault } from './lib/config.js';
import { hqUserIteration, branchUserIteration, userStages, splitUsers } from './lib/workload.js';

const VUS = intEnv('VUS', loadDefault(250, 1.6));
const RAMP = __ENV.RAMP || '1m';
const WARMUP = __ENV.WARMUP || '5m';
const DURATION = __ENV.DURATION || '1h';

const holdWarmupMs = Math.max(0, durationMs(WARMUP) - durationMs(RAMP));
const stageOptions = { ramp: RAMP, warmup: `${Math.round(holdWarmupMs / 1000)}s`, duration: DURATION };
const users = splitUsers(VUS);

setWarmup(durationMs(WARMUP));

export const options = {
  scenarios: {
    hq_users: { executor: 'ramping-vus', exec: 'hqUsers', startVUs: 0, stages: userStages(users.hq, stageOptions), gracefulRampDown: '30s' },
    branch_users: { executor: 'ramping-vus', exec: 'branchUsers', startVUs: 0, stages: userStages(users.branch, stageOptions), gracefulRampDown: '30s' },
  },
  thresholds: kpiThresholds({ phase: 'main' }),
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function hqUsers() {
  hqUserIteration();
}

export function branchUsers() {
  branchUserIteration();
}
