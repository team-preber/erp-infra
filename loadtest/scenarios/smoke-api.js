// 스모크 테스트 (TEST 1단계): 모든 업무 엔드포인트를 1 VU로 한 번씩 호출해 상태 코드와 응답 형식을 확인
//   본사 관리자(HQ001), 본사 직원(HQ002), 지점 점장(BR0001), 지점 직원(BR0002) 계정으로 호출
//   구매 주문, 지점 발주는 등록부터 확정, 입고, 승인, 반려, 취소, 도착 확인까지 한 번씩 진행
//   역할 권한도 몇 개 확인 (지점의 구매 주문 조회, 본사 직원의 발주 승인, 본사의 관리자 API는 403)
//   KPI 목표는 판정만 하고 중단하지 않음
//   승인, 도착 확인, 구매 입고는 서버 설정(STOCK_SAGA_ENABLED)에 따라 200(바로 끝남) 또는 202(접수)로 답하므로 둘 다 받고, 202면 끝날 때까지 상세를 조회
//   -e SAGA_WAIT=60 은 202를 받은 뒤 끝나기를 기다리는 최대 시간(초)
//   -e SMOKE_WRITES=0 이면 쓰기 요청(등록, 확정, 입고, 승인, 조정, 출고, 로그아웃)을 빼고 조회만 확인
//
// 제외: 비밀번호 변경, 관리자(ADMIN) 계정 관리 쓰기, 부품, 분류, 창고, 공급사 마스터 등록과 수정
//   (시드 계정과 마스터 데이터를 바꾸면 다른 시나리오의 시드 규칙이 깨지므로)
import { group, check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { kpiThresholds, intEnv } from './lib/config.js';
import { Session } from './lib/auth.js';
import { request } from './lib/http.js';
import { hqAccount, branchAccountByNumber, branchWarehouseId, branchItems, randomHotItemId, seoulDate, uniqueKey, S } from './lib/seed.js';

const smokeFailures = new Counter('smoke_failures');
const WRITES = (__ENV.SMOKE_WRITES || '1') !== '0';
const SAGA_WAIT = intEnv('SAGA_WAIT', 60);

export const options = {
  scenarios: {
    smoke: { executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '5m' },
  },
  thresholds: Object.assign(kpiThresholds(), {
    unexpected_4xx: ['count<1'],
    server_errors: ['count<1'],
    smoke_failures: ['count<1'],
    checks: ['rate==1'],
  }),
  summaryTrendStats: ['avg', 'med', 'p(95)', 'max'],
};

// 응답이 성공이고 data가 있어야 하는 단계
function expectOk(name, result, predicate) {
  const passed = result.ok && (!predicate || predicate(result.data));
  check(result, { [`${name} 성공`]: () => passed });
  if (!passed) {
    smokeFailures.add(1, { step: name });
    console.error(`[smoke] ${name} 실패: ${result.status} ${result.code || ''} ${result.body ? JSON.stringify(result.body).slice(0, 300) : ''}`);
  }
  return passed ? result.data : null;
}

// 기대한 거절 상태 코드인지 확인
function expectStatus(name, result, status) {
  const passed = result.status === status;
  check(result, { [`${name} ${status}`]: () => passed });
  if (!passed) {
    smokeFailures.add(1, { step: name });
    console.error(`[smoke] ${name}: ${status} 기대, 실제 ${result.status} ${result.code || ''}`);
  }
}

// 재고를 반영하는 요청이 done 상태로 끝나는지 확인
//   200이면 응답에서 바로, 202면 응답이 processing 상태인지 보고 1초마다 상세를 조회해 done이 될 때까지 기다림
//   재고 반영이 거절되면 processing도 done도 아닌 처리 전 상태로 돌아가므로 바로 실패로 본다
function expectStockApplied(name, result, { processing, done, detail }) {
  if (result.status !== 202) {
    return expectOk(name, result, (data) => data && data.status === done);
  }
  if (!expectOk(`${name} 접수`, result, (data) => data && data.status === processing)) {
    return null;
  }
  const startedAt = Date.now();
  let last = result;
  while (last.ok && last.data && last.data.status === processing && Date.now() - startedAt < SAGA_WAIT * 1000) {
    sleep(1);
    last = detail();
  }
  console.log(`[smoke] ${name}: 접수 뒤 ${((Date.now() - startedAt) / 1000).toFixed(1)}초에 ${last.data ? last.data.status : last.status}`);
  return expectOk(name, last, (data) => data && data.status === done);
}

const isPage = (data) => data && Array.isArray(data.content) && typeof data.totalElements === 'number';

export default function () {
  const hqManager = new Session(hqAccount(1));
  const hqStaff = new Session(hqAccount(2));
  const branchManager = new Session(branchAccountByNumber(1)); // BR0001, 지점 1 점장
  const branchStaff = new Session(branchAccountByNumber(2)); // BR0002, 지점 1 직원
  const branch = 1;
  const branchWarehouse = branchWarehouseId(branch);
  const today = seoulDate(0);
  const hotItem = randomHotItemId();
  const ownItems = branchItems(branch);

  group('인증, 사용자', () => {
    [hqManager, hqStaff, branchManager, branchStaff].forEach((session) => {
      check(session.login(), { [`${session.account.employeeNumber} 로그인`]: (ok) => ok });
    });
    const refreshed = expectOk('토큰 재발급', request('POST', '/api/v1/auth/refresh', { api: 'auth_refresh', jar: branchStaff.jar }), (data) => data && data.accessToken);
    if (refreshed) {
      branchStaff.token = refreshed.accessToken;
    }
    expectOk('내 정보', hqManager.get('/api/v1/users/me', 'user_me'), (data) => data && data.employeeNumber === 'HQ001');
    expectOk('내 로그인 이력', hqManager.get('/api/v1/users/me/login-histories', 'user_login_histories', { page: 0, size: 20 }));
    expectStatus('본사의 관리자 사용자 목록', hqManager.get('/api/v1/admin/users', 'admin_users', null, { expect: [403] }), 403);
  });

  group('부품, 분류', () => {
    expectOk('부품 목록', hqStaff.get('/api/v1/items', 'item_list', { page: 0, size: 20 }), isPage);
    expectOk('SKU 검색', branchStaff.get('/api/v1/items', 'item_search', { keyword: '00001', page: 0, size: 20 }), (data) => isPage(data) && data.totalElements > 0);
    expectOk('부품 상세', hqStaff.get(`/api/v1/items/${hotItem}`, 'item_detail'));
    const categories = expectOk('분류 목록', hqStaff.get('/api/v1/categories', 'category_list'));
    const categoryId = Array.isArray(categories) && categories.length > 0 ? categories[0].id : 1;
    expectOk('분류 상세', hqStaff.get(`/api/v1/categories/${categoryId}`, 'category_detail'));
  });

  group('창고', () => {
    expectOk('창고 목록', hqStaff.get('/api/v1/warehouses', 'warehouse_list', { page: 0, size: 20 }), isPage);
    expectOk('내 창고', branchStaff.get('/api/v1/warehouses/me', 'warehouse_me'), (data) => data && data.id === branchWarehouse);
    expectOk('창고 상세', hqStaff.get(`/api/v1/warehouses/${branchWarehouse}`, 'warehouse_detail'));
  });

  group('재고, 재고 이력', () => {
    expectOk('전사 재고', hqStaff.get('/api/v1/stocks', 'stock_all', { page: 0, size: 20 }), isPage);
    expectOk('창고별 재고(본사)', hqStaff.get('/api/v1/stocks', 'stock_warehouse', { warehouseIds: 1, page: 0, size: 20 }), isPage);
    expectOk('창고별 재고(지점)', branchStaff.get('/api/v1/stocks', 'stock_warehouse', { warehouseIds: branchWarehouse, page: 0, size: 20 }), isPage);
    expectOk('부품 선택 목록', branchStaff.get('/api/v1/stocks/item-options', 'stock_item_options', { warehouseId: branchWarehouse, page: 0, size: 20 }));
    expectOk('재고 현황', hqStaff.get('/api/v1/stocks/overview', 'stock_overview'));
    expectOk('부품별 재고', hqStaff.get(`/api/v1/stocks/items/${hotItem}`, 'stock_item'));
    expectOk('현재고', hqStaff.get('/api/v1/stocks/current-quantity', 'stock_current', { itemId: hotItem, warehouseId: 1 }));
    const movements = expectOk('재고 이력 6개월', hqStaff.get('/api/v1/stock-movements', 'movement_6m', {
      itemId: hotItem, startDate: seoulDate(-181), endDate: today, page: 0, size: 20,
    }), (data) => isPage(data) && data.totalElements > 0);
    expectOk('재고 이력 1년', branchStaff.get('/api/v1/stock-movements', 'movement_1y', {
      itemId: ownItems[0], warehouseId: branchWarehouse, startDate: seoulDate(-364), endDate: today, page: 0, size: 20,
    }), isPage);
    if (movements && movements.content.length > 0) {
      expectOk('재고 이력 상세', hqStaff.get(`/api/v1/stock-movements/${movements.content[0].id}`, 'movement_detail'));
    }
  });

  group('대시보드', () => {
    expectOk('본사 대시보드', hqStaff.get('/api/v1/dashboard/overview', 'dashboard'));
    expectOk('최근 활동 차트', hqStaff.get('/api/v1/dashboard/charts/recent-activity', 'dashboard_recent_activity'));
    expectOk('지점 현장 출고 현황', branchStaff.get('/api/v1/dashboard/branch/field-outbounds', 'dashboard', { period: 'TODAY' }));
  });

  group('재고 조정, 현장 출고', () => {
    if (!WRITES) {
      return;
    }
    const current = expectOk('조정 전 현재고', hqManager.get('/api/v1/stocks/current-quantity', 'stock_current', { itemId: hotItem, warehouseId: 1 }));
    if (current) {
      expectOk('재고 조정', hqManager.post('/api/v1/stocks/adjustments', 'stock_adjust', {
        itemId: hotItem, warehouseId: 1, adjustmentType: 'INCREASE', quantity: 1, reason: 'STOCKTAKE', memo: '스모크 테스트', version: current.version,
      }, { headers: { 'Idempotency-Key': uniqueKey('smoke-adj') } }));
    }
    expectOk('현장 출고', branchStaff.post('/api/v1/stocks/field-outbounds', 'field_outbound', {
      reason: 'INSPECTION',
      memo: '스모크 테스트',
      lines: [{ itemId: ownItems[1], quantity: 1, inputMethod: 'BARCODE_SCAN' }],
    }, { headers: { 'Idempotency-Key': uniqueKey('smoke-wo') } }));
  });

  group('구매 주문, 공급사', () => {
    expectOk('구매 주문 목록', hqStaff.get('/api/v1/purchase-orders', 'po_list', { page: 0, size: 20 }), isPage);
    expectOk('구매 주문 현황', hqStaff.get('/api/v1/purchase-orders/overview', 'po_overview'));
    expectOk('구매 주문 상세', hqStaff.get('/api/v1/purchase-orders/1', 'po_detail'), (data) => data && data.id === 1);
    expectStatus('지점의 구매 주문 목록', branchStaff.get('/api/v1/purchase-orders', 'po_list', { page: 0, size: 20 }, { expect: [403] }), 403);
    expectOk('공급사 목록', hqManager.get('/api/v1/vendors', 'vendor_list', { page: 0, size: 20 }), isPage);
    expectOk('공급사 선택 목록', hqStaff.get('/api/v1/vendors/options', 'vendor_options'));
    expectOk('공급사 상세', hqManager.get('/api/v1/vendors/1', 'vendor_detail'));
    expectOk('공급사별 구매 주문', hqManager.get('/api/v1/vendors/1/purchase-orders', 'vendor_purchase_orders', { page: 0, size: 20 }));
    if (!WRITES) {
      return;
    }

    const newOrder = (memo) => hqStaff.post('/api/v1/purchase-orders', 'po_create', {
      vendorId: 1, warehouseId: 1, expectedArrivalDate: seoulDate(7), memo,
      lines: [{ itemId: hotItem, quantity: 10, unitPrice: 10000 }, { itemId: S.hotItems + 1, quantity: 20, unitPrice: 5000 }],
    });
    const created = expectOk('구매 주문 등록', newOrder('스모크 테스트 입고'), (data) => data && data.id);
    if (created) {
      expectOk('구매 주문 확정', hqStaff.post(`/api/v1/purchase-orders/${created.id}/confirm`, 'po_confirm'));
      expectStockApplied('구매 입고', hqStaff.post(`/api/v1/purchase-orders/${created.id}/receive`, 'po_receive', { receiptDate: today, receiptMemo: '스모크 테스트' }),
        { processing: 'RECEIVING', done: 'RECEIVED', detail: () => hqStaff.get(`/api/v1/purchase-orders/${created.id}`, 'po_detail') });
    }
    const toCancel = expectOk('구매 주문 등록(취소용)', newOrder('스모크 테스트 취소'), (data) => data && data.id);
    if (toCancel) {
      expectOk('구매 주문 취소', hqManager.post(`/api/v1/purchase-orders/${toCancel.id}/cancel`, 'po_cancel', { cancelReason: '스모크 테스트 취소' }));
    }
  });

  group('지점 발주', () => {
    expectOk('발주 목록(본사)', hqStaff.get('/api/v1/sales-orders', 'so_list', { page: 0, size: 20 }), isPage);
    expectOk('발주 목록(지점)', branchStaff.get('/api/v1/sales-orders', 'so_list', { page: 0, size: 20 }), isPage);
    expectOk('발주 현황', hqStaff.get('/api/v1/sales-orders/overview', 'so_overview'));
    expectOk('승인 대기 발주', hqStaff.get('/api/v1/sales-orders/pending', 'so_pending', { type: 'REQUESTED' }));
    expectOk('발주 상세', branchStaff.get(`/api/v1/sales-orders/${branch}`, 'so_detail'), (data) => data && data.branchWarehouseId === branchWarehouse);
    if (!WRITES) {
      return;
    }

    const newOrder = () => branchStaff.post('/api/v1/sales-orders', 'so_create', {
      desiredArrivalDate: seoulDate(3),
      requestMemo: '스모크 테스트',
      lines: [{ itemId: hotItem, quantity: 2, urgency: 'NORMAL' }, { itemId: ownItems[2], quantity: 1, urgency: 'URGENT' }],
    });
    const detailOf = (session, id) => expectOk('발주 상세 조회', session.get(`/api/v1/sales-orders/${id}`, 'so_detail'), (data) => data && data.version !== undefined);

    const toApprove = expectOk('발주 등록', newOrder(), (data) => data && data.id);
    if (toApprove) {
      const before = detailOf(hqStaff, toApprove.id);
      if (before) {
        expectStatus('본사 직원의 발주 승인', hqStaff.post(`/api/v1/sales-orders/${toApprove.id}/approve`, 'so_approve', { version: before.version }, { expect: [403] }), 403);
        expectStockApplied('발주 승인', hqManager.post(`/api/v1/sales-orders/${toApprove.id}/approve`, 'so_approve', { version: before.version }),
          { processing: 'APPROVING', done: 'APPROVED', detail: () => hqStaff.get(`/api/v1/sales-orders/${toApprove.id}`, 'so_detail') });
        const approved = detailOf(branchStaff, toApprove.id);
        if (approved) {
          expectStockApplied('발주 도착 확인', branchStaff.post(`/api/v1/sales-orders/${toApprove.id}/receive`, 'so_receive', {
            version: approved.version, arrivalDate: today, arrivalMemo: '스모크 테스트',
          }), { processing: 'RECEIVING', done: 'RECEIVED', detail: () => branchStaff.get(`/api/v1/sales-orders/${toApprove.id}`, 'so_detail') });
        }
      }
    }
    const toReject = expectOk('발주 등록(반려용)', newOrder(), (data) => data && data.id);
    if (toReject) {
      const detail = detailOf(hqManager, toReject.id);
      if (detail) {
        expectOk('발주 반려', hqManager.post(`/api/v1/sales-orders/${toReject.id}/reject`, 'so_reject', {
          version: detail.version, reasonCode: 'OUT_OF_STOCK', memo: '스모크 테스트',
        }), (data) => data && data.status === 'REJECTED');
      }
    }
    const toCancel = expectOk('발주 등록(취소용)', newOrder(), (data) => data && data.id);
    if (toCancel) {
      const detail = detailOf(branchStaff, toCancel.id);
      if (detail) {
        expectOk('발주 취소', branchStaff.post(`/api/v1/sales-orders/${toCancel.id}/cancel`, 'so_cancel', {
          version: detail.version, reasonCode: 'BRANCH_WITHDRAWN', memo: '스모크 테스트',
        }), (data) => data && data.status === 'CANCELED');
      }
    }
  });

  group('로그아웃', () => {
    if (!WRITES) {
      return;
    }
    const result = branchStaff.post('/api/v1/auth/logout', 'auth_logout');
    check(result, { '로그아웃 성공': (r) => r.status >= 200 && r.status < 300 });
  });
}
