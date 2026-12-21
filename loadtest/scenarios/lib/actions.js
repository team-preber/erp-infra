// 업무 동작: 본사 사용자와 지점 사용자의 읽기, 쓰기
//   읽기 동작은 요청 하나, 쓰기 동작은 실제 화면 흐름처럼 목록, 상세 조회 뒤 쓰기 요청 하나
//   쓰기에 필요한 대상(확정된 구매 주문, 요청 상태 발주 등)이 없으면 만드는 동작으로 바꾼다
import { Counter } from 'k6/metrics';
import { PAGE_SIZE } from './config.js';
import { Session } from './auth.js';
import {
  S,
  hqAccount,
  hqManagerAccountFor,
  branchAccount,
  branchWarehouseId,
  branchItems,
  distinctItems,
  isActiveItem,
  pick,
  randInt,
  randomHqWarehouseId,
  randomHotItemId,
  randomActiveItemId,
  randomPurchaseOrderId,
  randomSalesOrderId,
  randomSalesOrderIdOfBranch,
  seoulDate,
  skuKeyword,
  uniqueKey,
} from './seed.js';

// 쓰기 대상이 없어 다른 동작으로 바꾼 횟수
export const writeFallbacks = new Counter('write_fallbacks');

const PO = '/api/v1/purchase-orders';
const SO = '/api/v1/sales-orders';

// ---- 사용자

// pooled: setup 세션 풀의 { primary, manager } (도착률 시나리오). 없으면 첫 요청 때 직접 로그인
function sessionOf(account, entry) {
  const session = new Session(account);
  return entry ? session.adopt(entry) : session;
}

export class HqUser {
  constructor(n, pooled = null) {
    this.n = n;
    this.account = hqAccount(n);
    this.session = sessionOf(this.account, pooled && pooled.primary);
    this.managerSession = null;
    if (this.account.manager) {
      this.managerSession = this.session;
    } else if (pooled && pooled.manager) {
      this.managerSession = sessionOf(hqManagerAccountFor(n), pooled.manager);
    }
    this.confirmedPurchaseOrders = [];
    this.requestedPages = 1;
    this.confirmedPages = 1;
  }

  // 발주 승인, 반려, 재고 조정처럼 HQ_MANAGER만 되는 동작은 같은 10명 묶음의 관리자 계정으로 호출
  manager() {
    if (!this.managerSession) {
      this.managerSession = new Session(hqManagerAccountFor(this.n));
    }
    return this.managerSession;
  }
}

export class BranchUser {
  constructor(n, pooled = null) {
    this.n = n;
    this.account = branchAccount(n);
    this.branch = this.account.branch;
    this.warehouseId = branchWarehouseId(this.branch);
    this.session = sessionOf(this.account, pooled && pooled.primary);
  }

  items() {
    return branchItems(this.branch);
  }
}

// ---- 읽기 (공통)

function randomPage(totalPages) {
  return randInt(0, Math.max(0, Math.min(totalPages, 50) - 1));
}

export function readItemList(user) {
  return user.session.get('/api/v1/items', 'item_list', { page: randInt(0, 49), size: PAGE_SIZE, sort: 'name,asc' });
}

export function readItemSearch(user) {
  return user.session.get('/api/v1/items', 'item_search', { keyword: skuKeyword(randomActiveItemId()), page: 0, size: PAGE_SIZE });
}

function movementQuery(itemId, days, warehouseId) {
  return {
    itemId,
    warehouseId,
    startDate: seoulDate(-(days - 1)),
    endDate: seoulDate(0),
    page: 0,
    size: PAGE_SIZE,
  };
}

// ---- 본사 읽기

export function hqReadStockAll(user) {
  return user.session.get('/api/v1/stocks', 'stock_all', { page: randInt(0, 49), size: PAGE_SIZE });
}

export function hqReadStockWarehouse(user) {
  const warehouseId = randInt(1, S.hqWarehouses + S.branches);
  return user.session.get('/api/v1/stocks', 'stock_warehouse', { warehouseIds: warehouseId, page: 0, size: PAGE_SIZE });
}

