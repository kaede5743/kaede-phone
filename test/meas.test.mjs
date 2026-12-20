// 計測(負荷L・H の2点)の結果・詳細・モーターラボへの本文のテスト。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { measResultHtml, measDetailHtml, measLabBody, measWarnText, refCommandText } from '../select.js';
import { createStore } from '../proto.js';

const s = { sel_no: 12, mload: 15820, ml: 16340, mh: 15300, mrank: 3, mtotal: 18, msaved: 0, mup: 0,
  mkey: 'single__ハイパーダッシュ', mdate: '2026-11-12', owner: 'かえで' };
const d = { t: 'md', no: 12, l23: [13420, 1.85, 2.30], l: [16340, 2.30, 2.56], h: [15300, 2.95, 2.49], nl: [41200, 0.42, 3.00],
  lcv: 0.008, hcv: 0.011, wf: 0 };

test('結果: 負荷時回転数(平均)・負荷L・負荷H・落ち率・順位', () => {
  const h = measResultHtml(s);
  assert.match(h, /15,820/);
  assert.match(h, /16,340/);
  assert.match(h, /15,300/);
  assert.match(h, /94%/);
  assert.match(h, /回転数 3 位 \/ 18 本/);
  assert.doesNotMatch(h, /無負荷回転数|消費電力/);
  // 片方が無ければ落ち率は —
  assert.doesNotMatch(measResultHtml({ ...s, mh: null }), /\d+%/);
});

test('結果: 総合の順位と点を大きく、回転数の順位を小さく', () => {
  const h = measResultHtml({ ...s, mscore: 80, mbrank: 1 });
  assert.match(h, /総合/);
  assert.match(h, /1<small> 位 \/ 18 本/);
  assert.match(h, /80 点/);
  assert.match(h, /回転数 3 位/);
  // 総合が出せないとき(本体が null)は —、回転数の順位はそのまま
  const n = measResultHtml({ ...s, mscore: null, mbrank: 0 });
  assert.match(n, /総合[\s\S]*—/);
  assert.match(n, /回転数 3 位/);
  // 基準が本体に無い(mref 0)ときはその理由を出す。ある(mref 1)なら出さない
  assert.match(measResultHtml({ ...s, mscore: null, mbrank: 0, mref: 0 }), /基準が未設定/);
  assert.doesNotMatch(measResultHtml({ ...s, mscore: 54, mbrank: 2, mref: 1 }), /基準が未設定/);
});

test('総合点の基準を本体へ送る文字(sel.ref)', () => {
  assert.equal(refCommandText({ medL2: 33707, medH2: 30293, medEff2: 4649 }), '33707|30293|4649');
  assert.equal(refCommandText(null), '');
  assert.equal(refCommandText({ medL2: 32000, medH2: 0, medEff2: 0 }), '32000|0|0');   // 項目ごとに基準なしは可
  assert.equal(refCommandText({ medL2: 0, medH2: 0, medEff2: 0 }), '');                 // 全部なしは消す
  assert.equal(refCommandText({ rpmLo: 14000, rpmHi: 18000, effLo: 2000, effHi: 3000 }), '');   // 旧形式は送らない
  assert.equal(refCommandText({ medL2: 999999, medH2: 30293, medEff2: 4649 }), '');      // 範囲外
});

test('詳細: 総合点の項目ごとの点。無ければ出さない', () => {
  const h = measDetailHtml({ ...d, ps: [100, 50, 50, 100] });
  assert.match(h, /負荷L 100/);
  assert.match(h, /負荷H 50/);
  assert.match(h, /効率 50/);
  assert.match(h, /安定 100/);
  assert.doesNotMatch(measDetailHtml(d), /負荷L \d/);
  assert.doesNotMatch(measDetailHtml({ ...d, ps: [null, null, null, null] }), /負荷L \d/);
});

test('詳細: 段ごとの値・伸び・電力・安定性・「？」', () => {
  const h = measDetailHtml(d);
  assert.match(h, /L 2\.3V/);
  assert.match(h, /2\.56V/);
  assert.match(h, /41,200/);
  assert.match(h, /11,231 rpm\/V/);   // (16340-13420)/(2.56-2.30)
  assert.match(h, /5\.89W/);          // 2.56 × 2.30
  assert.match(h, /7\.35W/);          // 2.49 × 2.95
  assert.match(h, /〇/);
  assert.match(h, /？ なし/);
  assert.match(measDetailHtml({ ...d, wf: 7 }), /？ H未切替かも・Lばらつき×・Hばらつき×/);
  assert.match(measDetailHtml(null), /詳細を受け取っています/);
});

