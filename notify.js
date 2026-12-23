// 充電の終わりを見分ける(画面の部品には触らない。test/notify.test.mjs でテスト)
// - 指定電圧: 充電中(BAT_RUN)に bdone が 1 になった最初の 1回 = 取り外しOK
// - 満充電(1本・2本): 充電中から結果(BAT_RESULT)へ = 満充電 完了
// - 満充電(1本)の結果で休ませている間(rest_s)から rest_end 1 = 外してOK / 2 = 2分たつ前に外した
// - 充電中からエラー(BAT_ERROR)へ = 止まった(時間切れ・高温など)
// つないだ直後にもう終わっていた回は知らせない(つないだだけで鳴らさない)。
// 切れている間に終わった回は、つなぎ直して結果を受け取ったときに知らせる(見張りは切れても残す)
import { PHASE } from './proto.js';

export function createChargeWatch() {
  return { phase: null, told: false, resting: false };
}

function mmss(s) {
  const n = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(n / 60)}分${String(n % 60).padStart(2, '0')}秒`;
}

function amount(s) {
  const parts = [];
  if (typeof s.mah === 'number') parts.push(`${Math.round(s.mah)} mAh`);
  if (typeof s.elapsed_s === 'number') parts.push(mmss(s.elapsed_s));
  return parts.join('・');
}

function what(s) {
  if (s.cell) return s.cell_no ? `満充電(1本) No.${s.cell_no}` : '満充電(1本)';
  if (s.full) return '満充電';
  return typeof s.preset === 'number' ? `${s.preset.toFixed(2)} V` : '充電';
}

// 満充電(1本)のあと、休ませた電圧を取っている残りの秒。取っていなければ null
export function restLeft(s) {
  return s && s.phase === PHASE.BAT_RESULT && typeof s.rest_s === 'number' && s.rest_s >= 0 ? s.rest_s : null;
}

// 休ませているのを見ていた回が終わったとき
function restEvent(w, s) {
  if (restLeft(s) !== null) { w.resting = true; return null; }
  if (!w.resting) return null;
  w.resting = false;
  if (s.phase !== PHASE.BAT_RESULT) return null;   // 途中で閉じた
  if (s.rest_end === 1) return { kind: 'done', title: '外してOK', body: `${what(s)}  測定が終わりました` };
  if (s.rest_end === 2) return { kind: 'error', title: '2分たつ前に外しました', body: `${what(s)}  充電の記録は残っています` };
  return null;
}

// 状態を受け取るたびに呼ぶ。知らせることがあれば { kind, title, body } を返す
export function chargeEvent(w, s) {
  if (!s || typeof s.phase !== 'number') return null;
  const rest = restEvent(w, s);
  const ev = endEvent(w, s);
  return ev || rest;
}

function endEvent(w, s) {
  const prev = w.phase;
  w.phase = s.phase;
  const charging = s.phase === PHASE.BAT_RUN;
  const ended = s.phase === PHASE.BAT_RESULT || s.phase === PHASE.BAT_ERROR;
  if (!charging && !ended) { w.told = false; return null; }   // 待機・番号入力・ほかのアプリ: 次の回に備える
  if (prev === null) { w.told = true; return null; }          // つないだ直後: 途中から知らせない
  if (w.told) return null;

  if (charging) {
    if (prev !== PHASE.BAT_RUN) return null;   // 始まったところ
    if (!s.bdone) return null;
    w.told = true;
    return { kind: 'done', title: '取り外しOK', body: `${what(s)}  ${amount(s)}` };
  }
  if (prev !== PHASE.BAT_RUN) { w.told = true; return null; }   // 充電を見ていないまま結果・エラーになった
  w.told = true;
  if (s.phase === PHASE.BAT_ERROR) {
    return { kind: 'error', title: '充電が止まりました', body: s.error || s.label || 'エラー' };
  }
  return { kind: 'full', title: (s.full || s.cell) ? '満充電 完了' : '充電 完了',
    body: `${what(s)}  ${amount(s)}${restLeft(s) !== null ? '  まだ外さないでください' : ''}` };
}
