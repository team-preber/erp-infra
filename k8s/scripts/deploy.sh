#!/usr/bin/env bash
# 서비스 하나를 Helm으로 EKS에 배포(없으면 설치, 있으면 롤링 교체)하고 준비될 때까지 기다림
# 새 파드가 5분 안에 준비되지 않으면 이전 릴리스로 되돌리고 실패로 끝남 (Jenkins 빌드도 실패)
# 사용법: k8s/scripts/deploy.sh <서비스> <이미지 태그> [helm 추가 인자...]
#   예: k8s/scripts/deploy.sh user 61e7c1020c14
# 서비스: gateway, user, item, inventory, procurement, sales, web
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "사용법: $0 <서비스> <이미지 태그> [helm 추가 인자...]" >&2
  exit 1
fi

svc="$1"; tag="$2"; shift 2
K8S_DIR="$(cd "$(dirname "$0")/.." && pwd)"
values="$K8S_DIR/values/$svc.yaml"
[ -f "$values" ] || { echo "values 파일이 없습니다: $values" >&2; exit 1; }

helm upgrade --install "erp-$svc" "$K8S_DIR/charts/erp-service" \
  --namespace "${NAMESPACE:-erp}" \
  -f "$K8S_DIR/values/common.yaml" \
  -f "$values" \
  --set image.tag="$tag" \
  --wait --timeout 5m \
  --rollback-on-failure \
  "$@"
