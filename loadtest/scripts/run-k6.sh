#!/usr/bin/env bash
# k6 시나리오 하나를 대상(ec2 또는 eks)에 실행하고 결과를 이 서버의 Prometheus로 보냄
# 사용법: loadtest/scripts/run-k6.sh <ec2|eks> <시나리오 파일(scenarios/ 기준)> [k6 추가 인자...]
#   예: loadtest/scripts/run-k6.sh eks smoke.js
#   메모: NOTE="시드 재적용 후" loadtest/scripts/run-k6.sh ec2 breakpoint.js (sudo면 sudo NOTE="..." ...)
# Grafana의 k6 대시보드에서 testid(대상-서울 시각)로 실행 한 번씩 골라 볼 수 있음
#
# 실행마다 결과를 loadtest/results 에 남김
#   results/<testid>-<시나리오>/console.log   k6 터미널 출력 전체 (화면에도 그대로 보임)
#   results/<testid>-<시나리오>/summary.json  k6 종료 요약 (--summary-export, setup_data 의 세션 토큰은 지우고 저장)
#   results/<testid>-<시나리오>/meta.txt      실행 정보 (인자, 메모, 시각, 종료 코드, 시나리오 체크섬, Grafana 시간 범위)
#   results/runs.csv                          실행당 한 줄 (요청 수, 초당 요청 수, 실패율, 전체 P95)
# threshold로 중단되거나 Ctrl+C로 끊어도 기록을 남기고, 종료 코드는 k6의 종료 코드를 그대로 돌려줌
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

K6_IMAGE="grafana/k6:1.1.0"
note="${NOTE:-}"
extra_args="$*"
seoul_now() { TZ=Asia/Seoul date "+$1"; }

testid="${target}-$(seoul_now %Y%m%d-%H%M%S)"
scenario_name="${scenario%.js}"
scenario_name="${scenario_name//\//-}"
results_dir="$LOADTEST_DIR/results"
run_dir="$results_dir/${testid}-${scenario_name}"
mkdir -p "$run_dir"

# 측정 서버는 git 클론이 아니므로 scenarios 폴더 파일 체크섬으로 스크립트 버전을 구분
scenarios_checksum() {
  local sum_cmd
  if command -v sha256sum >/dev/null 2>&1; then sum_cmd="sha256sum"; else sum_cmd="shasum -a 256"; fi
  (cd "$LOADTEST_DIR/scenarios" && find . -type f -name '*.js' | LC_ALL=C sort | xargs $sum_cmd | $sum_cmd | cut -c1-16)
}

# CSV 칸 하나: 큰따옴표로 감싸고 안의 큰따옴표는 두 번 씀 (쉼표, 따옴표가 있어도 깨지지 않게)
csv_field() {
  local value="${1//\"/\"\"}"
  printf '"%s"' "$value"
}

# summary.json 에서 숫자 하나를 꺼냄. 없거나 못 읽으면 빈 값
summary_value() {
  local file="$run_dir/summary.json" expr="$1"
  [ -s "$file" ] || return 0
  if command -v python3 >/dev/null 2>&1; then
    python3 -I - "$file" "$expr" <<'PY' 2>/dev/null || true
import json, sys
path, expr = sys.argv[1], sys.argv[2]
metrics = json.load(open(path, encoding="utf-8")).get("metrics", {})
metric, key, scale, digits = expr.split(":")
value = metrics.get(metric, {}).get(key)
if isinstance(value, (int, float)):
    scaled = value * float(scale)
    print(int(round(scaled)) if int(digits) == 0 else round(scaled, int(digits)))
PY
  elif command -v jq >/dev/null 2>&1; then
    local metric key scale digits
    IFS=: read -r metric key scale digits <<<"$expr"
    jq -r --arg m "$metric" --arg k "$key" --argjson s "$scale" --argjson d "$digits" \
      '.metrics[$m][$k] // empty | if type == "number" then (. * $s * pow(10; $d) | round / pow(10; $d)) else empty end' \
      "$file" 2>/dev/null || true
  fi
}

