# k6 시나리오

KPI 정의서(2.2 부하 테스트 조건, 3.1 API별 응답 시간, 3.2 시스템 처리 성능)와 TEST 계획(스모크, 브레이크포인트, 부하, 스파이크, 내구)에 맞춘 시나리오다.
대상 DB에는 `seed-data/loadtest` 의 시드가 들어 있어야 한다. 계정, 창고, 부품, 주문 번호는 그 시드 규칙을 그대로 쓴다.

## 파일

| 파일 | TEST 단계 | 내용 |
| --- | --- | --- |
| `smoke.js` | 파이프라인 확인 | 첫 화면 GET, 결과가 Prometheus와 Grafana에 쌓이는지 확인 |
| `smoke-api.js` | 1. 스모크 | 모든 업무 엔드포인트를 1 VU로 한 번씩 호출. 구매 주문, 지점 발주의 등록부터 입고, 승인, 반려, 취소, 도착 확인까지 한 번씩 |
| `breakpoint.js` | 2. 브레이크포인트 | 총 50 RPS에서 3분마다 50 RPS씩 올리다 KPI를 넘으면 멈춤. 처음부터 목표를 넘는 API는 `ABORT_EXCLUDE` 로 중단 대상에서 뺌. `ABORT_MODE=limit` 이면 KPI를 넘어도 서비스가 버틸 때까지 계속 올림 |
| `load-users.js` | 3-1, 3-2. 부하 | 동시 사용자 250명(본사 50, 지점 200), 500명은 `VUS=500` |
| `load-rps.js` | 3-3. 부하 | 읽기 200 RPS, 쓰기 50 RPS 고정 도착률. 입출고 단독 50 RPS도 이 파일로 |
| `spike.js` | 4. 스파이크 | 250명에서 1,000명으로 급증해 3분, 다시 250명 |
| `soak.js` | 5. 내구 | 250명 1시간, `DURATION=2h` 로 2시간 |
| `lib/config.js` | | 대상 주소, 규모, KPI 목표, threshold 생성 |
| `lib/seed.js` | | 시드 규칙(계정, 창고, 지점 취급 부품, 주문 번호 범위), 서울 날짜 |
| `lib/http.js` | | 요청 공통 처리(태그, 상태 코드 분류, 업무 거절 집계) |
| `lib/auth.js` | | 로그인 세션(로그인, 4분마다 재발급, 실패 시 몇 초 뒤 다시 로그인, setup 세션 넘겨받기) |
| `lib/tokens.js` | | 도착률 시나리오의 setup 세션 풀(초당 `LOGIN_RATE` 건씩 미리 로그인) |
| `lib/actions.js` | | 본사, 지점 사용자의 읽기와 쓰기 동작, 동작 비율 |
| `lib/workload.js` | | VU별 사용자 배정, 반복 함수, 단계 계산 |

## 실행

측정 서버에서 `scripts/run-k6.sh <ec2|eks> <시나리오> [k6 인자]` 로 실행한다. 환경 변수는 `-e 이름=값` 으로 넘긴다.

```bash
cd /opt/erp-loadtest

# 1. 스모크 (쓰기 포함, 몇 초)
./scripts/run-k6.sh ec2 smoke-api.js
# 조회만 확인할 때
./scripts/run-k6.sh ec2 smoke-api.js -e SMOKE_WRITES=0

# 2. 브레이크포인트 (KPI를 넘으면 자동 중단, 최대 약 60분)
./scripts/run-k6.sh ec2 breakpoint.js
# 처음부터 목표를 넘는 API(현재 전사 재고 약 6초)는 중단 대상에서 빼고 판정 결과만 남김
./scripts/run-k6.sh ec2 breakpoint.js -e ABORT_EXCLUDE=stock_all,stock_warehouse
# KPI와 상관없이 어디까지 버티는지 (실패율이나 못 보낸 반복 수가 한도를 넘으면 중단. 대상이 느려지거나 오류가 날 수 있음)
./scripts/run-k6.sh ec2 breakpoint.js -e ABORT_MODE=limit -e START_RATE=100 -e MAX_RATE=600

# 3-1. 동시 사용자 250명 (예열 5분 + 30분)
./scripts/run-k6.sh ec2 load-users.js
# 3-2. 동시 사용자 500명
./scripts/run-k6.sh ec2 load-users.js -e VUS=500
# 3-3. 목표 처리량 250 RPS (읽기 200, 쓰기 50)
./scripts/run-k6.sh ec2 load-rps.js
# 임계점 기반 부하: 브레이크포인트에서 KPI를 지킨 마지막 단계의 처리량으로 (아래 "임계점 기반 부하" 참고)
./scripts/run-k6.sh ec2 load-rps.js -e BREAKPOINT_RATE=100
./scripts/run-k6.sh ec2 load-users.js -e BREAKPOINT_RATE=100
# 입출고 단독 50 RPS (KPI 3.2 도전 과제)
./scripts/run-k6.sh ec2 load-rps.js -e READ_RATE=0 -e WRITE_RATE=50 -e WRITE_MODE=stock-io

# 4. 스파이크 (약 11분)
./scripts/run-k6.sh ec2 spike.js
./scripts/run-k6.sh ec2 spike.js -e BREAKPOINT_RATE=100

# 5. 내구 (1시간, 2시간은 DURATION=2h)
./scripts/run-k6.sh ec2 soak.js
./scripts/run-k6.sh ec2 soak.js -e DURATION=2h
./scripts/run-k6.sh ec2 soak.js -e BREAKPOINT_RATE=100
```

