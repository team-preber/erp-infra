// 측정 파이프라인 확인용 스모크 테스트 (실제 시나리오는 ERP-116, ERP-117에서 작성)
// 프론트 첫 화면만 가볍게 요청해 k6 결과가 Prometheus와 Grafana에 target별로 쌓이는지 확인
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 5,
  duration: '1m',
};

const BASE_URL = __ENV.BASE_URL;

export default function () {
  const res = http.get(`${BASE_URL}/`);
  check(res, { '응답 200': (r) => r.status === 200 });
  sleep(1);
}
