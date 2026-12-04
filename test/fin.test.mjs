// fin.js(仕上げ 40℃ の表示の文字)のテスト
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIN_PRESET1, FIN_PRESET2, finReasonText, finJudge, finForecastText, finSensorText, finRunText, finTitle } from '../fin.js';

test('選ぶ番号は本体の bat.preset 10・11', () => {
  assert.equal(FIN_PRESET1, 10);
  assert.equal(FIN_PRESET2, 11);
});

test('止めた理由', () => {
  assert.equal(finReasonText('PEAK'), '満タン(ピーク)');
  assert.equal(finReasonText('TFULL'), '満タン(温度で判断)');
  assert.equal(finReasonText('HOT'), '熱くなったので止めた');
  assert.equal(finReasonText('XYZ'), 'XYZ');
});

test('届いたかの判定は狙い ±1℃(2本は余裕のぶん低い狙い)', () => {
  assert.deepEqual(finJudge({ fin_tg: 39.5, fin_max: 40.2, fin_rs: 'PEAK' }), { text: '39.5℃ に届きました', ok: true });
  assert.deepEqual(finJudge({ fin_tg: 40, fin_max: 41.2, fin_rs: 'HOT' }), { text: '41℃ を超えました(最高 41.2℃)', ok: false });
  assert.deepEqual(finJudge({ fin_tg: 39.5, fin_max: 37.6, fin_rs: 'PEAK' }), { text: '届かず(最高 37.6℃)', ok: false });
  assert.equal(finJudge({ fin_tg: 40, fin_max: 30, fin_obs: 1 }).text, '止めたあとの最高を見ています');
  assert.equal(finJudge({ fin_tg: 40, fin_max: 30, fin_rs: 'NOSEE' }).text, '温度センサーが電池を向いているか確かめてください');
});

test('番号入力の見込み', () => {
  assert.equal(finForecastText({ fin_tg: 39.5, fin_mx: 40.0, fin_need: 32.3, btemp: 32.8 }), '最高 約40℃ の見込み');
  assert.equal(finForecastText({ fin_tg: 39.5, fin_mx: 37.4, fin_need: 32.3, btemp: 30.2 }), '最高 約37℃(39.5℃には始め33℃以上)');
  assert.equal(finForecastText({ fin_tg: 40, fin_mx: null, btemp: 25.3 }), '電池 25.3℃ → 止めたあと 40℃');
  assert.equal(finForecastText({ fin_tg: 40, fin_mx: null, btemp: null }), '温度センサーが読めません(始められません)');
  assert.equal(finForecastText({ fin_tg: 40, fin_mx: 37.4, fin_need: 32.8, btemp: 30.2 }).includes('(40℃には'), true);
});

test('センサー側', () => {
  assert.equal(finSensorText({ fin_sn: 14 }), 'No.14 をセンサー側に');
  assert.equal(finSensorText({ fin_sn: 0 }), '記録がないので早めに止めます');
});

test('充電中の文字と見出し', () => {
  assert.equal(finRunText({ fin_a: 5, fin_pr: 39.1, fin_tg: 39.5, fin_t0: 32.8, fin_hold: 0 }), '5.0A  止めたあと予想 39.1℃(狙い 39.5℃)  始め 32.8℃');
  assert.equal(finRunText({ fin_a: 4.5, fin_pr: 40, fin_tg: 40, fin_t0: 33, fin_hold: 1 }).endsWith('  満タン間際'), true);
  assert.equal(finTitle({ fin: 2, cell_no: 13, fin_m: 14 }), 'No.13+14 仕上げ40℃');
  assert.equal(finTitle({ fin: 1, cell_no: 9 }), 'No.9 仕上げ40℃');
  assert.equal(finTitle({ fin: 1, cell_no: 0 }), '仕上げ40℃ 番号なし');
});