export function hqReadMovement6m(user) {
  return user.session.get('/api/v1/stock-movements', 'movement_6m', movementQuery(randomHotItemId(), 182));
}

export function hqReadMovement1y(user) {
  return user.session.get('/api/v1/stock-movements', 'movement_1y', movementQuery(randomHotItemId(), 365));
}

export function hqReadPurchaseOrderList(user) {
  return user.session.get(PO, 'po_list', { page: randInt(0, 4), size: PAGE_SIZE });
}

export function hqReadPurchaseOrderDetail(user) {
  return user.session.get(`${PO}/${randomPurchaseOrderId()}`, 'po_detail');
}

export function hqReadSalesOrderList(user) {
  return user.session.get(SO, 'so_list', { page: randInt(0, 4), size: PAGE_SIZE });
}

export function hqReadSalesOrderDetail(user) {
  return user.session.get(`${SO}/${randomSalesOrderId()}`, 'so_detail');
}

export function hqReadDashboard(user) {
  return user.session.get('/api/v1/dashboard/overview', 'dashboard');
}

// ---- 지점 읽기

export function branchReadStockWarehouse(user) {
  return user.session.get('/api/v1/stocks', 'stock_warehouse', { warehouseIds: user.warehouseId, page: randInt(0, 9), size: PAGE_SIZE });
}

export function branchReadMovement6m(user) {
  return user.session.get('/api/v1/stock-movements', 'movement_6m', movementQuery(pick(user.items()), 182, user.warehouseId));
}

export function branchReadMovement1y(user) {
  return user.session.get('/api/v1/stock-movements', 'movement_1y', movementQuery(pick(user.items()), 365, user.warehouseId));
}

export function branchReadSalesOrderList(user) {
  return user.session.get(SO, 'so_list', { page: 0, size: PAGE_SIZE });
}

export function branchReadSalesOrderDetail(user) {
  return user.session.get(`${SO}/${randomSalesOrderIdOfBranch(user.branch)}`, 'so_detail');
}

export function branchReadDashboard(user) {
  return user.session.get('/api/v1/dashboard/branch/field-outbounds', 'dashboard', { period: 'TODAY' });
}

// ---- 본사 쓰기

// 구매 주문 등록 뒤 바로 확정. 확정한 주문은 나중에 이 사용자가 입고 처리
export function hqCreatePurchaseOrder(user) {
  const lines = distinctItems(randInt(1, 5)).map((itemId) => ({
    itemId,
    quantity: randInt(2, 10) * 10,
    unitPrice: 1000 * randInt(5, 80),
  }));
  const created = user.session.post(PO, 'po_create', {
    vendorId: randInt(1, S.vendors),
    warehouseId: randomHqWarehouseId(),
    expectedArrivalDate: seoulDate(7),
    memo: '부하 테스트',
    lines,
  });
  if (!created.ok || !created.data) {
    return created;
  }
  const confirmed = user.session.post(`${PO}/${created.data.id}/confirm`, 'po_confirm');
  if (confirmed.ok) {
    user.confirmedPurchaseOrders.push(created.data.id);
  }
  return confirmed;
}

function findConfirmedPurchaseOrder(user) {
  if (user.confirmedPurchaseOrders.length > 0) {
    return user.confirmedPurchaseOrders.shift();
  }
  const list = user.session.get(PO, 'po_list', { status: 'CONFIRMED', page: randomPage(user.confirmedPages), size: PAGE_SIZE });
  if (!list.ok || !list.data || list.data.content.length === 0) {
    user.confirmedPages = 1;
    return null;
  }
  user.confirmedPages = Math.max(1, list.data.totalPages);
  return pick(list.data.content).id;
}

export function hqReceivePurchaseOrder(user) {
  const purchaseOrderId = findConfirmedPurchaseOrder(user);
  if (!purchaseOrderId) {
    writeFallbacks.add(1, { action: 'po_receive' });
    return hqCreatePurchaseOrder(user);
  }
  return user.session.post(`${PO}/${purchaseOrderId}/receive`, 'po_receive', {
    receiptDate: seoulDate(0),
    receiptMemo: '부하 테스트 입고',
  });
}

