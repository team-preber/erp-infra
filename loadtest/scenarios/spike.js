// 스파이크 테스트 (TEST 4단계): 짧은 시간의 트래픽 폭증을 버티는지 확인
//   동시 사용자 250명 유지, 1,000명으로 급증해 3분 유지, 다시 250명으로 내려 회복을 확인
//   본사 20%, 지점 80%, 읽기 80% 쓰기 20%. 1,000명은 시드 계정 수를 넘으므로 계정을 순환해 씀
//   임계점 기반: -e BREAKPOINT_RATE=<브레이크포인트에서 KPI를 지킨 마지막 단계의 처리량> 을 주면
//     평소 인원은 그 값의 2배(그 단계와 비슷한 처리량), 급증 인원은 8배(평소의 4배, 기본값 250명과 1,000명의 비율과 같음)가 된다
//
// 환경 변수
//   BREAKPOINT_RATE (없음), BASE_VUS (250 또는 BREAKPOINT_RATE x 2), SPIKE_VUS (1000 또는 BREAKPOINT_RATE x 8)
//   STEADY (3m), SPIKE (3m), RECOVERY (3m), SPIKE_RAMP (10s)
//   WRITE_PERCENT (20), THINK_MIN, THINK_MAX (1, 3초), SCALE (current), PAGE_SIZE (20)
import { kpiThresholds, intEnv, loadDefault } from './lib/config.js';
import { hqUserIteration, branchUserIteration, splitUsers } from './lib/workload.js';

const BASE_VUS = intEnv('BASE_VUS', loadDefault(250, 2));
const SPIKE_VUS = intEnv('SPIKE_VUS', loadDefault(1000, 8));
const STEADY = __ENV.STEADY || '3m';
const SPIKE = __ENV.SPIKE || '3m';
const RECOVERY = __ENV.RECOVERY || '3m';
const SPIKE_RAMP = __ENV.SPIKE_RAMP || '10s';

const base = splitUsers(BASE_VUS);
const spike = splitUsers(SPIKE_VUS);

function stages(baseTarget, spikeTarget) {
  return [
    { duration: '1m', target: baseTarget },
    { duration: STEADY, target: baseTarget },
    { duration: SPIKE_RAMP, target: spikeTarget },
    { duration: SPIKE, target: spikeTarget },
    { duration: SPIKE_RAMP, target: baseTarget },
    { duration: RECOVERY, target: baseTarget },
    { duration: '30s', target: 0 },
  ];
}

export const options = {
  scenarios: {
    hq_users: { executor: 'ramping-vus', exec: 'hqUsers', startVUs: 0, stages: stages(base.hq, spike.hq), gracefulRampDown: '30s' },
    branch_users: { executor: 'ramping-vus', exec: 'branchUsers', startVUs: 0, stages: stages(base.branch, spike.branch), gracefulRampDown: '30s' },
  },
  // 급증 구간에서는 목표를 넘을 수 있으므로 판정만 하고 중단하지 않음. 회복 여부는 Grafana에서 시간대별로 본다
  thresholds: kpiThresholds(),
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function hqUsers() {
  hqUserIteration();
}

export function branchUsers() {
  branchUserIteration();
}
