// 시나리오 공통 설정: 대상 주소, 데이터 규모, 요청 제한 시간, KPI 응답 시간 목표
import exec from 'k6/execution';

// 대상 주소는 반드시 지정한다 (run-k6.sh가 대상에 맞게 넣어 줌). 기본값을 두면 실수로 다른 환경에 쓰기 부하가 갈 수 있음
if (!__ENV.BASE_URL) {
  throw new Error('BASE_URL 환경 변수가 없습니다. 예: -e BASE_URL=https://dev.hyundaiparts.org');
}
export const BASE_URL = __ENV.BASE_URL.replace(/\/$/, '');
export const SCALE = __ENV.SCALE || 'current';
export const PAGE_SIZE = Number(__ENV.PAGE_SIZE || 20);
export const REQUEST_TIMEOUT = __ENV.REQUEST_TIMEOUT || '10s';

// 시드 계정 비밀번호 (seed-data/loadtest/README.md, 모든 시드 계정 공통)
export const SEED_PASSWORD = __ENV.SEED_PASSWORD || 'pass1234';

// KPI 정의서 3.1 API별 P95 목표(ms). 키는 요청의 api 태그
export const KPI_P95 = {
  auth_login: 500, // 로그인 및 토큰 발급
  auth_refresh: 500, // 토큰 재발급
  item_list: 300, // 부품 목록
  item_search: 300, // SKU 검색
  stock_warehouse: 300, // 창고별 재고 조회
  stock_all: 500, // 전사 재고 조회
  movement_6m: 500, // 부품별 최근 6개월 재고 이력
  movement_1y: 1000, // 부품별 최근 1년 재고 이력
  stock_adjust: 1000, // 재고 추가와 조정
  po_list: 500, // 구매 주문 목록
  po_detail: 500, // 구매 주문 상세
  po_receive: 1000, // 구매 입고
  so_list: 500, // 지점 발주 목록
  so_detail: 500, // 지점 발주 상세
  so_approve: 500, // 발주 승인 (이 시스템은 승인할 때 본사 출고까지 함께 처리)
  so_reject: 500, // 발주 반려
  so_receive: 1000, // 지점 입고 (도착 확인)
  dashboard: 2000, // 대시보드 집계
};

// 서버 오류와 타임아웃 비율 목표 (KPI 3.2, 0.1% 미만)
export const SERVER_ERROR_RATE = 0.001;

// 측정 구간 태그. 시나리오 시작부터 예열 시간(ms) 전 요청은 warmup, 이후는 main
//   setup(토큰 풀 로그인) 시간이 예열에 섞이지 않도록 테스트 시작이 아니라 시나리오 시작 시각을 기준으로 잰다
//   setup 요청은 phase:setup 태그를 직접 붙인다 (lib/tokens.js)
let warmupMs = 0;
export function setWarmup(ms) {
  warmupMs = ms;
}
export function currentPhase() {
  if (warmupMs <= 0) {
    return 'main';
  }
  return Date.now() - exec.scenario.startTime < warmupMs ? 'warmup' : 'main';
}

// '5m', '30s', '1h', '1h30m' 형식을 ms로 바꿈
export function durationMs(text) {
  let total = 0;
  const pattern = /(\d+)(ms|h|m|s)/g;
  let match = pattern.exec(text);
  while (match !== null) {
    const value = Number(match[1]);
    const unit = match[2];
    if (unit === 'h') total += value * 3600000;
    else if (unit === 'm') total += value * 60000;
    else if (unit === 's') total += value * 1000;
    else total += value;
    match = pattern.exec(text);
  }
  return total;
}

// KPI 목표를 k6 threshold로 만듦
//   phase: 'main'이면 예열 구간을 빼고 판정
//   abortOnFail: 브레이크포인트처럼 목표를 넘으면 바로 멈출 때 true
//   abortExclude: abortOnFail이어도 중단 대상에서 뺄 api 태그 목록 (P95 판정은 그대로 함)
//     5xx와 타임아웃 비율의 중단 조건은 항상 유지
export function kpiThresholds({ phase = null, abortOnFail = false, delayAbortEval = '1m', abortExclude = [] } = {}) {
  const suffix = phase ? `,phase:${phase}` : '';
  const rule = (expression, abort) => (abort ? { threshold: expression, abortOnFail: true, delayAbortEval } : expression);
  const thresholds = {
    [`http_req_failed{scope:api${suffix}}`]: [rule(`rate<${SERVER_ERROR_RATE}`, abortOnFail)],
  };
  Object.keys(KPI_P95).forEach((api) => {
    const abort = abortOnFail && !abortExclude.includes(api);
    thresholds[`http_req_duration{api:${api}${suffix}}`] = [rule(`p(95)<${KPI_P95[api]}`, abort)];
  });
  return thresholds;
}

// 쉼표로 구분한 환경 변수를 목록으로 (빈 값이면 빈 목록)
export function listEnv(name) {
  return (__ENV[name] || '').split(',').map((value) => value.trim()).filter((value) => value.length > 0);
}

export function intEnv(name, fallback) {
  const value = __ENV[name];
  return value === undefined || value === '' ? fallback : Number(value);
}

// 브레이크포인트 기준 처리량: breakpoint.js에서 KPI를 지킨 마지막 단계의 총 처리량(초당 반복 수)
//   예: 100 단계까지 통과하고 150 단계에서 멈췄으면 -e BREAKPOINT_RATE=100
//   이 값을 주면 load-rps, load-users, spike, soak의 부하 기본값을 이 값에 배수를 곱해 정한다
//   VUS, READ_RATE처럼 개별 환경 변수를 함께 주면 그 값이 우선이다
//   주지 않거나 0이면 KPI 정의서 2.2의 부하(동시 사용자 250명, 250 RPS)를 그대로 쓴다
export const BREAKPOINT_RATE = intEnv('BREAKPOINT_RATE', 0);

// 부하 기본값: BREAKPOINT_RATE가 있으면 그 값 x factor, 없으면 KPI 기본값
export function loadDefault(kpiDefault, factor) {
  return BREAKPOINT_RATE > 0 ? Math.max(1, Math.round(BREAKPOINT_RATE * factor)) : kpiDefault;
}