// 요청 상태 발주 하나를 골라 상세에서 version을 읽음
function findRequestedSalesOrder(user, session) {
  const list = session.get(SO, 'so_list', { statuses: 'REQUESTED', page: randomPage(user.requestedPages), size: PAGE_SIZE });
  if (!list.ok || !list.data || list.data.content.length === 0) {
    user.requestedPages = 1;
    return null;
  }
  user.requestedPages = Math.max(1, list.data.totalPages);
  const detail = session.get(`${SO}/${pick(list.data.content).id}`, 'so_detail');
  return detail.ok ? detail.data : null;
}

export function hqApproveSalesOrder(user) {
  const session = user.manager();
  const order = findRequestedSalesOrder(user, session);
  if (!order) {
    writeFallbacks.add(1, { action: 'so_approve' });
    return null;
  }
  return session.post(`${SO}/${order.id}/approve`, 'so_approve', { version: order.version });
}

export function hqRejectSalesOrder(user) {
  const session = user.manager();
  const order = findRequestedSalesOrder(user, session);
  if (!order) {
    writeFallbacks.add(1, { action: 'so_reject' });
    return null;
  }
  return session.post(`${SO}/${order.id}/reject`, 'so_reject', {
    version: order.version,
    reasonCode: 'OUT_OF_STOCK',
    memo: '부하 테스트 반려',
  });
}

// 본사 창고의 자주 움직이는 부품 재고를 조금 늘리거나 줄임 (현재고 조회로 version을 받은 뒤 조정)
export function hqAdjustStock(user) {
  const session = user.manager();
  const itemId = randomHotItemId();
  const warehouseId = randomHqWarehouseId();
  const current = session.get('/api/v1/stocks/current-quantity', 'stock_current', { itemId, warehouseId });
  if (!current.ok || !current.data) {
    return current;
  }
  const decrease = current.data.currentQuantity > 50 && Math.random() < 0.5;
  return session.post('/api/v1/stocks/adjustments', 'stock_adjust', {
    itemId,
    warehouseId,
    adjustmentType: decrease ? 'DECREASE' : 'INCREASE',
    quantity: randInt(1, 5),
    reason: 'STOCKTAKE',
    memo: '부하 테스트 조정',
    version: current.data.version,
  }, { headers: { 'Idempotency-Key': uniqueKey('adj') } });
}

// ---- 지점 쓰기

export function branchCreateSalesOrder(user) {
  const lines = distinctItems(randInt(1, 5), user.items()).map((itemId) => ({
    itemId,
    quantity: randInt(1, 10),
    urgency: Math.random() < 0.1 ? 'URGENT' : 'NORMAL',
  }));
  return user.session.post(SO, 'so_create', {
    desiredArrivalDate: seoulDate(randInt(3, 14)),
    requestMemo: '부하 테스트 발주',
    lines,
  });
}

function findOwnSalesOrder(user, status, mineOnly) {
  const list = user.session.get(SO, 'so_list', { statuses: status, page: 0, size: PAGE_SIZE });
  if (!list.ok || !list.data) {
    return null;
  }
  let candidates = list.data.content;
  if (mineOnly && user.session.user) {
    candidates = candidates.filter((order) => order.requestedByUserId === user.session.user.id);
  }
  if (candidates.length === 0) {
    return null;
  }
  const detail = user.session.get(`${SO}/${pick(candidates).id}`, 'so_detail');
  return detail.ok ? detail.data : null;
}

// 승인된 본인 지점 발주의 도착 확인 (지점 입고)
export function branchReceiveSalesOrder(user) {
  const order = findOwnSalesOrder(user, 'APPROVED', false);
  if (!order) {
    writeFallbacks.add(1, { action: 'so_receive' });
    return branchCreateSalesOrder(user);
  }
  return user.session.post(`${SO}/${order.id}/receive`, 'so_receive', {
    version: order.version,
    arrivalDate: seoulDate(0),
    arrivalMemo: '부하 테스트 도착',
  });
}

