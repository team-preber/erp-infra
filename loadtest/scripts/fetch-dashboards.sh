#!/usr/bin/env bash
# grafana.com의 공개 대시보드를 받아 grafana/dashboards에 저장
# 데이터 소스 입력값(${DS_...})을 provisioning의 Prometheus uid로 바꿔 바로 열리게 함
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)/grafana/dashboards"
mkdir -p "$DIR"

# id 파일이름
DASHBOARDS=(
  "19665 k6-prometheus"          # k6 결과 (처리량, 응답시간, 에러율, 가상 사용자)
  "1860 node-exporter-full"      # 서버 CPU, 메모리, 네트워크 (EC2 MVP, 측정 서버, EKS 노드)
  "14282 cadvisor"               # EC2 MVP 컨테이너별 사용량
  "15757 k8s-views-global"       # EKS 클러스터 전체
  "15758 k8s-views-namespaces"   # EKS 네임스페이스(erp)별 파드
  "15760 k8s-views-pods"         # EKS 파드별 CPU, 메모리
  "763 redis"                    # Redis 메모리, 키 개수, 캐시 적중률
  "7589 kafka"                   # Kafka 토픽별 발행량, 소비량, 밀린 메시지 수 (소비량은 소비하는 앱이 있어야 표시됨)
  "4701 jvm-micrometer"          # 서비스별 JVM 힙, GC, 스레드 (erp-common 0.4.0 이상으로 배포된 서비스)
  "21303 spring-cache"           # 서비스, 캐시 이름별 적중률 (Redis 캐시와 캐시 통계를 켠 서비스)
)

for entry in "${DASHBOARDS[@]}"; do
  read -r id name <<<"$entry"
  curl -fsSL "https://grafana.com/api/dashboards/${id}/revisions/latest/download" \
    | sed -E 's/\$\{DS[_-][A-Za-z0-9_-]+\}/prometheus/g' > "$DIR/${name}.json"
  echo "받음: ${name} (${id})"
done

# ec2와 eks 지표가 함께 들어오는 대시보드에 환경 선택 추가
"$(dirname "$0")/add-env.py" "$DIR"/{redis,kafka,jvm-micrometer,spring-cache}.json
echo "환경 선택 추가: redis, kafka, jvm-micrometer, spring-cache"
