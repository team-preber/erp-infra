#!/usr/bin/env bash
# grafana.com의 공개 대시보드를 받아 grafana/dashboards에 저장
# 환경(ec2, eks) 선택을 넣어 고친 대시보드는 레포에 있어 받지 않음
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
)

for entry in "${DASHBOARDS[@]}"; do
  read -r id name <<<"$entry"
  curl -fsSL "https://grafana.com/api/dashboards/${id}/revisions/latest/download" \
    | sed -E 's/\$\{DS[_-][A-Za-z0-9_-]+\}/prometheus/g' > "$DIR/${name}.json"
  echo "받음: ${name} (${id})"
done
