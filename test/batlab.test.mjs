import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batLabRec, batLabBodies, batLabToast, yearCommands, BATLAB_POST_MAX } from '../batlab.js';

const row = (o = {}) => ({ k: 3, dt: '2026-11-28 10:20:30', no: 1, ir: 117.6, why: 'PEAK', mah: 54, tc: 29.9, ir25: 120.1, ...o });

test('batLabRec: 受け口に送る値だけにする(ir25・k は送らない)', () => {
  assert.deepEqual(batLabRec(row()), { no: 1, dt: '2026-11-28 10:20:30', mah: 54, ir: 117.6, tc: 29.9, why: 'PEAK' });
});

test('batLabRec: 測れなかった内部抵抗・温度なしは付けない', () => {
  assert.deepEqual(batLabRec(row({ ir: null, tc: undefined })), { no: 1, dt: '2026-11-28 10:20:30', mah: 54, why: 'PEAK' });
});

test('batLabRec: 日時の無い行・番号の無い行は送らない', () => {
  assert.equal(batLabRec(row({ dt: '----' })), null);
  assert.equal(batLabRec(row({ dt: '' })), null);
  assert.equal(batLabRec(row({ no: undefined })), null);
  assert.equal(batLabRec(null), null);
});

test('batLabBodies: 上限ごとに分ける。送るものが無ければ空', () => {
  assert.deepEqual(batLabBodies('K', []), []);
  assert.deepEqual(batLabBodies('K', [row({ dt: '----' })]), []);
  const many = Array.from({ length: BATLAB_POST_MAX + 1 }, (_, i) => row({ k: i }));
  const b = batLabBodies('K', many);
  assert.equal(b.length, 2);
  assert.equal(b[0].recs.length, BATLAB_POST_MAX);
  assert.equal(b[1].recs.length, 1);
  assert.equal(b[0].key, 'K');
});

test('batLabToast: 増えた・付け替えたときだけ出す', () => {
  assert.equal(batLabToast(0, 0), '');
  assert.equal(batLabToast(3, 0), 'バッテリーラボに 3 件送りました');
  assert.equal(batLabToast(0, 2), 'バッテリーラボの番号を 2 件付け替えました');
  assert.equal(batLabToast(1, 1), 'バッテリーラボに 1 件送りました(番号の付け替え 1 件)');
});

test('yearCommands: 番号ごとに年、年なし・不正な年は "-"', () => {
  assert.deepEqual(yearCommands([1, 2, 3], { 1: 26, 2: 25 }), ['1|26', '2|25', '3|-']);
  assert.deepEqual(yearCommands([4, 0, 100], { 4: 'x' }), ['4|-']);
  assert.deepEqual(yearCommands([], {}), []);
  assert.deepEqual(yearCommands([5], null), ['5|-']);
});

test('batLabRec: 上がり方 jm・乱れ nz・怪しい印 sus を通し、無ければ付けない(2026-11-29)', () => {
  assert.deepEqual(batLabRec(row({ jm: 172, nz: 1, sus: 4 })), { no: 1, dt: '2026-11-28 10:20:30', mah: 54, ir: 117.6, tc: 29.9, why: 'PEAK', jm: 172, nz: 1, sus: 4 });
  const r = batLabRec(row());
  assert.equal('jm' in r, false); assert.equal('nz' in r, false); assert.equal('sus' in r, false);
});

test('susText: 怪しい印の理由', async () => {
  const { susText } = await import('../batlab.js');
  assert.equal(susText(0), '');
  assert.equal(susText(1), '上がり方が大きい');
  assert.equal(susText(2), '乱れが多い');
  assert.equal(susText(4), '前回より高い');
  assert.equal(susText(8), '満充電の直後でない');
  assert.equal(susText(5), '上がり方が大きい・前回より高い');
  assert.equal(susText(undefined), '');
});

test('batLabRec: 深い記録の列(本体 2026-12-13 から)を送る', () => {
  const r = batLabRec({ k: 3, no: 7, dt: '2026-12-13 20:00:00', ir: 82.8, why: 'PEAK', mah: 1800, sus: 0,
    sec: 1520, v0: 1402, dp: 3.5, vm: 1773, ir1: 82.9, ir2: null, ir3: 83.1, t0: 24.1, cv: 1 });
  assert.deepEqual(r, { no: 7, dt: '2026-12-13 20:00:00', mah: 1800, ir: 82.8, why: 'PEAK', sus: 0,
    sec: 1520, v0: 1402, vm: 1773, cv: 1, dp: 3.5, ir1: 82.9, ir3: 83.1, t0: 24.1 });
});
