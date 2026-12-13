import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, startCurve, applyCurve } from '../proto.js';
import { curveBody, curveTodo, curveToast, CURVE_PER_CONN } from '../batlab.js';

const DT = '2026-12-01 10:00:00';
const row = (t) => [t, 1400 + t, 2000, t * 5, t % 2 ? null : 250];

test('cc: 集めている日時の行だけ順に足し、end で終わる', () => {
  const store = createStore();
  const c = store.state.curve;
  startCurve(c, DT);
  assert.equal(store.apply(JSON.stringify({ t: 'cc', d: '2026-12-02 10:00:00', s: 0, r: [row(0)] })), false);
  assert.equal(store.apply(JSON.stringify({ t: 'cc', d: DT, s: 0, r: [row(0), row(1)] })), true);
  assert.equal(store.apply(JSON.stringify({ t: 'cc', d: DT, s: 5, r: [row(5)] })), false);   // 抜け
  assert.equal(store.apply(JSON.stringify({ t: 'cc', d: DT, s: 2, r: [row(2)] })), true);
  assert.equal(c.rows.length, 3);
  assert.equal(store.apply(JSON.stringify({ t: 'cc', d: DT, end: 1, ok: 1, n: 3, f: '/kaede/20261201_093000.csv' })), true);
  assert.equal(c.done, true);
  assert.equal(c.ok, true);
  assert.equal(c.file, '/kaede/20261201_093000.csv');
  assert.equal(store.apply(JSON.stringify({ t: 'cc', d: DT, s: 3, r: [row(3)] })), false);   // 終わったあと
});

test('cc: おかしな点は捨てる', () => {
  const c = createStore().state.curve;
  startCurve(c, DT);
  assert.equal(applyCurve(c, { d: DT, s: 0, r: [[0, 1.5, 2, 3, null]] }), false);
  assert.equal(applyCurve(c, { d: DT, s: 0, r: [[0, 1, 2, 3]] }), false);
  assert.equal(applyCurve(c, { d: DT, s: 0, r: [[0, 1, 2, 3, 'x']] }), false);
  assert.equal(c.rows.length, 0);
});

test('curveBody: 形・もう聞かない理由・あとでもう一度', () => {
  const c = createStore().state.curve;
  startCurve(c, DT);
  assert.equal(curveBody('k', c), null);   // まだ終わっていない
  applyCurve(c, { d: DT, s: 0, r: [row(0), row(1)] });
  applyCurve(c, { d: DT, end: 1, ok: 1, n: 2, f: '/kaede/x.csv' });
  assert.deepEqual(curveBody('k', c), { key: 'k', dt: DT, rows: [row(0), row(1)], file: '/kaede/x.csv' });
  startCurve(c, DT);
  applyCurve(c, { d: DT, s: 0, r: [row(0)] });
  applyCurve(c, { d: DT, end: 1, ok: 1, n: 2 });
  assert.equal(curveBody('k', c), null);   // 数が合わない
  for (const why of ['nolog', 'mah', 'norec']) {
    startCurve(c, DT);
    applyCurve(c, { d: DT, end: 1, ok: 0, n: 0, why });
    assert.deepEqual(curveBody('k', c), { key: 'k', dt: DT, none: why });
  }
  for (const why of ['busy', 'sd']) {
    startCurve(c, DT);
    applyCurve(c, { d: DT, end: 1, ok: 0, n: 0, why });
    assert.equal(curveBody('k', c), null);
  }
});

test('curveTodo: 試したものを除き、1回のつなぎで決まった数まで', () => {
  const need = Array.from({ length: 15 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')} 10:00:00`);
  const r = curveTodo(need, new Set([need[0]]));
  assert.equal(r.length, CURVE_PER_CONN);
  assert.equal(r[0], need[1]);
  assert.deepEqual(curveTodo(['x', null], new Set()), []);
  assert.deepEqual(curveTodo(undefined), []);
});

test('curveToast', () => {
  assert.equal(curveToast(0), '');
  assert.equal(curveToast(3), 'バッテリーラボに充電の形を 3 件送りました');
});

test('cc: 本体の形のファイルの行(x)を順に集め、cv 1 なら行のまま送る', () => {
  const c = createStore().state.curve;
  startCurve(c, DT);
  const xs = ['H,7,2026-12-01 09:30:00,2000,17730,30', 'C,1,14000,13990,14010,2000,6,241,0'];
  assert.equal(applyCurve(c, { d: DT, s: 0, x: xs }), true);
  assert.equal(applyCurve(c, { d: DT, s: 5, x: ['R,0,14512,'] }), false);    // 抜け
  assert.equal(applyCurve(c, { d: DT, s: 2, x: ['C,"1"'] }), false);         // 使えない行
  assert.equal(applyCurve(c, { d: DT, s: 2, x: ['R,0,14512,', 'E,TIME'] }), true);
  applyCurve(c, { d: DT, end: 1, ok: 1, n: 4, f: '/kaede/cellcv/20261201100000.csv', cv: 1 });
  assert.equal(c.cv, 1);
  assert.deepEqual(curveBody('k', c), { key: 'k', dt: DT, lines: [...xs, 'R,0,14512,', 'E,TIME'], file: '/kaede/cellcv/20261201100000.csv' });
  startCurve(c, DT);
  applyCurve(c, { d: DT, s: 0, x: xs });
  applyCurve(c, { d: DT, end: 1, ok: 1, n: 3, cv: 1 });
  assert.equal(curveBody('k', c), null);   // 数が合わない
});
