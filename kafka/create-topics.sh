#!/usr/bin/env bash
# topics.conf에 정의된 토픽과 DLT 토픽을 생성한다. 이미 있는 토픽은 변경하지 않으므로 여러 번 실행해도 된다.
#
# 환경 변수
#   KAFKA_BOOTSTRAP_SERVERS    브로커 주소 (기본 kafka:9092)
#   KAFKA_REPLICATION_FACTOR   복제 수 (기본 1, 운영 3)
#   KAFKA_MIN_INSYNC_REPLICAS  min.insync.replicas (기본 1, 운영 2)
#   KAFKA_COMMAND_CONFIG       인증 설정 파일 경로 (선택, MSK IAM 등)
#   KAFKA_TOPICS_FILE          토픽 정의 파일 (기본: 이 스크립트 옆의 topics.conf)
#   KAFKA_TOPICS_BIN           kafka-topics.sh 경로 (기본: apache/kafka 이미지 경로)
set -euo pipefail

BOOTSTRAP_SERVERS="${KAFKA_BOOTSTRAP_SERVERS:-kafka:9092}"
REPLICATION_FACTOR="${KAFKA_REPLICATION_FACTOR:-1}"
MIN_INSYNC_REPLICAS="${KAFKA_MIN_INSYNC_REPLICAS:-1}"
TOPICS_FILE="${KAFKA_TOPICS_FILE:-$(dirname "$0")/topics.conf}"
TOPICS_BIN="${KAFKA_TOPICS_BIN:-/opt/kafka/bin/kafka-topics.sh}"

CONNECTION=(--bootstrap-server "$BOOTSTRAP_SERVERS")
if [[ -n "${KAFKA_COMMAND_CONFIG:-}" ]]; then
  CONNECTION+=(--command-config "$KAFKA_COMMAND_CONFIG")
fi

create_topic() {
  "$TOPICS_BIN" "${CONNECTION[@]}" --create --if-not-exists \
    --topic "$1" \
    --partitions "$2" \
    --replication-factor "$REPLICATION_FACTOR" \
    --config "min.insync.replicas=${MIN_INSYNC_REPLICAS}" < /dev/null
}

if [[ ! -r "$TOPICS_FILE" ]]; then
  echo "토픽 정의 파일을 읽을 수 없습니다: $TOPICS_FILE" >&2
  exit 1
fi

while read -r name partitions extra || [[ -n "$name" ]]; do
  [[ -z "$name" || "$name" == \#* ]] && continue
  if [[ ! "$partitions" =~ ^[1-9][0-9]*$ || -n "$extra" ]]; then
    echo "토픽 정의 형식 오류(<이름> <파티션 수>): $name $partitions $extra" >&2
    exit 1
  fi
  create_topic "$name" "$partitions"
  # 공통 모듈이 원본과 같은 파티션 번호로 DLT에 발행하므로 파티션 수를 맞춘다.
  create_topic "${name}-dlt" "$partitions"
done < "$TOPICS_FILE"

echo "토픽 초기화 완료"
