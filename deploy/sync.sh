#!/usr/bin/env bash
# erp-infra dev에 머지된 변경을 배포 EC2에 반영한다.
# 사용법: sync.sh <반영할 커밋 SHA>
# erp-infra dev 빌드(Jenkins)가 SSH로 호출한다. Jenkins는 반영할 커밋의 이 파일을 꺼내 실행하므로
# 이 스크립트 자체가 바뀐 커밋도 새 내용으로 실행된다.
#
# 순서: 작업 트리 확인 -> fast-forward -> .env 키와 compose 문법 검사 -> nginx 설정 검사
#       -> compose.yml이 바뀌었으면 바뀐 서비스만 다시 만들고 healthy까지 대기
#       -> compose.yml이나 kafka/가 바뀌었으면 없는 Kafka 토픽을 생성
#       -> nginx 설정이 바뀌었으면 nginx 컨테이너만 다시 만듦
# 중간에 실패하면 이전 커밋으로 되돌리고 이전 설정으로 다시 띄운 뒤 실패(종료 코드 1)로 끝난다.
# jenkins/ 폴더(Jenkins 서버 자체)는 반영하지 않는다.
set -euo pipefail

TARGET="${1:?반영할 커밋 SHA가 필요합니다}"
REPO_DIR="${REPO_DIR:-/opt/erp/erp-infra}"
BRANCH=dev
WAIT_TIMEOUT="${WAIT_TIMEOUT:-300}"

cd "$REPO_DIR"

# 서비스 배포(deploy.sh)와 같은 잠금을 써서 compose 작업이 겹치지 않게 함
exec 9>/tmp/erp-deploy.lock
flock 9

if [[ "$(git rev-parse --abbrev-ref HEAD)" != "$BRANCH" ]]; then
  echo "서버 erp-infra가 ${BRANCH} 브랜치가 아닙니다: $(git rev-parse --abbrev-ref HEAD)" >&2
  exit 1
fi

# 서버에서 직접 고친 추적 파일이 있으면 덮어쓰지 않고 멈춤 (.env는 추적 대상이 아님)
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "서버 erp-infra에 커밋되지 않은 수정이 있습니다. 확인 후 정리해 주세요:" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

git fetch -q origin "$BRANCH"
TARGET="$(git rev-parse --verify "${TARGET}^{commit}")"

if ! git merge-base --is-ancestor "$TARGET" "origin/${BRANCH}"; then
  echo "${TARGET}는 origin/${BRANCH}에 없는 커밋입니다" >&2
  exit 1
fi

PREV="$(git rev-parse HEAD)"

# 이미 반영된 커밋(또는 더 오래된 커밋)이면 할 일 없음
if git merge-base --is-ancestor "$TARGET" "$PREV"; then
  echo "이미 반영됨: 서버 ${PREV:0:12}, 요청 ${TARGET:0:12}"
  exit 0
fi

git merge -q --ff-only "$TARGET"

CHANGED="$(git diff --name-only "$PREV" "$TARGET")"
echo "반영: ${PREV:0:12} -> ${TARGET:0:12}"
echo "$CHANGED" | sed 's/^/  /'

COMPOSE_CHANGED=false
NGINX_CHANGED=false
KAFKA_CHANGED=false
grep -qx 'deploy/compose.yml' <<< "$CHANGED" && COMPOSE_CHANGED=true
grep -q '^deploy/nginx/' <<< "$CHANGED" && NGINX_CHANGED=true
grep -q '^kafka/' <<< "$CHANGED" && KAFKA_CHANGED=true
if grep -q '^jenkins/' <<< "$CHANGED"; then
  echo "jenkins/ 변경은 자동 반영하지 않습니다. Jenkins 서버에서 직접 반영해 주세요"
fi

cd deploy

# erp-web은 web 프로필에 속하므로 프로필을 항상 켜 둔다
compose() {
  docker compose --profile web "$@"
}

# .env.example에 있는 키가 서버 .env에 모두 있는지 확인 (비밀값은 사람이 채워야 함)
check_env_keys() {
  local missing=()
  local key
  while IFS= read -r key; do
    grep -q "^${key}=" .env || missing+=("$key")
  done < <(grep -oE '^[A-Z0-9_]+=' .env.example | tr -d '=')
  if (( ${#missing[@]} > 0 )); then
    echo ".env에 없는 키: ${missing[*]}" >&2
    return 1
  fi
}

# 단일 파일 바인드 마운트는 git이 파일을 새로 쓰면 컨테이너에 반영되지 않으므로
# reload 대신 nginx 컨테이너를 다시 만든다 (1~2초 끊김)
# if 조건 안에서 호출되면 set -e가 꺼지므로 단계마다 실패를 직접 반환한다
apply() {
  check_env_keys || return 1
  compose config --quiet || return 1
  if [[ "$NGINX_CHANGED" == true ]]; then
    # 같은 네트워크와 마운트로 임시 컨테이너를 띄워 새 설정 문법만 검사
    compose run --rm --no-deps -T nginx nginx -t || return 1
  fi
  if [[ "$COMPOSE_CHANGED" == true ]]; then
    # 설정이 바뀐 서비스만 다시 만들어지고, 모든 서비스가 healthy가 될 때까지 기다림
    compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" || return 1
  fi
  # 되돌린 커밋에 kafka/가 없을 수 있으므로 스크립트가 있을 때만 실행
  if [[ ( "$COMPOSE_CHANGED" == true || "$KAFKA_CHANGED" == true ) && -f ../kafka/create-topics.sh ]]; then
    compose run --rm -T kafka-init < /dev/null || return 1
  fi
  if [[ "$NGINX_CHANGED" == true ]]; then
    compose up -d --no-deps --force-recreate --wait --wait-timeout 60 nginx || return 1
  fi
}

if apply; then
  echo "erp-infra ${TARGET:0:12} 반영 완료"
  exit 0
fi

echo "반영 실패. 이전 커밋 ${PREV:0:12}(으)로 되돌립니다" >&2
cd "$REPO_DIR"
git reset -q --hard "$PREV"
cd deploy
if apply; then
  echo "이전 커밋 ${PREV:0:12}(으)로 되돌림 완료. 이번 반영(${TARGET:0:12})은 실패입니다" >&2
else
  echo "되돌린 뒤에도 정상 상태가 아닙니다. 서버에서 직접 확인이 필요합니다" >&2
fi
exit 1
