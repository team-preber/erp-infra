#!/usr/bin/env bash
# k6 시나리오 하나를 대상(ec2 또는 eks)에 실행하고 결과를 이 서버의 Prometheus로 보냄
# 사용법: loadtest/scripts/run-k6.sh <ec2|eks> <시나리오 파일(scenarios/ 기준)> [k6 추가 인자...]
#   예: loadtest/scripts/run-k6.sh eks smoke.js
# Grafana의 k6 대시보드에서 testid(대상-시각)로 실행 한 번씩 골라 볼 수 있음
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "사용법: $0 <ec2|eks> <시나리오 파일> [k6 추가 인자...]" >&2
  exit 1
fi

target="$1"; scenario="$2"; shift 2
case "$target" in
  ec2) base_url="https://dev.hyundaiparts.org" ;;
  eks) base_url="https://hyundaiparts.org" ;;
  *) echo "대상은 ec2 또는 eks 입니다: $target" >&2; exit 1 ;;
esac

LOADTEST_DIR="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$LOADTEST_DIR/scenarios/$scenario" ] || { echo "시나리오가 없습니다: scenarios/$scenario" >&2; exit 1; }
testid="${target}-$(date +%Y%m%d-%H%M%S)"
echo "대상 ${target} (${base_url}), 시나리오 ${scenario}, testid ${testid}"

docker run --rm --network host \
  -v "$LOADTEST_DIR/scenarios:/scenarios:ro" \
  -e BASE_URL="$base_url" \
  -e K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
  -e K6_PROMETHEUS_RW_TREND_STATS="p(95),p(99),min,max,avg,med" \
  grafana/k6:1.1.0 run \
  -o experimental-prometheus-rw \
  --tag target="$target" --tag testid="$testid" \
  "$@" "/scenarios/$scenario"