### 임계점 기반 부하

KPI 정의서의 부하(동시 사용자 250명, 250 RPS)는 대상 서버의 한계와 무관한 고정값이다. 한계가 그보다 낮은 서버에서는 모든 시나리오가 처음부터 무너져 비교할 값이 남지 않는다.
그래서 브레이크포인트 결과를 `BREAKPOINT_RATE` 하나로 넘기면 나머지 시나리오의 부하가 그 값에 맞춰진다.

- `BREAKPOINT_RATE` 는 breakpoint.js에서 KPI를 지킨 마지막 단계의 총 처리량(초당 반복 수)이다. 100 단계까지 통과하고 150 단계에서 멈췄으면 100
- 대상마다 따로 정한다. dev(EC2)와 운영(EKS)은 각자의 브레이크포인트 결과를 쓴다
- 개별 환경 변수(`VUS`, `READ_RATE` 등)를 함께 주면 그 값이 우선이다
- 주지 않으면 KPI 기본값 그대로다

| 시나리오 | 계산 | `BREAKPOINT_RATE=100` 일 때 | 근거 |
| --- | --- | --- | --- |
| `load-rps.js` | 읽기 x 0.8, 쓰기 x 0.2 | 읽기 80, 쓰기 20 RPS | 통과한 마지막 단계와 같은 처리량을 30분 유지 |
| `load-users.js` | 사용자 x 2 | 200명 | 사용자 한 명이 1~3초(평균 2초)를 쉬어 초당 약 0.5번 반복하므로 같은 처리량 |
| `spike.js` | 평소 x 2, 급증 x 8 | 200명에서 800명 | 평소는 위와 같고, 급증은 평소의 4배(기본값 250명과 1,000명의 비율) |
| `soak.js` | 사용자 x 1.6 | 160명 | 통과한 마지막 단계 처리량의 약 80%를 1시간 유지 |

- 사용자 수 계산은 반복 사이 대기가 기본값(1~3초)일 때만 맞다. `THINK_MIN`, `THINK_MAX` 를 바꾸면 `VUS` 를 직접 준다
- 응답이 느려지면 사용자 한 명의 반복 속도도 느려지므로 동시 사용자 시나리오의 실제 처리량은 계산보다 낮을 수 있다

- 1년 후 규모 시드를 넣은 DB에서는 모든 시나리오에 `-e SCALE=year1` 을 붙인다 (계정, 창고, 부품 범위가 바뀜)
- 짧게 확인할 때: `-e VUS=3 -e RAMP=10s -e WARMUP=20s -e DURATION=1m`, `-e READ_RATE=4 -e WRITE_RATE=1 -e WARMUP=20s -e DURATION=1m`
- 측정 서버 없이 다른 곳에서 돌릴 때 (결과는 콘솔 요약만 남음)

```bash
docker run --rm -v "$PWD/loadtest/scenarios:/scenarios:ro" -e BASE_URL=https://dev.hyundaiparts.org \
  grafana/k6:1.1.0 run /scenarios/smoke-api.js
```

## 환경 변수

