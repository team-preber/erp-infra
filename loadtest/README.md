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
| `grafana/` | 데이터 소스와 대시보드 자동 등록. 대시보드 JSON은 `scripts/fetch-dashboards.sh`가 grafana.com에서 받음 |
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

## Grafana

- 주소: http://<측정 서버 고정 IP>:3000 (보안 그룹에서 허용한 IP만)
- 계정: admin, 비밀번호는 측정 서버 `/opt/erp-loadtest/.env` (레포에 없음)
- 폴더 `ERP 측정`의 대시보드
  - k6 Prometheus: testid, target으로 실행을 골라 처리량, 응답시간, 에러율 비교
  - Node Exporter Full: 서버 CPU, 메모리 (env=ec2 앱 서버, env=eks 노드, env=loadtest 측정 서버)
  - Cadvisor exporter: EC2 MVP 컨테이너별 사용량
  - Kubernetes Views (Global, Namespaces, Pods): EKS 파드 CPU, 메모리, 파드 수
  - Redis Dashboard for Prometheus Redis Exporter: Redis 메모리, 키 개수, 캐시 적중률, 명령 처리량
  - Kafka Exporter Overview: 토픽별 발행량, 소비량, 밀린 메시지 수. 메시지를 소비하는 앱이 있어야 표시됨
  - JVM (Micrometer): 서비스별 힙, GC, 스레드, 요청 수. 위쪽에서 서비스(application)와 instance를 고름

## 처음 구성 (참고)

- 측정 서버: `GRAFANA_ADMIN_PASSWORD=... sudo -E loadtest/scripts/setup.sh`
- EKS 에이전트: `helm upgrade --install eks-agent prometheus-community/prometheus --version 31.3.1 -n monitoring --create-namespace -f loadtest/eks-agent/values.yaml`
- 보안 그룹
  - `erp-loadtest-sg`: 3000(Grafana)과 22는 허용한 IP만, 9090(remote write)은 VPC 대역만
  - `erp-app-sg`: 9100, 9338은 `erp-loadtest-sg`에서만
- 측정 서버 IP가 바뀌면 지표를 보내는 두 곳의 주소를 모두 바꾼다
  - EKS: `eks-agent/values.yaml`의 remoteWrite 주소를 바꿔 다시 설치
  - EC2 MVP: `../deploy/compose.yml`의 `metrics-agent` remote_write 주소를 바꿔 `dev`에 머지 (Jenkins가 앱 서버에 배포)
