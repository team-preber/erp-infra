#!/usr/bin/env bash
# 서비스 하나를 지정한 이미지 태그로 교체 배포하고, 헬스체크 통과까지 기다린다.
# 사용법: deploy.sh <서비스> <이미지 태그 12자리>
# 예시:   deploy.sh erp-user 0123456789ab
# Jenkins Deploy 단계가 SSH로 호출한다.
# 정해진 시간(WAIT_TIMEOUT초, 기본 180) 안에 healthy가 되지 않으면
# 최근 로그를 출력하고 이전 태그로 되돌린 뒤 실패(종료 코드 1)로 끝나서 Jenkins 빌드도 실패한다.
# 헬스체크가 없는 서비스(erp-web)는 컨테이너가 실행 상태가 되면 성공으로 본다.
set -euo pipefail
cd "$(dirname "$0")"

SERVICE="${1:?서비스 이름이 필요합니다}"
TAG="${2:?이미지 태그가 필요합니다}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-180}"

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

# erp-web은 web 프로필에 속하므로 프로필을 항상 켜 둔다
compose() {
  docker compose --profile web "$@"
}

set_tag() {
  sed -i "s/^${KEY}=.*/${KEY}=$1/" .env
}

# 의존 서비스는 건드리지 않고 이 서비스만 교체한 뒤 healthy(헬스체크 없으면 실행 상태)까지 기다린다
start_and_wait() {
  compose up -d --no-deps --wait --wait-timeout "$WAIT_TIMEOUT" "$SERVICE"
}

PREV="$(grep "^${KEY}=" .env | cut -d= -f2-)"

if [[ "$PREV" == "$TAG" ]]; then
  echo "${SERVICE}: 이미 ${TAG} 태그입니다. 상태만 확인합니다"
fi

set_tag "$TAG"

# 이미지를 받지 못하면 컨테이너는 그대로 두고 .env만 되돌린다
if ! compose pull "$SERVICE"; then
  set_tag "$PREV"
  echo "${SERVICE}: ${TAG} 이미지를 받지 못해 .env를 ${PREV:-빈 값}(으)로 되돌렸습니다" >&2
  exit 1
fi

if start_and_wait; then
  echo "${SERVICE}: ${PREV:-없음} -> ${TAG} 배포 완료(정상)"
  exit 0
fi

echo "${SERVICE}: ${TAG}이(가) ${WAIT_TIMEOUT}초 안에 정상 상태가 되지 않았습니다. 최근 로그:" >&2
compose logs --no-color --tail 100 "$SERVICE" >&2 || true

# 첫 배포였거나 같은 태그를 다시 배포한 경우에는 되돌릴 대상이 없다
if [[ -z "$PREV" || "$PREV" == "$TAG" ]]; then
  echo "${SERVICE}: 되돌릴 이전 태그가 없습니다. 서버에서 직접 확인이 필요합니다" >&2
  exit 1
fi

echo "${SERVICE}: 이전 태그 ${PREV}(으)로 되돌립니다" >&2
set_tag "$PREV"
if start_and_wait; then
  echo "${SERVICE}: ${PREV}(으)로 되돌림 완료. 이번 배포(${TAG})는 실패입니다" >&2
else
  echo "${SERVICE}: 되돌린 뒤에도 정상 상태가 아닙니다. 서버에서 직접 확인이 필요합니다" >&2
fi
exit 1
