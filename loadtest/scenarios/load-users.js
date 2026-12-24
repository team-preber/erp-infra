// 부하 테스트 3-1, 3-2: 동시 사용자 기반 (KPI 2.2 일반 부하, 확장 부하)
//   기본 250명(본사 50, 지점 200), 읽기 80% 쓰기 20%, 예열 5분 뒤 30분 측정
//   확장 부하: -e VUS=500
//   예열 구간(phase=warmup) 요청은 KPI 판정에서 뺀다
//   임계점 기반 부하: -e BREAKPOINT_RATE=<브레이크포인트에서 KPI를 지킨 마지막 단계의 처리량> 을 주면 사용자 수가 그 값의 2배가 된다
//     사용자 한 명은 반복 사이에 1~3초(평균 2초)를 쉬므로 초당 약 0.5번 반복한다. 그래서 2배의 사용자가 그 단계와 비슷한 처리량을 낸다
//     THINK_MIN, THINK_MAX를 바꾸면 이 계산이 맞지 않으므로 VUS를 직접 준다
//
// 환경 변수
//   BREAKPOINT_RATE (없음), VUS (250 또는 BREAKPOINT_RATE x 2), RAMP (1m), WARMUP (5m, 램프업 포함), DURATION (30m)
//   WRITE_PERCENT (20), THINK_MIN, THINK_MAX (1, 3초), SCALE (current), PAGE_SIZE (20)
import { setWarmup, durationMs, kpiThresholds, intEnv, loadDefault } from './lib/config.js';
import { hqUserIteration, branchUserIteration, userStages, splitUsers } from './lib/workload.js';

const VUS = intEnv('VUS', loadDefault(250, 2));
const RAMP = __ENV.RAMP || '1m';
const WARMUP = __ENV.WARMUP || '5m';
const DURATION = __ENV.DURATION || '30m';

const holdWarmupMs = Math.max(0, durationMs(WARMUP) - durationMs(RAMP));
const stageOptions = { ramp: RAMP, warmup: `${Math.round(holdWarmupMs / 1000)}s`, duration: DURATION };
const users = splitUsers(VUS);

setWarmup(durationMs(WARMUP));

export const options = {
  scenarios: {
    hq_users: {
      executor: 'ramping-vus',
      exec: 'hqUsers',
      startVUs: 0,
      stages: userStages(users.hq, stageOptions),
      gracefulRampDown: '30s',
    },
    branch_users: {
      executor: 'ramping-vus',
      exec: 'branchUsers',
      startVUs: 0,
      stages: userStages(users.branch, stageOptions),
      gracefulRampDown: '30s',
    },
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
