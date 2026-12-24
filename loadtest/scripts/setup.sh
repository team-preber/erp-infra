#!/usr/bin/env bash
# 측정 서버 최초 설정: Docker 설치, 대시보드 받기, 스택 기동
# 사용법: GRAFANA_ADMIN_PASSWORD=... SLACK_WEBHOOK_URL=... sudo -E loadtest/scripts/setup.sh
set -euo pipefail
LOADTEST_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

"$LOADTEST_DIR/scripts/fetch-dashboards.sh"

# Grafana 비밀번호는 레포에 두지 않고 이 서버의 .env에만 저장
if [ ! -f "$LOADTEST_DIR/.env" ]; then
  : "${GRAFANA_ADMIN_PASSWORD:?GRAFANA_ADMIN_PASSWORD 값이 필요합니다}"
  umask 077
  echo "GRAFANA_ADMIN_PASSWORD=${GRAFANA_ADMIN_PASSWORD}" > "$LOADTEST_DIR/.env"
fi

# Slack 웹훅 주소도 .env에만 저장. 이미 값이 있으면 그대로 둠
if ! grep -q '^SLACK_WEBHOOK_URL=.' "$LOADTEST_DIR/.env"; then
  : "${SLACK_WEBHOOK_URL:?SLACK_WEBHOOK_URL 값이 필요합니다}"
  # 마지막 줄에 줄바꿈이 없어도 앞 값에 붙지 않게 줄을 바꾸고 씀
  printf '\nSLACK_WEBHOOK_URL=%s\n' "$SLACK_WEBHOOK_URL" >> "$LOADTEST_DIR/.env"
fi

docker compose -f "$LOADTEST_DIR/compose.yml" --env-file "$LOADTEST_DIR/.env" up -d
docker compose -f "$LOADTEST_DIR/compose.yml" ps