| 이름 | 기본값 | 쓰는 곳 | 내용 |
| --- | --- | --- | --- |
| `BASE_URL` | 없음 (필수) | 모두 | 대상 주소. run-k6.sh가 대상에 맞게 넣어 줌. 없으면 실행을 멈춤 |
| `SCALE` | `current` | 모두 | 시드 규모 (`current`, `year1`) |
| `PAGE_SIZE` | `20` | 모두 | 목록 페이지 크기 (서버 최대 50) |
| `REQUEST_TIMEOUT` | `10s` | 모두 | 요청 제한 시간. 넘으면 타임아웃으로 실패 집계 |
| `REFRESH_AFTER_SEC` | `240` | 모두 | 토큰 재발급 주기 (Access Token 만료 5분) |
| `BREAKPOINT_RATE` | 없음 | load-rps, load-users, spike, soak | 브레이크포인트에서 KPI를 지킨 마지막 단계의 처리량. 주면 아래 부하 기본값이 이 값에 맞춰짐 ("임계점 기반 부하" 참고) |
| `VUS` | `250` 또는 `BREAKPOINT_RATE` x 2 (soak은 x 1.6) | load-users, soak | 동시 사용자 수. 본사 20%, 지점 80%로 나눔 |
| `RAMP`, `WARMUP`, `DURATION` | `1m`, `5m`, `30m` (soak은 `1h`) | load-users, soak | 램프업, 예열(램프업 포함), 측정 시간 |
| `WRITE_PERCENT` | `20` | load-users, spike, soak | 반복 중 쓰기 비율 |
| `THINK_MIN`, `THINK_MAX` | `1`, `3` | load-users, spike, soak | 반복 사이 대기(초) |
| `READ_RATE`, `WRITE_RATE` | `200`, `50` 또는 `BREAKPOINT_RATE` x 0.8, x 0.2 | load-rps | 초당 읽기, 쓰기 반복 수 |
| `WRITE_MODE` | `mixed` | load-rps | `stock-io` 이면 입출고 동작만 |
| `MAX_VUS` | `600` | load-rps, breakpoint | VU 상한. 읽기와 쓰기 비율대로 나누고 시작할 때 모두 만들어 둠(실행 중에는 늘리지 않음) |
| `LOGIN_POOL` | `MAX_VUS` | load-rps, breakpoint | setup에서 미리 만들 세션 수(VU 번호와 1대1). 시드 계정 수를 넘지 않음 |
| `LOGIN_RATE` | `5` | load-rps, breakpoint | setup 로그인 속도(초당 건수). 600 VU면 본사 관리자 세션을 더해 약 2분 반 |
| `START_RATE`, `STEP_RATE`, `STEP_DURATION`, `MAX_RATE` | `50`, `50`, `3m`, `1000` | breakpoint | 시작 처리량, 증가 폭, 단계 시간, 최대 처리량 |
| `ABORT_DELAY` | `1m` | breakpoint | 부하 시작 직후 중단 판정을 미루는 시간. k6는 이 지연을 setup 포함 테스트 시작부터 재므로 세션 풀 setup 예상 시간(로그인 건수 / LOGIN_RATE x 1.5)을 더해 적용 |
| `ABORT_EXCLUDE` | 빈 값 | breakpoint | 쉼표로 구분한 api 태그 목록. P95 판정은 하되 중단 대상에서만 뺌 (5xx와 타임아웃 중단 조건은 유지). 예: `stock_all,stock_warehouse` |
| `ABORT_MODE` | `kpi` | breakpoint | `limit` 이면 P95 목표는 판정만 하고 `FAIL_RATE_LIMIT`, `DROPPED_LIMIT` 을 넘을 때만 멈춤 |
| `FAIL_RATE_LIMIT` | 0.01 | breakpoint | `ABORT_MODE=limit` 의 중단 조건. 5xx와 타임아웃의 누적 비율 |
| `DROPPED_LIMIT` | 10000 | breakpoint | `ABORT_MODE=limit` 의 중단 조건. VU가 모자라 보내지 못한 반복(`dropped_iterations`)의 누적 수 |
| `BASE_VUS`, `SPIKE_VUS` | `250`, `1000` 또는 `BREAKPOINT_RATE` x 2, x 8 | spike | 평소 인원, 급증 인원 |
| `STEADY`, `SPIKE`, `RECOVERY`, `SPIKE_RAMP` | `3m`, `3m`, `3m`, `10s` | spike | 각 구간 시간, 급증과 복귀에 걸리는 시간 |
| `SMOKE_WRITES` | `1` | smoke-api | `0` 이면 조회만 |
| `SAGA_WAIT` | `60` | smoke-api | 재고 반영 요청이 202(접수)로 답했을 때 끝나기를 기다리는 최대 시간(초) |

