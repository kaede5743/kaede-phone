// 仕上げ 40℃(1本・2本)の表示の文字。本体の battery_ui.ino の仕上げの画面と同じ決まり
// 本体の bat.preset: 10 = 仕上げ(1本)、11 = 仕上げ(2本)(phone_proto.h の PH_BAT_PRESET_FINISH / FINISH2)
export const FIN_PRESET1 = 10;
export const FIN_PRESET2 = 11;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// 39.5 は 39.5、40 は 40(本体の %.1f / %.0f の出し分けと同じ見た目)
const deg = (v) => (Math.round(v * 10) % 10 === 0 ? String(Math.round(v)) : v.toFixed(1));

const REASON = {
  PEAK: '満タン(ピーク)', TFULL: '満タン(温度で判断)', VMAX: '満タン(電圧の上限)', FLAT: '電圧が伸びない',
  HOT: '熱くなったので止めた', NOSEE: '温度が上がらない', NOTMP: '温度が読めない', PPS: '出力が切れた',
};
export function finReasonText(code) { return REASON[code] || code || ''; }

// 結果: 止めたあとの最高が狙い ±1℃ に入ったか(本体の drawFinishResult と同じ)
export function finJudge(s) {
  if (s.fin_rs === 'NOSEE') return { text: '温度センサーが電池を向いているか確かめてください', ok: false };
  if (s.fin_obs) return { text: '止めたあとの最高を見ています', ok: false };
  const tg = s.fin_tg, mx = s.fin_max;
  if (!isNum(tg) || !isNum(mx)) return { text: '', ok: false };
  if (mx > tg + 1) return { text: `${deg(tg + 1)}℃ を超えました(最高 ${mx.toFixed(1)}℃)`, ok: false };
  if (mx >= tg - 1) return { text: `${deg(tg)}℃ に届きました`, ok: true };
  return { text: `届かず(最高 ${mx.toFixed(1)}℃)`, ok: false };
}

// 番号入力: 満タンに近い電池は最高の見込み、届かないなら要る始めの温度
export function finForecastText(s) {
  if (!isNum(s.btemp)) return '温度センサーが読めません(始められません)';
  if (!isNum(s.fin_mx)) return `電池 ${s.btemp.toFixed(1)}℃ → 止めたあと ${deg(s.fin_tg)}℃`;
  if (s.fin_mx < s.fin_tg - 1) return `最高 約${Math.round(s.fin_mx)}℃(${deg(s.fin_tg)}℃には始め${Math.ceil(s.fin_need)}℃以上)`;
  return `最高 約${Math.round(s.fin_mx)}℃ の見込み`;
}
export function finShort(s) { return isNum(s.fin_mx) && s.fin_mx < s.fin_tg - 1; }

export function finSensorText(s) { return s.fin_sn ? `No.${s.fin_sn} をセンサー側に` : '記録がないので早めに止めます'; }

export function finRunText(s) {
  return `${s.fin_a.toFixed(1)}A  止めたあと予想 ${s.fin_pr.toFixed(1)}℃(狙い ${deg(s.fin_tg)}℃)  始め ${s.fin_t0.toFixed(1)}℃`
    + (s.fin_hold ? '  満タン間際' : '');
}

export function finTitle(s) {
  if (s.fin === 2) return `No.${s.cell_no}+${s.fin_m} 仕上げ40℃`;
  return s.cell_no ? `No.${s.cell_no} 仕上げ40℃` : '仕上げ40℃ 番号なし';
}
