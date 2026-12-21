// seed-data/loadtest/README.md 의 시드 규칙을 코드로 옮긴 것
// 계정, 창고, 부품, 주문 번호 규칙이 바뀌면 생성기(gen_loadtest_seed.py)와 함께 고친다
import { SCALE } from './config.js';

const SCALES = {
  current: {
    hqWarehouses: 5,
    branches: 80,
    items: 12000,
    hotItems: 480,
    hqUsers: 100,
    vendors: 30,
    purchaseOrders: 8000,
    salesOrders: 40000,
    handles: (itemId, branch) => (itemId + 37 * branch) % 24 === 0,
  },
  year1: {
    hqWarehouses: 10,
    branches: 160,
    items: 24000,
    hotItems: 384,
    hqUsers: 200,
    vendors: 60,
    purchaseOrders: 16000,
    salesOrders: 80000,
    handles: (itemId, branch) => (itemId + 37 * branch) % 192 < 13,
  },
};

if (!SCALES[SCALE]) {
  throw new Error(`SCALE은 current 또는 year1 이어야 합니다: ${SCALE}`);
}

export const S = SCALES[SCALE];
export const BRANCH_USERS = S.branches * 10;

function pad(value, length) {
  return String(value).padStart(length, '0');
}

// 본사 계정 n(1부터). 끝자리가 1인 번호는 HQ_MANAGER, 나머지는 HQ_STAFF
export function hqAccount(n) {
  const number = ((n - 1) % S.hqUsers) + 1;
  return {
    employeeNumber: `HQ${pad(number, 3)}`,
    affiliation: 'HQ',
    manager: number % 10 === 1,
  };
}

// 본사 계정 n이 속한 10명 묶음의 HQ_MANAGER (HQ001, HQ011, ...)
export function hqManagerAccountFor(n) {
  const number = ((n - 1) % S.hqUsers) + 1;
  return hqAccount(Math.floor((number - 1) / 10) * 10 + 1);
}

// 지점 계정 사번 번호(1부터)로 계정을 만듦
//   지점 b의 계정은 (b - 1) * 10 + 1 부터 10개이고 첫 번째(자리 0)가 BRANCH_MANAGER
export function branchAccountByNumber(number) {
  const branch = Math.floor((number - 1) / 10) + 1;
  return {
    employeeNumber: `BR${pad(number, 4)}`,
    affiliation: 'BRANCH',
    branch,
    manager: (number - 1) % 10 === 0,
  };
}

// n번째 지점 사용자(1부터). 지점 전체에 고르게 퍼지도록 지점을 먼저 돌고, 한 바퀴마다 지점 안의 자리를 하나씩 늘림
//   지점: ((n - 1) % 지점 수) + 1, 자리: floor((n - 1) / 지점 수) % 10, 사번 번호: (지점 - 1) * 10 + 자리 + 1
//   예 (지점 80곳): n=1 은 BR0001(지점 1 점장), n=2 는 BR0011(지점 2 점장), n=81 은 BR0002(지점 1 직원)
//   지점 계정 수(지점 수 x 10)를 넘으면 처음부터 다시 순환
export function branchAccount(n) {
  const index = n - 1;
  const branch = (index % S.branches) + 1;
  const seat = Math.floor(index / S.branches) % 10;
  return branchAccountByNumber((branch - 1) * 10 + seat + 1);
}

// 지점 b(1부터)의 창고 id와 공급(본사) 창고 id
export function branchWarehouseId(branch) {
  return S.hqWarehouses + branch;
}
export function supplyWarehouseId(branch) {
  return ((branch - 1) % S.hqWarehouses) + 1;
}

// id가 100의 배수인 부품은 비활성
export function isActiveItem(itemId) {
  return itemId % 100 !== 0;
}

export function randInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

export function randomHqWarehouseId() {
  return randInt(1, S.hqWarehouses);
}

// 자주 움직이는 활성 부품 (이력이 많은 부품 조회, 같은 재고에 몰리는 쓰기에 사용)
export function randomHotItemId() {
  let itemId = randInt(1, S.hotItems);
  while (!isActiveItem(itemId)) {
    itemId = randInt(1, S.hotItems);
  }
  return itemId;
}

export function randomActiveItemId() {
  let itemId = randInt(1, S.items);
  while (!isActiveItem(itemId)) {
    itemId = randInt(1, S.items);
  }
  return itemId;
}

// 지점이 재고로 가진 활성 부품 목록. VU마다 한 번만 계산해 둠
const branchItemCache = {};
export function branchItems(branch) {
  if (!branchItemCache[branch]) {
    const items = [];
    for (let itemId = 1; itemId <= S.items; itemId += 1) {
      if (isActiveItem(itemId) && S.handles(itemId, branch)) {
        items.push(itemId);
      }
    }
    branchItemCache[branch] = items;
  }
  return branchItemCache[branch];
}

// 서로 다른 부품 count개를 고름. 첫 줄은 자주 움직이는 부품
export function distinctItems(count, source) {
  const chosen = [randomHotItemId()];
  let guard = 0;
  while (chosen.length < count && guard < 100) {
    const itemId = source ? pick(source) : randomActiveItemId();
    if (!chosen.includes(itemId)) {
      chosen.push(itemId);
    }
    guard += 1;
  }
  return chosen;
}

// 시드 주문 번호 범위 (id와 번호의 순번이 같음)
export function randomPurchaseOrderId() {
  return randInt(1, S.purchaseOrders);
}

// 지점 발주 id k의 지점은 (k - 1) % B + 1 이므로 지점 b의 발주 id는 b + B * j
export function randomSalesOrderIdOfBranch(branch) {
  const perBranch = Math.floor(S.salesOrders / S.branches);
  return branch + S.branches * randInt(0, perBranch - 1);
}

export function randomSalesOrderId() {
  return randInt(1, S.salesOrders);
}

// 부품 SKU 검색어 (SKU는 '중분류코드-5자리 id', 5자리 id로 부분 일치 검색)
export function skuKeyword(itemId) {
  return pad(itemId, 5);
}

// 서울 날짜 (YYYY-MM-DD). 업무 날짜 검증은 모두 서울 기준
export function seoulDate(offsetDays = 0) {
  const now = new Date(Date.now() + 9 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return now.toISOString().slice(0, 10);
}

export function uniqueKey(prefix) {
  return `${prefix}-${__VU}-${__ITER}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}
