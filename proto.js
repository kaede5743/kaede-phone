// KaedeSystem とのやりとり(行の組み立て・状態の保持・画面の振り分け)。画面の部品には触らない
// 取り決めは docs/superpowers/plans/2026-11-07-phone-ble-stage0-1.md の「通信の取り決め」と phone_proto.h

export const PROTO_VERSION = 1;

// 本体の PhPhase と同じ順番
export const PHASE = Object.freeze({
  SELECTOR: 0, BAT_READY: 1, BAT_COUNTDOWN: 2, BAT_RUN: 3, BAT_RESULT: 4, BAT_ERROR: 5,
  MOT_IDLE: 6, MOT_BUSY: 7, MOT_RUN: 8, CRS_PROMPT: 9, CRS_RUN: 10, CRS_FAIL: 11, CRS_RESULT: 12,
  MAN_IDLE: 13, MAN_RUN: 14, SEL_INPUT: 15, SEL_PROMPT: 16, SEL_RUN: 17, SEL_FAIL: 18, SEL_RESULT: 19, SEL_LIST: 20,
  SPD: 21, SPD_BUSY: 22,
  BAT_CELLNO: 23,   // 満充電(1本): 電池を見つけて番号を入れている
  BAT_WAKENO: 24,   // 電池起こし(4本): クールを選んでいる
  BAT_FINNO: 25,    // 仕上げ 40℃(2本): 1本目の番号・相手を入れている
});

const SCREEN_OF_PHASE = [
  'selector', 'batSetup', 'batSetup', 'batRun', 'batResult', 'batError',
  'motMenu', 'motBusy', 'motBusy', 'prompt', 'run', 'fail', 'result',
  'manual', 'manual', 'selInput', 'selPrompt', 'selRun', 'selFail', 'selResult', 'selList',
  'speed', 'speedBusy',
  'batCellNo', 'batWakeNo', 'batFinNo',
];

// スピードマネージャー(speed_math.h と同じ値)。ギヤ比は 10 倍、タイヤ径は 0.1mm 単位
export const GEARS_X10 = Object.freeze([35, 37, 40, 42, 50]);
export const TIRE_X10_MIN = 220, TIRE_X10_MAX = 310;

// 速度 [km/h] = モーター rpm ÷ ギヤ比 × タイヤ径[mm] × π × 60 ÷ 1,000,000。測れていなければ null
export function speedKmh(rpm, gearX10, tireX10) {
  if (!(rpm > 0) || !(gearX10 > 0)) return null;
  return rpm / (gearX10 / 10) * (tireX10 / 10) * Math.PI * 60 / 1e6;
}

export const REJECT_TEXT = Object.freeze({
  bad: '命令が読めませんでした',
  range: 'その値は使えません',
  state: '今は受け付けられません(状態が変わりました)',
  busy: '本体で操作中です',
});

// 充電の形の 1行を足す。行は [秒, mV, mA, 0.1mAh, 0.1℃ | null]
export function applyCurve(c, m) {
  if (typeof m.d !== 'string' || m.d !== c.dt || c.done) return false;
  if (m.end === 1) {
    c.done = true;
    c.ok = m.ok === 1;
    c.why = typeof m.why === 'string' ? m.why : '';
    c.n = Number.isInteger(m.n) ? m.n : 0;
    c.file = typeof m.f === 'string' ? m.f : '';
    c.cv = Number.isInteger(m.cv) ? m.cv : 0;
    return true;
  }
  if (Array.isArray(m.x)) {   // 本体の充電の形のファイルの行(2026-12-13 から)
    if (m.s !== c.lines.length || !m.x.every((l) => typeof l === 'string' && CURVE_LINE_RE.test(l))) return false;
    c.lines.push(...m.x);
    return true;
  }
  if (!Array.isArray(m.r) || m.s !== c.rows.length) return false;   // 抜けた行があれば捨てる(終わりで n と合わない)
  for (const r of m.r) {
    if (!Array.isArray(r) || r.length !== 5 || !r.slice(0, 4).every(Number.isInteger) || !(r[4] === null || Number.isInteger(r[4]))) return false;
  }
  c.rows.push(...m.r);
  return true;
}