## 판정 기준

- API별 P95 목표(KPI 3.1)는 `http_req_duration{api:<이름>}` threshold로 판정한다

| api 태그 | 대상 | 목표 |
| --- | --- | --- |
| `auth_login`, `auth_refresh` | 로그인, 토큰 재발급 | 500ms |
| `item_list`, `item_search` | 부품 목록, SKU 검색 | 300ms |
| `stock_warehouse` | 창고별 재고 | 300ms |
| `stock_all` | 전사 재고 | 500ms |
| `movement_6m`, `movement_1y` | 부품별 6개월, 1년 재고 이력 | 500ms, 1초 |
| `stock_adjust` | 재고 조정 | 1초 |
| `po_list`, `po_detail` | 구매 주문 목록, 상세 | 500ms |
| `po_receive` | 구매 입고 | 1초 |
| `so_list`, `so_detail` | 지점 발주 목록, 상세 | 500ms |
| `so_approve`, `so_reject` | 발주 승인(본사 출고 포함), 반려 | 500ms |
| `so_receive` | 지점 입고(도착 확인) | 1초 |
| `dashboard` | 본사 대시보드, 지점 현장 출고 현황 | 2초 |

- 목표가 없는 요청(`po_create`, `po_confirm`, `so_create`, `so_cancel`, `field_outbound`, `stock_current` 등)도 태그별로 결과에 남는다
- 실패(`http_req_failed`)는 5xx와 타임아웃만 센다. 목표는 0.1% 미만
- 409(재고 부족, 상태 불일치, 버전 충돌)는 정상적인 업무 거절이라 실패에서 빼고 `business_rejects` 에 `api`, `code` 태그로 따로 센다
- 409 외의 4xx는 `unexpected_4xx` 에 센다. 시나리오나 권한 문제이므로 0이어야 한다
- 쓰기 대상이 없어 만드는 동작으로 바꾼 횟수는 `write_fallbacks`
- 도착률 시나리오에서 세션 풀에 자기 세션이 없어 VU가 직접 로그인한 횟수는 `lazy_logins`, 로그인하지 못해 요청을 보내지 않은 횟수는 `session_unavailable`
- setup 로그인은 `phase:setup` 태그가 붙어 KPI 판정에서 빠진다
- load-users, load-rps, soak은 예열 구간 요청에 `phase:warmup` 태그가 붙고 threshold는 `phase:main` 만 본다
- breakpoint만 threshold를 넘으면 바로 멈춘다(abortOnFail). `ABORT_EXCLUDE` 에 적은 api와 `ABORT_MODE=limit` 의 P95 목표는 판정만 한다. 나머지 시나리오는 판정만 한다
- breakpoint는 판정 유예(ABORT_DELAY)가 끝난 직후에는 표본이 적어 한두 건의 느린 응답으로 멈출 수 있다. k6 threshold에는 최소 표본 수 조건이 없어 유예 시간으로만 조절한다
- breakpoint의 중단 판정은 테스트 시작부터의 누적 P95라서 실제로 꺾인 시점보다 늦게 멈춘다. 임계점은 중단 시각이 아니라 Grafana에서 P95가 꺾여 오르기 시작한 단계의 처리량으로 읽는다
- 도착률 시나리오(breakpoint, load-rps)는 VU 상한을 넘겨 늘리지 않는다. VU가 모자라 목표 처리량을 못 맞추면 `dropped_iterations` 로 드러나며, 이것이 도착률 방식의 정상 동작이다

## 사용자와 동작

