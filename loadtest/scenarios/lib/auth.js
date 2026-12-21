// 로그인 세션: 로그인, 만료 전 재발급, 재발급 실패 시 다시 로그인
//   Access Token 만료가 5분이므로 기본 4분마다 POST /api/v1/auth/refresh 로 재발급한다
//   Refresh Token은 HttpOnly 쿠키(Path=/api/v1/auth)라서 세션마다 쿠키 저장소를 따로 둔다
//   (한 VU가 본사 직원과 본사 관리자 세션을 함께 쓸 때 쿠키가 섞이지 않게)
//   setup에서 미리 만든 세션(lib/tokens.js)은 adopt로 넘겨받아 로그인 없이 시작한다
//   로그인에 실패하면 바로 재시도하지 않고 몇 초 뒤에 다시 시도한다 (로그인 폭주 방지)
import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { BASE_URL, SEED_PASSWORD, intEnv } from './config.js';
import { request } from './http.js';

const REFRESH_AFTER_MS = intEnv('REFRESH_AFTER_SEC', 240) * 1000;
const TOKEN_LIFETIME_MS = intEnv('TOKEN_LIFETIME_SEC', 300) * 1000;
const RETRY_MIN_MS = 2000;
const RETRY_SPREAD_MS = 3000;
// 만료 직전 토큰은 쓰지 않음
const EXPIRY_MARGIN_MS = 10000;

export const REFRESH_COOKIE = 'refreshToken';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

// 로그인하지 못해 요청을 보내지 않은 횟수
export const sessionUnavailable = new Counter('session_unavailable');

export class Session {
  constructor(account) {
    this.account = account;
    this.jar = new http.CookieJar();
    this.token = null;
    this.user = null;
    this.issuedAt = 0;
    this.retryAt = 0;
  }

  // setup에서 만든 세션을 넘겨받음: 토큰, 사용자, 발급 시각, Refresh Token 쿠키
  //   이후 재발급은 이 쿠키로 하고, 재발급이 401이면 다시 로그인한다
  adopt(entry) {
    this.token = entry.token;
    this.user = entry.user;
    this.issuedAt = entry.issuedAt;
    if (entry.refreshToken) {
      this.jar.set(BASE_URL, REFRESH_COOKIE, entry.refreshToken, {
        path: REFRESH_COOKIE_PATH,
        secure: BASE_URL.startsWith('https://'),
        http_only: true,
      });
    }
    return this;
  }

  tokenValid(now) {
    return this.token !== null && now - this.issuedAt < TOKEN_LIFETIME_MS - EXPIRY_MARGIN_MS;
  }

  // 로그인 한 번. 실패하면 다음 시도 시각을 몇 초 뒤로 미룸
  login() {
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
    this.retryAt = Date.now() + RETRY_MIN_MS + Math.random() * RETRY_SPREAD_MS;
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
    // 재발급 실패: 다시 시도할 시각이 지났으면 로그인. 실패해도 지금 토큰이 아직 유효하면 그대로 씀
    const now = Date.now();
    if (now >= this.retryAt && this.login()) {
      return true;
    }
    return this.tokenValid(now);
  }

  // 요청 전에 호출. 요청을 보낼 수 있는 토큰이 있으면 true
  ensure() {
    if (!this.token) {
      return Date.now() >= this.retryAt ? this.login() : false;
    }
    if (Date.now() - this.issuedAt >= REFRESH_AFTER_MS) {
      return this.refresh();
    }
    return true;
  }

  call(method, path, options = {}) {
    if (!this.ensure()) {
      sessionUnavailable.add(1, { api: options.api });
      return { status: -1, ok: false, rejected: false, expected: false, code: 'LOGIN_FAILED', data: null, body: null };
    }
    const expect = options.expect || [];
    const firstTry = Object.assign({}, options, { token: this.token, jar: this.jar, expect: expect.concat([401]) });
    const result = request(method, path, firstTry);
    if (result.status === 401 && !expect.includes(401)) {
      // 토큰이 서버에서 먼저 만료된 경우 다시 로그인하고 한 번만 재시도
      if (Date.now() >= this.retryAt && this.login()) {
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