# k6는 summary.json 의 setup_data 에 setup()이 돌려준 값을 그대로 적는다
# 세션 풀을 쓰는 시나리오(breakpoint, load-rps)는 여기에 Access Token, Refresh Token 이 들어가므로
# 결과 폴더를 공유하거나 커밋해도 토큰이 새지 않게 지운다. 지우지 못하면 경고만 남긴다
strip_setup_data() {
  local file="$run_dir/summary.json"
  [ -s "$file" ] || return 0
  grep -q '"setup_data"' "$file" || return 0
  if command -v python3 >/dev/null 2>&1; then
    python3 -I - "$file" <<'PY' && return 0
import json, os, sys
path = sys.argv[1]
with open(path, encoding="utf-8") as source:
    summary = json.load(source)
summary.pop("setup_data", None)
temp = path + ".tmp"
with open(temp, "w", encoding="utf-8") as target:
    json.dump(summary, target, ensure_ascii=False, indent=4)
    target.write("\n")
os.replace(temp, path)
PY
  elif command -v jq >/dev/null 2>&1; then
    jq 'del(.setup_data)' "$file" >"$file.tmp" && mv "$file.tmp" "$file" && return 0
  fi
  echo "경고: summary.json 의 setup_data(세션 토큰)를 지우지 못했습니다. 공유하기 전에 직접 지우세요: $file" >&2
}

started_kst="$(seoul_now '%Y-%m-%d %H:%M:%S')"
started_epoch="$(date +%s)"
echo "대상 ${target} (${base_url}), 시나리오 ${scenario}, testid ${testid}"
echo "결과 폴더: ${run_dir}"

# Ctrl+C 는 docker가 k6에 전달해 k6가 정리하고 끝나게 하고, 이 스크립트는 그 뒤 기록을 마저 남김
interrupted=0
trap 'interrupted=1' INT TERM

set +e
docker run --rm --network host \
  --user "$(id -u):$(id -g)" \
  -v "$LOADTEST_DIR/scenarios:/scenarios:ro" \
  -v "$run_dir:/results" \
  -e BASE_URL="$base_url" \
  -e K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
  -e K6_PROMETHEUS_RW_TREND_STATS="p(95),p(99),min,max,avg,med" \
  "$K6_IMAGE" run \
  -o experimental-prometheus-rw \
  --tag target="$target" --tag testid="$testid" \
  --summary-export=/results/summary.json \
  "$@" "/scenarios/$scenario" 2>&1 | (trap '' INT; tee "$run_dir/console.log")
k6_exit="${PIPESTATUS[0]}"
set -e
trap - INT TERM

strip_setup_data

finished_kst="$(seoul_now '%Y-%m-%d %H:%M:%S')"
finished_epoch="$(date +%s)"
duration=$((finished_epoch - started_epoch))

{
  echo "testid=${testid}"
  echo "target=${target}"
  echo "base_url=${base_url}"
  echo "scenario=${scenario}"
  echo "k6_args=${extra_args}"
  echo "note=${note}"
  echo "started_kst=${started_kst}"
  echo "finished_kst=${finished_kst}"
  echo "duration_sec=${duration}"
  echo "k6_exit_code=${k6_exit}"
  echo "interrupted=${interrupted}"
  echo "k6_image=${K6_IMAGE}"
  echo "scenarios_sha256=$(scenarios_checksum || true)"
  echo "grafana_from_ms=${started_epoch}000"
  echo "grafana_to_ms=${finished_epoch}000"
} >"$run_dir/meta.txt"

# 실행 요약 한 줄 (값을 못 뽑으면 빈 칸)
reqs="$(summary_value 'http_reqs:count:1:0')"
rps="$(summary_value 'http_reqs:rate:1:2')"
fail_rate="$(summary_value 'http_req_failed:value:100:3')"
p95="$(summary_value 'http_req_duration:p(95):1:1')"

csv="$results_dir/runs.csv"
if [ ! -f "$csv" ]; then
  echo 'started_kst,testid,target,scenario,k6_args,duration_sec,exit_code,http_reqs,rps,fail_rate_pct,p95_ms,note,result_dir' >"$csv"
fi
row="$(csv_field "$started_kst"),$(csv_field "$testid"),$(csv_field "$target"),$(csv_field "$scenario"),$(csv_field "$extra_args"),${duration},${k6_exit},${reqs},${rps},${fail_rate},${p95},$(csv_field "$note"),$(csv_field "results/${testid}-${scenario_name}")"
echo "$row" >>"$csv"

# sudo로 실행했으면 결과를 원래 사용자 소유로 바꿔 sudo 없이 읽을 수 있게
if [ -n "${SUDO_USER:-}" ] && [ "$(id -u)" -eq 0 ]; then
  chown -R "$SUDO_USER":"$(id -gn "$SUDO_USER")" "$results_dir" || true
fi

echo
echo "기록 완료: ${run_dir}"
echo "runs.csv 추가: ${row}"
exit "$k6_exit"