// 本体の形のファイルの 1行(H/C/J/S/I/R/E、受け口と同じ決まり)
export const CURVE_LINE_RE = /^[HCJSIRE],[0-9A-Z.,: -]{0,78}$/;

// 集め始める
export function startCurve(c, dt) {
  c.dt = dt; c.rows = []; c.lines = []; c.done = false; c.ok = false; c.why = ''; c.n = 0; c.file = ''; c.cv = 0;
}

// notify で分けて届いた文字を、改行ごとの行に戻す。改行が来ないまま max を超えたら次の改行まで捨てる
export class LineBuffer {
  constructor(max = 4096) {
    this.max = max;
    this.buf = '';
    this.dropping = false;
  }
  push(text) {
    const out = [];
    for (const ch of text) {
      if (ch === '\n') {
        if (!this.dropping && this.buf.length > 0) out.push(this.buf);
        this.buf = '';
        this.dropping = false;
      } else if (ch === '\r') {
        // 捨てる
      } else if (!this.dropping) {
        this.buf += ch;
        if (this.buf.length > this.max) { this.buf = ''; this.dropping = true; }
      }
    }
    return out;
  }
}

export function createStore() {
  const state = {
    connected: false,
    stale: false,          // 切れたあと、新しい状態がまだ届いていない
    status: null,
    config: null,
    history: { course: null, rpm: [], i: [] },
    checks: { course: null, rpm: [] },   // 3.0V の確認の回転数(測れた回だけ)
    units: { n: 0, rows: [], complete: false },   // 選別の個体の一覧(本体が推定回転数の速い順に送る)
    cells: { n: 0, rows: [], complete: false },   // 電池の記録(満充電(1本)、番号順) {"t":"cr"}
    cellPairs: { n: 0, rows: [], complete: false },   // ペアの候補(差の小さい順、先頭がおすすめ) {"t":"cp"}
    cellRecs: { n: 0, rows: [], complete: false },    // その電池の記録(新しい順、bat.cellrecs N) {"t":"ce"}
    // 充電の形(bat.cellcurve 日時 で本体が SD のログを 40点ずつ {"t":"cc"} で送る。最後に end:1)
    curve: { dt: '', rows: [], lines: [], done: false, ok: false, why: '', n: 0, file: '', cv: 0 },
    measDetail: null,      // 計測の詳細 {"t":"md"}(最後に届いたもの。番号 no で今の結果のものか確かめる)
    versionOk: true,
  };
  const store = {
    state,
    onReply: null,         // (id, res) => void
    onChange: null,        // () => void
    onQueue: null,         // (m) => void  あとから送信: 本体が渡した未送信の計測 {"t":"q"}
    onQueueDone: null,     // () => void   あとから送信: 渡すものが無くなった {"t":"qd"}
    onHello: null,         // () => void   本体の hello(つないだ直後。時計合わせを送る)
    apply(line) {
      let m;
      try { m = JSON.parse(line); } catch { return false; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
      if (m.t === 'q') { if (store.onQueue) store.onQueue(m); return true; }        // 画面は変えない
      if (m.t === 'qd') { if (store.onQueueDone) store.onQueueDone(); return true; }
      switch (m.t) {
        case 's':
          state.status = m;
          state.stale = !state.connected;
          break;
        case 'l':   // 今の回転数だけ。状態が届く前は捨てる
          if (!state.status) return false;
          state.status.live = m.live;
          break;
        case 'c':
          state.config = m;
          break;
        case 'h':
          applyHistory(state.history, m);
          break;
        case 'u':
          if (!applyUnit(state.units, m)) return false;
          break;
        case 'cr':   // 電池の記録の 1行(個体の一覧と同じ i・n の送り方)
          if (!applyUnit(state.cells, m)) return false;
          break;
        case 'cp':   // ペアの候補の 1行
          if (!applyUnit(state.cellPairs, m)) return false;
          break;
        case 'ce':   // その電池の記録の 1行(k と dt で行を見分けて cell.renum / cell.del)
          if (!applyUnit(state.cellRecs, m)) return false;
          break;
        case 'cc':   // 充電の形の一部か終わり。今集めている日時のものだけ
          if (!applyCurve(state.curve, m)) return false;
          break;
        case 'md':   // 計測の詳細(結果の画面に入ったときと sel.detail のとき)
          if (typeof m.no !== 'number') return false;
          state.measDetail = m;
          break;
        case 'k':   // 本体は変わるたびに一覧を全部送る
          if (!Array.isArray(m.rpm) || !m.rpm.every((v) => typeof v === 'number')) return false;
          state.checks = { course: m.course, rpm: m.rpm };
          break;
        case 'r':
          if (store.onReply) store.onReply(m.id, m.res);
          break;
        case 'hello':
          state.versionOk = m.v === PROTO_VERSION;
          if (store.onHello) store.onHello();
          break;
        default:
          return false;
      }
      if (store.onChange) store.onChange();
      return true;
    },
    markConnected() {
      state.connected = true;
      if (state.status) state.stale = true;   // 新しい状態が届くまでは古い値
      if (store.onChange) store.onChange();
    },
    markDisconnected() {
      state.connected = false;
      if (state.status) state.stale = true;
      if (store.onChange) store.onChange();
    },
  };
  return store;
}

// 個体の一覧の 1 行。i=0 で作り直し、飛んだ行は入れない(本体は印が変わると先頭から送り直す)
function applyUnit(u, m) {
  if (!Number.isInteger(m.i) || !Number.isInteger(m.n) || m.i < 0 || m.n < 0) return false;
  if (m.i === 0) { u.n = m.n; u.rows = []; u.complete = m.n === 0; }
  if (m.n === 0) return true;
  if (m.i !== u.rows.length || m.n !== u.n) return true;   // 飛んだ・別の一覧の行は捨てる
  const { t, i, n, ...row } = m;
  u.rows.push(row);
  u.complete = u.rows.length === u.n;
  return true;
}

function applyHistory(h, m) {
  if (!Array.isArray(m.rpm) || !Array.isArray(m.i) || !Number.isInteger(m.from) || m.from < 0) return;
  if (h.course !== m.course) { h.course = m.course; h.rpm = []; h.i = []; }
  if (m.from > h.rpm.length) return;   // 間が抜ける。本体は先頭から送り直すので待つ
  h.rpm.length = m.from;
  h.i.length = m.from;
  h.rpm.push(...m.rpm);
  h.i.push(...m.i.slice(0, m.rpm.length));
}

// 画面の名前。状態が届くまでは接続画面。切れていても最後の状態の画面を出す
export function screenFor(state) {
  if (!state.status) return 'connect';
  return SCREEN_OF_PHASE[state.status.phase] ?? 'motBusy';
}

// 文字の引数(所有者の名前)の最大バイト数。本体の PH_TEXT_MAX - 1
export const TEXT_ARG_MAX_BYTES = 47;

// 文字の引数として送れるか(制御文字なし・UTF-8 で 47 バイトまで)
export function textArgOk(text) {
  return typeof text === 'string' && !/[\u0000-\u001f\u007f]/.test(text) &&
    new TextEncoder().encode(text).length <= TEXT_ARG_MAX_BYTES;
}

// arg: 数値(整数)か、文字の引数をとる命令(sel.owner)なら文字列。空の文字列は引数なし
export function buildCommand(id, op, arg) {
  if (!Number.isInteger(id) || id < 0 || id > 65535) throw new Error('bad id');
  if (!/^[a-z.]+$/.test(op)) throw new Error('bad op');
  if (typeof arg === 'string') {
    if (!textArgOk(arg)) throw new Error('bad text');
    return arg === '' ? `${id} ${op}\n` : `${id} ${op} ${arg}\n`;
  }
  if (arg === undefined) return `${id} ${op}\n`;
  if (!Number.isInteger(arg)) throw new Error('bad arg');
  return `${id} ${op} ${arg}\n`;
}
