// ===== バッテリーラボへの送信(満充電(1本)の記録。本体から bat.cells → bat.cellrecs N で集めて、まとめて送る) =====
// 受け口 race_manager addBatteryLabRecords。送信キーはモーターラボと同じもの
export const BATLAB_URL = 'https://asia-northeast1-kaede-race-maneger.cloudfunctions.net/addBatteryLabRecords';
export const BATLAB_YEARS_URL = 'https://asia-northeast1-kaede-race-maneger.cloudfunctions.net/listBatteryLabYears';
export const BATLAB_POST_MAX = 200;   // 受け口が 1 回に受け取る数

const DT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

// 本体の記録の 1行({"t":"ce"} の中身)を受け口に送る形にする。日時の無い行(時計を合わせる前)は送らない
export function batLabRec(r) {
  if (!r || !Number.isInteger(r.no) || typeof r.dt !== 'string') return null;
  const dt = r.dt.slice(0, 19);
  if (!DT_RE.test(dt)) return null;
  const out = { no: r.no, dt, mah: Number.isInteger(r.mah) ? r.mah : Math.round(Number(r.mah) || 0) };
  if (typeof r.ir === 'number' && Number.isFinite(r.ir) && r.ir > 0) out.ir = r.ir;
  if (typeof r.tc === 'number' && Number.isFinite(r.tc)) out.tc = r.tc;
  if (typeof r.why === 'string') out.why = r.why;
  // 始めの上がり方(mV)・乱れの回数・怪しい印(本体 2026-11-29 から。古い本体の行には無い)
  for (const f of ['jm', 'nz', 'sus']) if (Number.isInteger(r[f])) out[f] = r[f];
  return out;
}

// 怪しい印(本体の CELL_SUS_*)の理由
const SUS_TEXT = [[1, '上がり方が大きい'], [2, '乱れが多い'], [4, '前回より高い'], [8, '満充電の直後でない']];
export function susText(sus) {
  return Number.isInteger(sus) ? SUS_TEXT.filter(([b]) => sus & b).map(([, t]) => t).join('・') : '';
}

// 集めた行から本文を作る(受け口の上限ごとに分ける)。送るものが無ければ []
export function batLabBodies(key, rows) {
  const recs = (Array.isArray(rows) ? rows : []).map(batLabRec).filter(Boolean);
  const out = [];
  for (let i = 0; i < recs.length; i += BATLAB_POST_MAX) out.push({ key, recs: recs.slice(i, i + BATLAB_POST_MAX) });
  return out;
}

// 送ったあとのトースト。増えも番号の付け替えも無ければ出さない
export function batLabToast(added, moved) {
  if (added > 0 && moved > 0) return `バッテリーラボに ${added} 件送りました(番号の付け替え ${moved} 件)`;
  if (added > 0) return `バッテリーラボに ${added} 件送りました`;
  if (moved > 0) return `バッテリーラボの番号を ${moved} 件付け替えました`;
  return '';
}

// 本体の一覧にある番号ごとに cell.year の文字 "<番号>|<年>"(年なしは "<番号>|-")
export function yearCommands(nos, years) {
  const y = years && typeof years === 'object' ? years : {};
  return (Array.isArray(nos) ? nos : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= 99).map((n) => {
    const v = y[String(n)];
    return Number.isInteger(v) && v >= 0 && v <= 99 ? `${n}|${v}` : `${n}|-`;
  });
}