- VU 번호로 시드 계정에 배정한다. 계정 수(본사 100, 지점 800)를 넘으면 순환한다
- 로그인 방식
  - 동시 사용자 시나리오(load-users, soak, spike)는 VU가 처음 일할 때 직접 로그인한다. 250명을 1분에 걸쳐 올리면 램프업 동안 초당 약 4건 로그인이 생긴다. 스파이크는 급증 구간(10초)에 새 VU의 로그인이 몰리는 것까지 포함해 본다
  - 도착률 시나리오(breakpoint, load-rps)는 응답이 느려질 때 VU를 늘리며 새 VU마다 로그인하면 로그인 폭주(BCrypt, 로그인 이력, Refresh Token 저장)로 서버가 막힌다. 그래서 setup()에서 VU마다 쓸 세션을 초당 `LOGIN_RATE` 건씩 미리 로그인해 두고, VU는 자기 번호의 세션(Access Token, Refresh Token 쿠키)을 넘겨받아 로그인 없이 시작한다. 이후 재발급은 4분마다 같은 방식으로 한다
  - 로그인에 실패하면 바로 재시도하지 않고 2~5초 뒤에 다시 시도한다
- 지점 사용자는 지점 전체에 고르게 퍼진다. n번째 지점 사용자는 지점 ((n - 1) % 지점 수) + 1 의 자리 floor((n - 1) / 지점 수) % 10 계정이다 (자리 0이 점장). 지점 사용자 200명이면 지점 80곳 모두에 2~3명씩
- 스모크는 BR0001(지점 1 점장), BR0002(지점 1 직원)를 고정으로 쓴다
- 본사 관리자 전용 동작(발주 승인, 반려, 재고 조정)은 같은 10명 묶음의 관리자 계정(`HQ001`, `HQ011` 등)으로 호출한다
- 읽기 동작은 요청 하나다. 쓰기 동작은 화면 흐름처럼 목록, 상세를 조회한 뒤 쓰기 요청 하나를 보낸다

| 사용자 | 읽기 (비율) | 쓰기 (비율) |
| --- | --- | --- |
| 본사 | 부품 목록 20, SKU 검색 10, 전사 재고 15, 창고별 재고 10, 이력 6개월 8, 이력 1년 4, 구매 주문 목록 10, 상세 8, 발주 목록 5, 상세 5, 대시보드 5 | 구매 주문 등록과 확정 25, 구매 입고 25, 발주 승인 30, 반려 5, 재고 조정 15 |
| 지점 | 부품 목록 20, SKU 검색 10, 내 창고 재고 25, 이력 6개월 8, 이력 1년 4, 발주 목록 13, 상세 15, 현장 출고 현황 5 | 발주 등록 40, 도착 확인 30, 취소 5, 현장 출고 25 |

- 입출고 단독(`WRITE_MODE=stock-io`): 본사는 구매 입고 50, 발주 승인 50, 지점은 도착 확인 60, 현장 출고 40
- 시드의 진행 중 주문만으로는 30분을 버티지 못하므로 구매 주문, 지점 발주를 직접 만들어 흐름을 이어 간다
- 승인할 발주, 입고할 주문이 없으면 등록으로 바꾸고 `write_fallbacks` 에 센다

## 실행 사이 초기화와 대사

쓰기가 있는 시나리오는 DB를 바꾼다. 회차마다 같은 조건으로 재려면 다음 순서로 한다.

1. 시나리오 실행
2. 정합성 확인 (violations 모두 0, 세 DB 합계 일치)

```bash
cd seed-data/loadtest
./apply.sh current <접속 정보 파일> docker --check-only
```

3. 다음 회차 전에 시드 다시 넣기: `./apply.sh current <접속 정보 파일> docker`

## 범위 밖

- KPI 4.2 동시성 시나리오(같은 재고 동시 입출고, 중복 요청)는 이 폴더에 없다
- KPI 6.1 장애 시나리오(서비스 중단, 응답 유실 등)는 파드나 컨테이너를 내리는 작업이라 k6 시나리오로 만들지 않았다
- 비밀번호 변경, 관리자 계정 관리, 부품, 분류, 창고, 공급사 마스터 등록과 수정은 시드 규칙을 깨므로 스모크에서도 호출하지 않는다

## 결과 기록

| 시나리오 | 대상 | 규모 | testid | 처리량 | 5xx, 타임아웃 | 목표 초과 API | 비고 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| smoke-api | | | | | | | |
| breakpoint | | | | | | | |
| load-users 250 | | | | | | | |
| load-users 500 | | | | | | | |
| load-rps 250 RPS | | | | | | | |
| spike | | | | | | | |
| soak | | | | | | | |
