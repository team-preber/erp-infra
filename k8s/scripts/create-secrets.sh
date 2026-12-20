#!/usr/bin/env bash
# EKS erp 네임스페이스에 DB 계정 Secret(erp-db-<서비스>)과 JWT 키 Secret(erp-jwt)을 만들거나 갱신함
# 비밀값은 레포에 두지 않고 로컬 파일에서 읽음
#   PROD_DB_ENV : RDS_HOST, <서비스>_DB_USERNAME, <서비스>_DB_PASSWORD 가 들어 있는 env 파일
#   PROD_JWT_DIR: private.pem, public.pem 이 있는 폴더
# 사용법: k8s/scripts/create-secrets.sh
set -euo pipefail

PROD_DB_ENV="${PROD_DB_ENV:-$HOME/dev/ERP-Project/.local/prod-db.env}"
PROD_JWT_DIR="${PROD_JWT_DIR:-$HOME/dev/ERP-Project/.local/prod-jwt}"
NAMESPACE="${NAMESPACE:-erp}"

[ -f "$PROD_DB_ENV" ] || { echo "DB env 파일이 없습니다: $PROD_DB_ENV" >&2; exit 1; }
[ -f "$PROD_JWT_DIR/private.pem" ] && [ -f "$PROD_JWT_DIR/public.pem" ] \
  || { echo "JWT 키가 없습니다: $PROD_JWT_DIR" >&2; exit 1; }

set -a
# shellcheck disable=SC1090
source "$PROD_DB_ENV"
set +a

for svc in user item inventory procurement sales; do
  prefix="$(echo "$svc" | tr '[:lower:]' '[:upper:]')"
  user_var="${prefix}_DB_USERNAME"
  pass_var="${prefix}_DB_PASSWORD"
  : "${!user_var:?$user_var 값이 없습니다}" "${!pass_var:?$pass_var 값이 없습니다}"
  kubectl create secret generic "erp-db-$svc" -n "$NAMESPACE" \
    --from-literal=DB_USERNAME="${!user_var}" \
    --from-literal=DB_PASSWORD="${!pass_var}" \
    --dry-run=client -o yaml | kubectl apply -f -
done

kubectl create secret generic erp-jwt -n "$NAMESPACE" \
  --from-file=private.pem="$PROD_JWT_DIR/private.pem" \
  --from-file=public.pem="$PROD_JWT_DIR/public.pem" \
  --dry-run=client -o yaml | kubectl apply -f -
