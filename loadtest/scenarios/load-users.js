// 부하 테스트 3-1, 3-2: 동시 사용자 기반 (KPI 2.2 일반 부하, 확장 부하)
//   기본 250명(본사 50, 지점 200), 읽기 80% 쓰기 20%, 예열 5분 뒤 30분 측정
//   확장 부하: -e VUS=500
//   예열 구간(phase=warmup) 요청은 KPI 판정에서 뺀다
//
// 환경 변수
//   VUS (250), RAMP (1m), WARMUP (5m, 램프업 포함), DURATION (30m)
//   WRITE_PERCENT (20), THINK_MIN, THINK_MAX (1, 3초), SCALE (current), PAGE_SIZE (20)
import { setWarmup, durationMs, kpiThresholds, intEnv } from './lib/config.js';
import { hqUserIteration, branchUserIteration, userStages, splitUsers } from './lib/workload.js';

const VUS = intEnv('VUS', 250);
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
