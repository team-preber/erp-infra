// 로그인 세션: 로그인, 만료 전 재발급, 재발급 실패 시 다시 로그인
//   Access Token 만료가 5분이므로 기본 4분마다 POST /api/v1/auth/refresh 로 재발급한다
//   Refresh Token은 HttpOnly 쿠키(Path=/api/v1/auth)라서 세션마다 쿠키 저장소를 따로 둔다
//   (한 VU가 본사 직원과 본사 관리자 세션을 함께 쓸 때 쿠키가 섞이지 않게)
import http from 'k6/http';
import { sleep } from 'k6';
import { SEED_PASSWORD, intEnv } from './config.js';
import { request } from './http.js';

const REFRESH_AFTER_MS = intEnv('REFRESH_AFTER_SEC', 240) * 1000;

export class Session {
  constructor(account) {
    this.account = account;
    this.jar = new http.CookieJar();
    this.token = null;
    this.user = null;
    this.issuedAt = 0;
  }

  login() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = request('POST', '/api/v1/auth/login', {
        api: 'auth_login',
        jar: this.jar,
        body: {
          employeeNumber: this.account.employeeNumber,
          password: SEED_PASSWORD,
          affiliation: this.account.affiliation,
        },
      });
      if (result.ok && result.data && result.data.accessToken) {
        this.token = result.data.accessToken;
        this.user = result.data.user;
        this.issuedAt = Date.now();
        return true;
      }
      sleep(1);
    }
    this.token = null;
    return false;
  }

  refresh() {
    const result = request('POST', '/api/v1/auth/refresh', {
      api: 'auth_refresh',
      jar: this.jar,
      expect: [401],
    });
    if (result.ok && result.data && result.data.accessToken) {
      this.token = result.data.accessToken;
      this.issuedAt = Date.now();
      return true;
    }
    return this.login();
  }

  // 요청 전에 호출. 토큰이 없으면 로그인, 재발급 시각이 지났으면 재발급
  ensure() {
    if (!this.token) {
      return this.login();
    }
    if (Date.now() - this.issuedAt >= REFRESH_AFTER_MS) {
      return this.refresh();
    }
    return true;
  }

  call(method, path, options = {}) {
    if (!this.ensure()) {
      return { status: 0, ok: false, rejected: false, expected: false, code: 'LOGIN_FAILED', data: null, body: null };
    }
    const expect = options.expect || [];
    const firstTry = Object.assign({}, options, { token: this.token, jar: this.jar, expect: expect.concat([401]) });
    const result = request(method, path, firstTry);
    if (result.status === 401 && !expect.includes(401)) {
      // 토큰이 서버에서 먼저 만료된 경우 한 번만 다시 로그인하고 재시도
      if (this.login()) {
        return request(method, path, Object.assign({}, options, { token: this.token, jar: this.jar }));
      }
    }
    return result;
  }

  get(path, api, query, extra = {}) {
    return this.call('GET', path, Object.assign({ api, query }, extra));
  }

  post(path, api, body, extra = {}) {
    return this.call('POST', path, Object.assign({ api, body }, extra));
  }
}
