// API 호출 공통 처리: 태그, 상태 코드 분류, 업무 거절 집계
//   실패(http_req_failed): 5xx와 타임아웃(상태 0)만
//   업무 거절(business_rejects): 409 (재고 부족, 상태 불일치, 버전 충돌 등 정상적인 거절)
//   예상 밖 4xx(unexpected_4xx): 409 외의 4xx. 시나리오나 권한 설정 문제이므로 0이어야 함
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { BASE_URL, REQUEST_TIMEOUT, currentPhase } from './config.js';

http.setResponseCallback(http.expectedStatuses({ min: 200, max: 499 }));

export const businessRejects = new Counter('business_rejects');
export const unexpected4xx = new Counter('unexpected_4xx');
export const serverErrors = new Counter('server_errors');

const MAX_LOGGED = Number(__ENV.LOG_LIMIT || 20);
let logged = 0;

function logOnce(message) {
  if (logged < MAX_LOGGED) {
    logged += 1;
    console.warn(message);
  }
}

function parseBody(res) {
  if (!res.body || typeof res.body !== 'string' || res.body.length === 0) {
    return null;
  }
  try {
    return JSON.parse(res.body);
  } catch (error) {
    return null;
  }
}

function toQuery(params) {
  if (!params) {
    return '';
  }
  const parts = [];
  Object.keys(params).forEach((key) => {
    const value = params[key];
    if (value === undefined || value === null) {
      return;
    }
    const values = Array.isArray(value) ? value : [value];
    values.forEach((each) => parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(each)}`));
  });
  return parts.length ? `?${parts.join('&')}` : '';
}

// 요청 하나를 보내고 결과를 { status, ok, rejected, code, data, body } 로 돌려줌
//   api: 집계 이름(태그). KPI 목표가 있는 api는 config.js 의 KPI_P95 키와 같음
//   options.token: Bearer 토큰, options.jar: 쿠키 저장소, options.headers: 추가 헤더
//   options.expect: 정상으로 볼 상태 코드 목록 (스모크에서 403 같은 기대 거절을 검사할 때)
//   options.phase: 측정 구간 태그를 직접 지정 (setup 로그인처럼 판정에서 뺄 요청)
export function request(method, path, { api, query, body, token, jar, headers, expect, phase } = {}) {
  const url = `${BASE_URL}${path}${toQuery(query)}`;
  const params = {
    headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json' }, headers || {}),
    tags: { api, name: api, scope: 'api', phase: phase || currentPhase() },
    timeout: REQUEST_TIMEOUT,
  };
  if (token) {
    params.headers.Authorization = `Bearer ${token}`;
  }
  if (jar) {
    params.jar = jar;
  }
  const payload = body === undefined ? null : JSON.stringify(body);
  const res = http.request(method, url, payload, params);
  const json = parseBody(res);
  const code = json && json.code ? json.code : null;
  const status = res.status;
  const expected = expect || [];

  const result = {
    status,
    ok: status >= 200 && status < 300,
    rejected: false,
    expected: expected.includes(status),
    code,
    data: json ? json.data : null,
    body: json,
  };

  if (status === 0 || status >= 500) {
    serverErrors.add(1, { api, status: String(status) });
    logOnce(`[${api}] ${method} ${path} -> ${status} ${code || ''} ${res.error || ''}`);
  } else if (status === 409 && !result.expected) {
    result.rejected = true;
    businessRejects.add(1, { api, code: code || 'UNKNOWN' });
  } else if (status >= 400 && !result.expected) {
    unexpected4xx.add(1, { api, status: String(status), code: code || 'UNKNOWN' });
    const message = json && json.message ? json.message : '';
    const errors = json && json.errors ? JSON.stringify(json.errors) : '';
    logOnce(`[${api}] ${method} ${path} -> ${status} ${code || ''} ${message} ${errors}`);
  }

  check(res, {
    [`${api} 응답`]: () => result.ok || result.rejected || result.expected,
  }, { api });
  return result;
}
