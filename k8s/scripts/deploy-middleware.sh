#!/usr/bin/env bash
# EKS erp 네임스페이스에 Redis, Kafka를 띄우고 토픽과 지표 수집기까지 만듦. 여러 번 실행해도 됨
# 먼저 필요한 것: 전용 노드 풀(k8s/cluster/nodepool-erp-stateful.yaml), StorageClass(k8s/cluster/storageclass-ebs.yaml)
# 사용법: k8s/scripts/deploy-middleware.sh
set -euo pipefail

K8S_DIR="$(cd "$(dirname "$0")/.." && pwd)"
KAFKA_DIR="$K8S_DIR/../kafka"
NAMESPACE=erp

echo "대상 클러스터: $(kubectl config current-context)"
kubectl get nodepool erp-stateful >/dev/null
kubectl get storageclass erp-gp3 >/dev/null

# Redis 비밀번호는 처음 한 번만 무작위로 만들고, 이미 있으면 그대로 씀
redis_secret="$(kubectl get secret erp-redis -n "$NAMESPACE" --ignore-not-found -o name)"
if [ -z "$redis_secret" ]; then
  # 생성에 실패했을 때 빈 비밀번호로 Secret이 만들어지지 않게 값을 먼저 확인
  redis_password="$(openssl rand -hex 32)"
  : "${redis_password:?Redis 비밀번호를 만들지 못했습니다}"
  printf '%s' "$redis_password" \
    | kubectl create secret generic erp-redis -n "$NAMESPACE" --from-file=REDIS_PASSWORD=/dev/stdin
fi

kubectl apply -f "$K8S_DIR/middleware/redis.yaml" -f "$K8S_DIR/middleware/kafka.yaml"
# 새 노드와 디스크가 준비될 때까지 몇 분 걸릴 수 있음
kubectl rollout status statefulset/erp-redis -n "$NAMESPACE" --timeout=10m
kubectl rollout status statefulset/erp-kafka -n "$NAMESPACE" --timeout=10m

kubectl create configmap erp-kafka-topics -n "$NAMESPACE" \
  --from-file="$KAFKA_DIR/topics.conf" \
  --from-file="$KAFKA_DIR/create-topics.sh" \
  --dry-run=client -o yaml | kubectl apply -f -
# Job은 수정할 수 없으므로 지우고 다시 만듦
kubectl delete job erp-kafka-topics -n "$NAMESPACE" --ignore-not-found
kubectl apply -f "$K8S_DIR/middleware/kafka-topics-job.yaml"
if ! kubectl wait --for=condition=complete job/erp-kafka-topics -n "$NAMESPACE" --timeout=3m; then
  kubectl logs job/erp-kafka-topics -n "$NAMESPACE" --tail=30 >&2 || true
  exit 1
fi

kubectl apply -f "$K8S_DIR/middleware/exporters.yaml"
kubectl rollout status deployment/erp-redis-exporter -n "$NAMESPACE" --timeout=3m
kubectl rollout status deployment/erp-kafka-exporter -n "$NAMESPACE" --timeout=3m