test('「？」の理由は本体と同じ言葉', () => {
  assert.equal(measWarnText(0), '？ なし');
  assert.equal(measWarnText(1), '？ 負荷Hになっていないかも');
  assert.equal(measWarnText(6), '？ Lばらつき×・Hばらつき×');
});

test('モーターラボへの本文: ver 2、平均と段ごとの値。詳細が無い・番号違いなら作らない', () => {
  assert.deepEqual(measLabBody(s, d, 'KEY'), {
    key: 'KEY', motor: 'single__ハイパーダッシュ', no: '012', ver: 2,
    rpm: 15820, rpmL: 16340, rpmH: 15300,
    rpmL23: 13420, iL23: 1.85, vL23: 2.30, iL: 2.30, vL: 2.56, iH: 2.95, vH: 2.49,
    rpmNl: 41200, iNl: 0.42, vNl: 3.00, cvL: 0.008, cvH: 0.011,
    date: '2026-11-12', owner: 'かえで',
  });
  assert.equal(measLabBody(s, null, 'KEY'), null);
  assert.equal(measLabBody(s, { ...d, no: 13 }, 'KEY'), null);
  // 測れていない値(null)は 0
  const b = measLabBody(s, { ...d, nl: [null, null, null], lcv: null }, 'KEY');
  assert.equal(b.rpmNl, 0);
  assert.equal(b.cvL, 0);
});

test('{"t":"md"} を受け取って持つ。番号が数でなければ捨てる', () => {
  const st = createStore();
  assert.equal(st.apply(JSON.stringify(d)), true);
  assert.equal(st.state.measDetail.no, 12);
  assert.equal(st.apply(JSON.stringify({ t: 'md', no: 'x' })), false);
  assert.equal(st.state.measDetail.no, 12);
});

// ===== あとから送信 =====
import { queueLabBody, labCodeOf, backfillToast } from '../select.js';

test('queueLabBody keeps fields and adds key', () => {
  const q = { t: 'q', id: 3, motor: 'single__ハイパーダッシュ', no: '012', ver: 2, rpm: 15234 };
  assert.deepEqual(queueLabBody(q, 'K'), { key: 'K', motor: 'single__ハイパーダッシュ', no: '012', ver: 2, rpm: 15234 });
  assert.equal(queueLabBody({ ...q, id: 0 }, 'K'), null);
  assert.equal(queueLabBody({ t: 'q', id: 3 }, 'K'), null);
});

test('labCodeOf maps statuses', () => {
  assert.equal(labCodeOf(200, { ok: true, already: true }), 8);
  assert.equal(labCodeOf(200, { ok: true }), 1);
  assert.equal(labCodeOf(400, {}), 9);
  assert.equal(labCodeOf(403, {}), 4);
  assert.equal(labCodeOf(401, {}), 4);
  assert.equal(labCodeOf(409, {}), 6);
  assert.equal(labCodeOf(500, {}), 5);
  assert.equal(labCodeOf(0, null), 5);
});

test('backfillToast', () => {
  assert.equal(backfillToast(3, 0), '未送信 3 件を送りました');
  assert.equal(backfillToast(2, 1), '未送信 2 件を送りました(送れなかった 1 件)');
  assert.equal(backfillToast(0, 2), '送れなかった 2 件');
  assert.equal(backfillToast(0, 0), '');
});

test('store calls onQueue and onQueueDone', () => {
  const st = createStore();
  const got = [];
  let done = 0;
  st.onQueue = (m) => got.push(m.id);
  st.onQueueDone = () => { done++; };
  assert.equal(st.apply('{"t":"q","id":1}'), true);
  assert.equal(st.apply('{"t":"qd"}'), true);
  assert.deepEqual(got, [1]);
  assert.equal(done, 1);
});

import { clockText } from '../select.js';
import { buildCommand } from '../proto.js';

test('clockText: スマホの今の日時を本体の time の形に(その端末の時刻)', () => {
  assert.equal(clockText(new Date(2026, 10, 16, 4, 30, 5)), '2026-11-16 04:30:05');
  assert.equal(clockText(new Date(2027, 0, 2, 23, 9, 0)), '2027-01-02 23:09:00');
  assert.equal(buildCommand(7, 'time', clockText(new Date(2026, 10, 16, 4, 30, 5))), '7 time 2026-11-16 04:30:05\n');
});

test('queueLabBody keeps noDate for rows without a clock', () => {
  const b = queueLabBody({ t: 'q', id: 2, motor: 'single__ノーマル', no: '005', date: '', noDate: true, rpm: 21914 }, 'K');
  assert.equal(b.noDate, true);
  assert.equal(b.date, '');
  assert.equal(b.key, 'K');
});

test('store calls onHello', () => {
  const st = createStore();
  let n = 0;
  st.onHello = () => { n++; };
  st.apply('{"t":"hello","v":1}');
  assert.equal(n, 1);
});
