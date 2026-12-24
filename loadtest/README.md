# 부하 측정 환경 (erp-loadtest)

EC2 단일 서버 MVP(dev.hyundaiparts.org)와 EKS(hyundaiparts.org)에 같은 k6 시나리오를 보내 응답 성능을 비교한다.
부하 발생기(k6)와 지표 저장, 화면(Prometheus, Grafana)은 두 측정 대상과 분리된 전용 EC2 `erp-loadtest`에 둔다.

```
erp-loadtest (EC2, c7i.xlarge, 퍼블릭 서브넷)
  k6 ──요청──> 인터넷 ──> ALB ──> EKS 서비스 파드       (target=eks)
               인터넷 ──> EC2 앱 서버 nginx ──> 서비스   (target=ec2)
  k6 ──결과(remote write)──> Prometheus ──> Grafana
  EKS 에이전트(monitoring 네임스페이스) ──remote write──> Prometheus   (env=eks)
  앱 서버 metrics-agent(서비스 JVM 지표) ──remote write──> Prometheus  (env=ec2)
  Prometheus ──수집──> 앱 서버 node-exporter:9100, cadvisor:9338      (env=ec2)
```

## 구성

| 경로 | 내용 |
| --- | --- |
| `compose.yml` | 측정 서버의 Prometheus, Grafana, node-exporter |
| `prometheus/prometheus.yml` | EC2 MVP 수집 대상, 측정 서버 자신 |
| `grafana/` | 데이터 소스, 대시보드, Slack 알림 자동 등록. 공개 대시보드 JSON은 `scripts/fetch-dashboards.sh`가 grafana.com에서 받고, 직접 만들거나 고친 대시보드는 `grafana/dashboards/`에 둠 |
| `scripts/setup.sh` | 측정 서버 최초 설정 (Docker 설치, 대시보드 받기, 스택 기동) |
| `scripts/run-k6.sh` | 시나리오 실행 (`ec2` 또는 `eks`) |
| `scenarios/` | k6 시나리오. `smoke.js`는 파이프라인 확인용 |
| `eks-agent/values.yaml` | EKS 지표를 측정 서버로 보내는 에이전트(Helm). 서비스 JVM 지표는 `../k8s/values/common.yaml`의 `metrics.enabled`를 켜야 수집 |
| `../deploy/compose.yml`의 `node-exporter`, `cadvisor` | EC2 MVP 앱 서버 지표 수집기 |
| `../deploy/compose.yml`의 `metrics-agent` | EC2 MVP 서비스 JVM 지표를 측정 서버로 보내는 에이전트 |

## 측정 실행

```bash
# 측정 서버에서 (SSH 또는 SSM)
cd /opt/erp-loadtest
./scripts/run-k6.sh eks <시나리오.js>
./scripts/run-k6.sh ec2 <시나리오.js>
```

- 시나리오는 `BASE_URL` 환경변수로 대상 주소를 받는다 (`run-k6.sh`가 넣어 줌)
- 결과는 `target`(ec2, eks)과 `testid`(대상-시각) 태그로 Prometheus에 저장된다
- 응답시간 통계는 p95, p99, min, max, avg, med로 저장된다
- 두 대상은 번갈아, 동시에 돌리지 않는다
- 메모를 남기려면 `NOTE` 환경 변수를 준다: `sudo NOTE="시드 재적용 후" ./scripts/run-k6.sh ec2 breakpoint.js`

### 실행 기록 (results/)

`run-k6.sh` 가 실행마다 `results/` 에 기록을 남긴다 (레포에는 올리지 않음). threshold로 중단되거나 Ctrl+C로 끊어도 남는다.

| 경로 | 내용 |
| --- | --- |
| `results/<testid>-<시나리오>/console.log` | k6 터미널 출력 전체 |
| `results/<testid>-<시나리오>/summary.json` | k6 종료 요약 (`--summary-export`) |
| `results/<testid>-<시나리오>/meta.txt` | testid, 대상, 시나리오, k6 추가 인자, 메모, 시작과 종료 시각(서울), 소요 초, k6 종료 코드, 시나리오 파일 체크섬, Grafana 시간 범위(epoch ms) |
| `results/runs.csv` | 실행당 한 줄: 시작 시각, testid, 대상, 시나리오, 추가 인자, 소요 초, 종료 코드, 요청 수, 초당 요청 수, 실패율(%), 전체 P95(ms), 메모, 결과 폴더 |

- testid 는 서울 시각(`대상-YYYYMMDD-HHMMSS`)이다
- 종료 코드: 0 정상, 99 threshold 실패(중단 포함), 105 Ctrl+C 등 외부 중단
- sudo로 실행해도 결과는 실행한 사용자 소유로 바뀌어 sudo 없이 읽을 수 있다
- runs.csv 의 숫자는 summary.json 에서 뽑으며(python3 또는 jq), 뽑지 못하면 빈 칸이다
- 전체 P95와 요청 수에는 setup 로그인도 포함된다. API별 결과는 summary.json 이나 Grafana에서 본다

