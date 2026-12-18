#!/usr/bin/env bash
# 서비스 하나를 지정한 이미지 태그로 교체 배포한다.
# 사용법: deploy.sh <서비스> <이미지 태그 12자리>
# 예시:   deploy.sh erp-web 0123456789ab
# Jenkins Deploy 단계가 SSH로 호출하며, 롤백은 이전 태그로 다시 실행하면 된다.
set -euo pipefail
cd "$(dirname "$0")"

SERVICE="${1:?서비스 이름이 필요합니다}"
TAG="${2:?이미지 태그가 필요합니다}"

case "$SERVICE" in
  erp-discovery)   KEY=DISCOVERY_TAG ;;
  erp-gateway)     KEY=GATEWAY_TAG ;;
  erp-user)        KEY=USER_TAG ;;
  erp-item)        KEY=ITEM_TAG ;;
  erp-inventory)   KEY=INVENTORY_TAG ;;
  erp-procurement) KEY=PROCUREMENT_TAG ;;
  erp-sales)       KEY=SALES_TAG ;;
  erp-web)         KEY=WEB_TAG ;;
  *) echo "알 수 없는 서비스: $SERVICE" >&2; exit 1 ;;
esac

if [[ ! "$TAG" =~ ^[0-9a-f]{12}$ ]]; then
  echo "태그 형식 오류(커밋 SHA 12자리여야 함): $TAG" >&2
  exit 1
fi

if ! grep -q "^${KEY}=" .env; then
  echo ".env에 ${KEY} 항목이 없습니다" >&2
  exit 1
fi

# 두 빌드가 동시에 .env를 고치지 않도록 잠금
exec 9>/tmp/erp-deploy.lock
flock 9

PREV="$(grep "^${KEY}=" .env | cut -d= -f2-)"
sed -i "s/^${KEY}=.*/${KEY}=${TAG}/" .env

# erp-web은 web 프로필에 속하므로 프로필을 항상 켜 둔다
docker compose --profile web pull "$SERVICE"
docker compose --profile web up -d --no-deps "$SERVICE"

echo "${SERVICE}: ${PREV:-없음} -> ${TAG}"