// 요청 취소. 지점 직원은 본인이 요청한 발주만 취소할 수 있음
export function branchCancelSalesOrder(user) {
  const order = findOwnSalesOrder(user, 'REQUESTED', !user.account.manager);
  if (!order) {
    writeFallbacks.add(1, { action: 'so_cancel' });
    return branchCreateSalesOrder(user);
  }
  return user.session.post(`${SO}/${order.id}/cancel`, 'so_cancel', {
    version: order.version,
    reasonCode: 'BRANCH_WITHDRAWN',
    memo: '부하 테스트 취소',
  });
}

// 현장 출고: 지점이 가진 부품 1~3개를 1~2개씩
export function branchFieldOutbound(user) {
  const items = [];
  const source = user.items();
  const count = Math.min(randInt(1, 3), source.length);
  while (items.length < count) {
    const itemId = pick(source);
    if (!items.includes(itemId) && isActiveItem(itemId)) {
      items.push(itemId);
    }
  }
  return user.session.post('/api/v1/stocks/field-outbounds', 'field_outbound', {
    reason: pick(['REPAIR', 'REPLACEMENT', 'INSPECTION']),
    memo: '부하 테스트 출고',
    lines: items.map((itemId) => ({ itemId, quantity: randInt(1, 2), inputMethod: pick(['BARCODE_SCAN', 'MANUAL']) })),
  }, { headers: { 'Idempotency-Key': uniqueKey('wo') } });
}

// ---- 비율에 따라 동작 고르기

function weighted(table) {
  const total = table.reduce((sum, entry) => sum + entry[0], 0);
  let roll = Math.random() * total;
  for (let i = 0; i < table.length; i += 1) {
    roll -= table[i][0];
    if (roll < 0) {
      return table[i][1];
    }
  }
  return table[table.length - 1][1];
}

export const HQ_READS = [
  [20, readItemList],
  [10, readItemSearch],
  [15, hqReadStockAll],
  [10, hqReadStockWarehouse],
  [8, hqReadMovement6m],
  [4, hqReadMovement1y],
  [10, hqReadPurchaseOrderList],
  [8, hqReadPurchaseOrderDetail],
  [5, hqReadSalesOrderList],
  [5, hqReadSalesOrderDetail],
  [5, hqReadDashboard],
];

export const HQ_WRITES = [
  [25, hqCreatePurchaseOrder],
  [25, hqReceivePurchaseOrder],
  [30, hqApproveSalesOrder],
  [5, hqRejectSalesOrder],
  [15, hqAdjustStock],
];

export const BRANCH_READS = [
  [20, readItemList],
  [10, readItemSearch],
  [25, branchReadStockWarehouse],
  [8, branchReadMovement6m],
  [4, branchReadMovement1y],
  [13, branchReadSalesOrderList],
  [15, branchReadSalesOrderDetail],
  [5, branchReadDashboard],
];

export const BRANCH_WRITES = [
  [40, branchCreateSalesOrder],
  [30, branchReceiveSalesOrder],
  [5, branchCancelSalesOrder],
  [25, branchFieldOutbound],
];

// 입출고만 (KPI 3.2 입출고 단독 처리량)
export const HQ_STOCK_IO = [
  [50, hqReceivePurchaseOrder],
  [50, hqApproveSalesOrder],
];
export const BRANCH_STOCK_IO = [
  [60, branchReceiveSalesOrder],
  [40, branchFieldOutbound],
];

export function runRead(user) {
  const table = user instanceof HqUser ? HQ_READS : BRANCH_READS;
  return weighted(table)(user);
}

export function runWrite(user, mode) {
  const hq = user instanceof HqUser;
  let table = hq ? HQ_WRITES : BRANCH_WRITES;
  if (mode === 'stock-io') {
    table = hq ? HQ_STOCK_IO : BRANCH_STOCK_IO;
  }
  return weighted(table)(user);
}