## Grafana

- 주소: http://<측정 서버 고정 IP>:3000 (보안 그룹에서 허용한 IP만)
- 계정: admin, 비밀번호는 측정 서버 `/opt/erp-loadtest/.env` (레포에 없음)
- 폴더 `ERP 측정`의 대시보드
  - k6 Prometheus: testid, target으로 실행을 골라 처리량, 응답시간, 에러율 비교
  - Node Exporter Full: 서버 CPU, 메모리 (env=ec2 앱 서버, env=eks 노드, env=loadtest 측정 서버)
  - Cadvisor exporter: EC2 MVP 컨테이너별 사용량
  - Kubernetes Views (Global, Namespaces, Pods): EKS 파드 CPU, 메모리, 파드 수
  - Redis Dashboard for Prometheus Redis Exporter: Redis 메모리, 키 개수, 캐시 적중률, 명령 처리량
  - Kafka Exporter Overview: 토픽별 발행량, 소비량, 밀린 메시지 수. 소비량과 밀린 메시지 수는 메시지를 소비하는 앱이 있어야 표시됨
  - JVM (Micrometer): 서비스별 힙, GC, 스레드, 요청 수. 위쪽에서 서비스(application)와 instance를 고름
  - Spring Boot Cache (3.x): 서비스와 캐시 이름별 적중률, 적중 수, 미적중 수. Redis 캐시와 캐시 통계를 켠 서비스만 표시되고, Redis 캐시는 Cache Size가 비어 있음
  - ERP 분산 락: `@DistributedLock`의 대기 시간, 보유 시간, 409와 503 건수, 지금 잡힌 락. 락을 한 번 이상 쓴 서비스만 표시됨
- Redis, Kafka, JVM, Spring Boot Cache, ERP 분산 락은 위쪽 `환경`에서 `ec2`(dev 서버)와 `eks`를 골라 본다. 이 5개는 레포의 JSON을 고쳐서 바꾼다

## Slack 알림

Grafana가 1분마다 지표를 확인해 Slack으로 알린다. 설정은 `grafana/provisioning/alerting/`에 있다.

| 알림 | 조건 |
| --- | --- |
| DLQ 유입 | `-dlt` 토픽에 최근 10분 안에 새 메시지가 들어옴 |
| Outbox 발행 실패 | 발행을 포기한 메시지가 1건 이상 |
| Outbox 발행 지연 | 가장 오래된 메시지가 120초 넘게 대기 |
| 지표 수집 실패 | 서비스나 `kafka-exporter`의 지표를 5분 넘게 받지 못함 |
| 지표 수집기 중단 | dev 서버의 서비스 또는 Kafka 지표가 하나도 들어오지 않음 |

- **측정 서버를 끄면 알림도 멈춘다.** 꺼진 동안 DLQ에 들어온 메시지는 다시 켜도 알리지 않을 수 있으므로 건수를 직접 확인한다.
- DLQ 메시지는 자동으로 다시 처리되지 않고 Kafka에 남으므로, DLQ 유입은 해결 메시지를 보내지 않는다.
- Outbox 알림은 erp-common 0.5.0 이상으로 배포된 서비스부터 동작한다.
- EKS는 DLQ와 Outbox 지표가 수집되면 함께 알린다. 지표 수집 실패와 중단은 dev 서버만 확인한다.
- 웹훅 주소는 측정 서버의 `.env`에만 둔다. 아래처럼 입력하면 터미널 기록에 남지 않는다.

```bash
cd /opt/erp-loadtest
read -rsp '웹훅 주소: ' url; echo
printf '\nSLACK_WEBHOOK_URL=%s\n' "$url" | sudo tee -a .env > /dev/null
unset url
sudo docker compose up -d grafana
```

알림 설정 파일만 바꿨을 때는 `sudo docker compose restart grafana`로 반영한다.

## 처음 구성 (참고)

- 측정 서버: `GRAFANA_ADMIN_PASSWORD=... SLACK_WEBHOOK_URL=... sudo -E loadtest/scripts/setup.sh`
- EKS 에이전트: `helm upgrade --install eks-agent prometheus-community/prometheus --version 31.3.1 -n monitoring --create-namespace -f loadtest/eks-agent/values.yaml`
- 보안 그룹
  - `erp-loadtest-sg`: 3000(Grafana)과 22는 허용한 IP만, 9090(remote write)은 VPC 대역만
  - `erp-app-sg`: 9100, 9338은 `erp-loadtest-sg`에서만
- 측정 서버 IP가 바뀌면 지표를 보내는 두 곳의 주소를 모두 바꾼다
  - EKS: `eks-agent/values.yaml`의 remoteWrite 주소를 바꿔 다시 설치
  - EC2 MVP: `../deploy/compose.yml`의 `metrics-agent` remote_write 주소를 바꿔 `dev`에 머지 (Jenkins가 앱 서버에 배포)
