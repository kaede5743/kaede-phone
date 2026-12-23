// KaedeSystem をスマホから操作するページ。本体の状態を映すだけで、操作できるかは本体が決める
import { createChargeWatch, chargeEvent, restLeft } from './notify.js';
import { FIN_PRESET1, FIN_PRESET2, finReasonText, finJudge, finForecastText, finShort, finSensorText, finRunText, finTitle } from './fin.js';
import { BATLAB_URL, BATLAB_YEARS_URL, BATLAB_CURVE_URL, batLabBodies, batLabToast, yearCommands, susText, curveBody, curveTodo, curveToast } from './batlab.js';
import { LineBuffer, createStore, startCurve, screenFor, buildCommand, textArgOk, REJECT_TEXT, PHASE, GEARS_X10, TIRE_X10_MIN, TIRE_X10_MAX, speedKmh } from './proto.js';
import { esc, num, unitListHtml, unitDetailHtml, measResultHtml, measDetailHtml, measLabBody, refCommandText, canResend, queueLabBody, labCodeOf, backfillToast, clockText } from './select.js';

const SVC = '5f3a9c10-7d2e-4b8a-9e61-2c4d8f0a1b01';
const RX  = '5f3a9c10-7d2e-4b8a-9e61-2c4d8f0a1b02';   // ページ → 本体
const TX  = '5f3a9c10-7d2e-4b8a-9e61-2c4d8f0a1b03';   // 本体 → ページ
const PRESETS = [2.70, 2.75, 2.80, 2.85, 2.90, 2.95, 3.00];
const REPLY_TIMEOUT_MS = 5000;
const LONG_PRESS_MS = 1000;
const DEMO = new URLSearchParams(location.search).has('demo');

const store = createStore();
const st = store.state;
const $ = (id) => document.getElementById(id);
const view = $('view');

// ===== 送る: 1 件ずつ。返事が来るまで次を送らない。同じ命令が待っていれば値だけ差し替える =====
let nextId = 1;
let pending = null;            // { id, op, timer }
const queue = [];              // { op, arg }
let rxChar = null;

// multi: 同じ命令を値を変えて何度も送る(sel.del)。ふつうは最後の値だけ送る(設定のつまみなど)
// onOk: 本体が ok と返したときに呼ぶ(sel.del の送れた印を覚える)
// onFail: 断られたとき(res を渡す)。あればいつもの知らせの代わりに呼ぶ
function send(op, arg, multi = false, onOk = null, onFail = null) {
  if (!st.connected) { if (!multi) toast('つながっていません'); return; }
  if (!multi && pending && pending.op === op && arg === undefined) return;   // 連打
  const q = !multi && queue.find((x) => x.op === op);
  if (q) { q.arg = arg; return; }
  queue.push({ op, arg, onOk, onFail, quiet: multi });
  pump();
}

async function pump() {
  if (pending || queue.length === 0) return;
  const { op, arg, onOk, onFail, quiet } = queue.shift();
  const id = nextId;
  nextId = nextId >= 65535 ? 1 : nextId + 1;
  const line = buildCommand(id, op, arg);
  pending = { id, op, onOk, onFail, quiet, timer: setTimeout(() => { pending = null; if (!quiet) toast('届きませんでした'); pump(); }, REPLY_TIMEOUT_MS) };
  try {
    if (DEMO) demoCommand(id, op, arg);
    else await rxChar.writeValueWithResponse(new TextEncoder().encode(line));
  } catch (e) {
    clearTimeout(pending.timer);
    pending = null;
    toast('送れませんでした');
    pump();
  }
}

store.onReply = (id, res) => {
  if (!pending || pending.id !== id) return;
  clearTimeout(pending.timer);
  const p = pending;
  pending = null;
  if (res === 'ok') { if (p.onOk) p.onOk(); }
  else if (p.onFail) p.onFail(res);
  else if (!p.quiet) toast(REJECT_TEXT[res] || `断られました (${res})`);   // sel.del など続けて送る命令は黙って次へ
  pump();
};

// ===== Bluetooth =====
let device = null;
let retryMs = 0;
let retryTimer = null;
let lineBuf = new LineBuffer();
let decoder = new TextDecoder();

async function connectTap() {
  if (!navigator.bluetooth) return;
  try {
    device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }] });
  } catch (e) {
    return;   // 選ばずに閉じた
  }
  device.addEventListener('gattserverdisconnected', onDisconnected);
  retryMs = 0;
  await openLink();
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function openLink() {
  clearTimeout(retryTimer);
  setConn('retry', 'つないでいます…');
  try {
    const server = await withTimeout(device.gatt.connect(), 15000);
    const svc = await server.getPrimaryService(SVC);
    rxChar = await svc.getCharacteristic(RX);
    const tx = await svc.getCharacteristic(TX);
    lineBuf = new LineBuffer();
    decoder = new TextDecoder();
    tx.addEventListener('characteristicvaluechanged', (e) => {
      const text = decoder.decode(e.target.value, { stream: true });
      for (const line of lineBuf.push(text)) store.apply(line);
    });
    await tx.startNotifications();   // ここで初回はペアリング(本体に出た 6 桁を入れる)
    retryMs = 0;
    store.markConnected();
  } catch (e) {
    try { device.gatt.disconnect(); } catch {}
    scheduleRetry();
  }
}

function onDisconnected() {
  rxChar = null;
  if (pending) { clearTimeout(pending.timer); pending = null; }
  queue.length = 0;
  bfSent = 0; bfBad = 0;
  store.markDisconnected();
  scheduleRetry();
}

// 2 秒、4 秒、8 秒、以後 8 秒ごとに試す
function scheduleRetry() {
  if (!device) return;
  clearTimeout(retryTimer);
  retryMs = retryMs ? Math.min(retryMs * 2, 8000) : 2000;
  setConn('retry', `切断中(${retryMs / 1000}秒後につなぎ直す)`);
  retryTimer = setTimeout(openLink, retryMs);
}

function setConn(kind, text) {
  $('conn').className = `conn ${kind}`;
  $('connText').textContent = text;
}

// ===== 表示の部品 =====
let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

function ask(text, yes = '進める') {
  const d = $('ask');
  $('askText').textContent = text;
  $('askYes').textContent = yes;
  d.returnValue = '';
  d.showModal();
  return new Promise((resolve) => d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true }));
}

function mmss(s) {
  if (!Number.isFinite(s) || s <= 0) return '0:00';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}
function hm(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return h > 0 ? (m ? `${h}時間${m}分` : `${h}時間`) : `${m}分`;
}

// 長押し(1 秒)。押している間は進み具合を見せる
function bindLongPress(el, onDone) {
  let t0 = 0, raf = 0;
  const reset = () => { t0 = 0; cancelAnimationFrame(raf); el.style.setProperty('--p', 0); };
  const tick = () => {
    if (!t0) return;
    const p = Math.min(1, (performance.now() - t0) / LONG_PRESS_MS);
    el.style.setProperty('--p', p);
    if (p >= 1) { reset(); if (navigator.vibrate) navigator.vibrate(60); onDone(); return; }
    raf = requestAnimationFrame(tick);
  };
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); t0 = performance.now(); tick(); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, reset);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

const stopBtn = (label = '長押しで中止') => `<button class="btn stop act" data-long="stop"><span>${label}</span></button>`;

// ===== 充電の終わりの知らせ(振動・通知)と、充電中に画面を消さない =====
// 画面が消えると Bluetooth が切れやすく、知らせも届かないので、知らせを ON にしている間は充電中の画面をつけたままにする
const NOTIFY_KEY = 'kaede_phone_notify';
const chargeWatch = createChargeWatch();
function notifyOn() { try { return localStorage.getItem(NOTIFY_KEY) !== '0'; } catch { return true; } }
function setNotifyOn(on) { try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* 覚えられなくてもこの間は効く */ } }
function canSysNotify() { return 'Notification' in window && 'serviceWorker' in navigator && location.protocol === 'https:'; }
function notifyLabel() {
  if (!notifyOn()) return 'OFF';
  if (canSysNotify() && Notification.permission === 'granted') return 'ON';
  return 'ON(振動だけ)';
}
async function toggleNotify() {
  if (notifyOn()) { setNotifyOn(false); updateWakeLock(); render(); return; }
  setNotifyOn(true);
  // 通知の許可はボタンを押したときにしか聞けない。断られても振動と画面の表示は出す
  if (canSysNotify() && Notification.permission === 'default') {
    try { await Notification.requestPermission(); } catch { /* 古いブラウザ */ }
  }
  if (canSysNotify() && Notification.permission === 'denied') toast('通知は許可されていません(振動だけ知らせます)');
  updateWakeLock(); render();
}
async function fireNotice(ev) {
  if (!notifyOn()) return;
  if (navigator.vibrate) navigator.vibrate(ev.kind === 'error' ? [600, 200, 600, 200, 600] : [300, 150, 300, 150, 300]);
  toast(`${ev.title}  ${ev.body}`);
  if (!canSysNotify() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(`KaedeSystem: ${ev.title}`, {
      body: ev.body, tag: 'kaede-charge', renotify: true, icon: 'icon.svg',
      vibrate: [300, 150, 300], requireInteraction: ev.kind === 'error',
    });
  } catch { /* 通知が出せなくても振動と画面の表示は出ている */ }
}
let wakeLock = null, wakeAsking = false;
async function updateWakeLock() {
  const s = st.status;
  const want = notifyOn() && st.connected && !!s && document.visibilityState === 'visible'
    && (s.phase === PHASE.BAT_RUN || s.phase === PHASE.BAT_COUNTDOWN || restLeft(s) !== null);
  if (want && !wakeLock && !wakeAsking && 'wakeLock' in navigator) {
    wakeAsking = true;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { wakeLock = null; }   // 電池の節約モードなどで断られることがある
    wakeAsking = false;
  } else if (!want && wakeLock) {
    const l = wakeLock; wakeLock = null;
    try { await l.release(); } catch { /* もう外れている */ }
  }
}
// 別のアプリから戻ると画面をつけたままにする設定が外れているので、もう一度頼む
document.addEventListener('visibilitychange', () => { updateWakeLock(); });

// ===== 画面 =====
// 画面ごとに骨組みを 1 回だけ作り、値は data-k の要素だけ書き換える(押している途中のボタンを作り直さない)
let local = null;              // ページの中だけで開く画面: 'crs' | 'motors' | 'list' | 'd:<番号>'(本体は動かさない)
let localFor = '';             // local を開いた画面。画面が変わったら閉じる
let resNoEdited = false;       // 結果画面の「番号を直す」の欄をスマホで書きかえたか
let finNoEdited = false, finMateEdited = false;   // 仕上げ(2本)の番号の欄をスマホで書きかえたか
let cellNoEdited = false;      // 番号入力の欄をスマホで書きかえたか(書きかえるまでは本体の番号についていく)
// 計測の所有者の候補(この端末で入れた名前。新しい順に 20 件まで)
const OWNERS_KEY = 'kaede_phone_owners';
function loadOwners() {
  try { const a = JSON.parse(localStorage.getItem(OWNERS_KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; }
  catch { return []; }
}
function rememberOwner(name) {
  if (!name) return;
  const a = [name, ...loadOwners().filter((x) => x !== name)].slice(0, 20);
  try { localStorage.setItem(OWNERS_KEY, JSON.stringify(a)); } catch { /* 保存できなくても送るのはできる */ }
}
// ===== モーターラボへの送信(本体は Wi-Fi を使わず、このページが送る) =====
// 送信キーはモーターラボの「本体の送信キー」(マスターのみ)で発行し、ここに一度入れる。この端末にだけ残る
const LAB_KEY_STORE = 'kaede_phone_motorlab_key';
const LAB_URL = 'https://asia-northeast1-kaede-race-maneger.cloudfunctions.net/addMotorLabMeasurement';
function labKey() { try { return cleanLabKey(localStorage.getItem(LAB_KEY_STORE)); } catch { return ''; } }
// キーは base64url(A-Z a-z 0-9 _ -)だけ。貼り付けで混ざる改行・空白・見えない文字は落とす
const cleanLabKey = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '');

// キーが受け口で通るかを確かめる(計測の値を付けずに送る: キーが合えば値の不備で 400、違えば 403)。
// true = 有効 / false = 違う / null = 確かめられなかった(通信の失敗など)
async function checkLabKey(key) {
  if (DEMO) return true;
  try {
    const res = await fetch(LAB_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    if (res.status === 401 || res.status === 403) return false;
    return res.status === 400 ? true : null;
  } catch { return null; }
}

async function editLabKey() {
  const cur = labKey();
  const v = window.prompt('モーターラボの送信キー(モーターラボの「本体の送信キー」で発行したもの)。空にすると消します。', cur);
  if (v === null) return;
  const key = cleanLabKey(v);
  try {
    if (key) localStorage.setItem(LAB_KEY_STORE, key);
    else localStorage.removeItem(LAB_KEY_STORE);
  } catch { toast('この端末には保存できませんでした'); return; }
  render();
  if (!key) { toast('送信キーを消しました'); return; }
  toast('送信キーを確かめています…');
  const ok = await checkLabKey(key);
  toast(ok === true ? '送信キーは有効です(保存しました)'
    : ok === false ? '送信キーが違います。モーターラボで最後に発行したキーを入れてください'
    : '保存しました(通信できず、キーが合っているかは確かめられませんでした)');
}

// 本体が送信を頼んできた回(状態の mreq2)。同じ回を二度送らない。
// (負荷1点の頃の本体は mreq で頼んできたが、その本体の値は今の形と合わないので送らない)
// 本文には詳細 {"t":"md"} の値も入れるので、まだ届いていなければ本体に sel.detail で頼んで待つ(10 秒まで)
let labSentReq = 0;
let detailAskedAt = 0;   // 結果の画面で詳細を頼んだとき
let labWaitReq = 0, labWaitSince = 0, labAskedAt = 0;
const LAB_DETAIL_WAIT_MS = 10000;
async function labUploadIfRequested(s) {
  if (!s || s.phase !== PHASE.SEL_RESULT || !s.mreq2 || s.mreq2 === labSentReq || st.stale) return;
  const key = labKey();
  if (!key) { labSentReq = s.mreq2; send('sel.uploaded', 7); toast('送信キーが入っていません(モーターのメニューで入れられます)'); return; }
  const body = measLabBody(s, st.measDetail, key);
  if (!body) {
    const now = Date.now();
    if (labWaitReq !== s.mreq2) { labWaitReq = s.mreq2; labWaitSince = now; labAskedAt = 0; }
    if (now - labWaitSince > LAB_DETAIL_WAIT_MS) { labSentReq = s.mreq2; send('sel.uploaded', 5); return; }
    if (now - labAskedAt > 3000) { labAskedAt = now; send('sel.detail'); }
    return;
  }
  labSentReq = s.mreq2;
  if (DEMO) { setTimeout(() => send('sel.uploaded', 1), 600); return; }
  let code = 5;
  try {
    const res = await fetch(LAB_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    code = res.ok ? 1 : (res.status === 401 || res.status === 403) ? 4 : res.status === 409 ? 6 : 5;
  } catch (e) {
    console.warn('モーターラボへ送れませんでした', e);
    code = 5;
  }
  send('sel.uploaded', code);
}

// ===== あとから送信: 本体が渡す未送信の計測({"t":"q"})を 1 件ずつ送り、結果を lab.done で返す =====
// 本体は返事が来てから次を渡す。渡すものが無くなると {"t":"qd"} が来るので、そこで件数を出す
let bfSent = 0, bfBad = 0;
store.onQueue = async (q) => {
  if (!Number.isInteger(q.id) || q.id < 1 || q.id > 65535) return;
  const done = (code) => send('lab.done', `${q.id}|${code}`, true);
  const key = labKey();
  if (!key) { done(7); return; }
  const body = queueLabBody(q, key);
  if (!body) { done(9); return; }
  if (DEMO) { setTimeout(() => { bfSent++; done(1); }, 300); return; }
  let code = 5;
  try {
    const res = await fetch(LAB_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* 本文が無くても番号は決まる */ }
    code = labCodeOf(res.status, json);
  } catch (e) {
    console.warn('あとから送信: モーターラボへ送れませんでした', e);
    code = 5;
  }
  if (code === 1) bfSent++;
  if (code === 9) bfBad++;
  done(code);
};
// 本体の時計はスマホの今の日時で合わせる(本体には時計を合わせる手段がほかに無く、記録の日付が ---- になるため)
store.onHello = () => { send('time', clockText(new Date()), true); };
store.onQueueDone = () => {
  const text = backfillToast(bfSent, bfBad);
  bfSent = 0; bfBad = 0;
  if (text) toast(text);
};

// ===== モーターラボで消した計測を、本体の記録(順位)からも外す =====
// 本体が状態に載せる機種のキー(mkey)の分だけ、消した計測の印「番号|計測日|負荷時回転数」を受け口から受け取り、
// まだ送っていない印を sel.del で本体へ送る。送った印はこの端末に覚えておく(本体も同じ印は二度当てない)
const LAB_DEL_URL = 'https://asia-northeast1-kaede-race-maneger.cloudfunctions.net/listMotorLabDeleted';
const DEL_SENT_STORE = 'kaede_phone_del_sent';
const DEL_PHASES = [PHASE.MOT_IDLE, PHASE.SEL_INPUT, PHASE.SEL_RESULT];   // 本体が受け付ける画面(回っていない)
const DEL_REFETCH_MS = 3 * 60 * 1000;
let delFetchedFor = '';   // 最後に受け取った機種(つなぎ直したら空に戻す)
let refSentFor = {};       // 機種ごとに本体へ送った総合点の基準の文字(つなぎ直したら空に戻す)
let delFetchedAt = 0;
let delBusy = false;
function delSent() { try { const o = JSON.parse(localStorage.getItem(DEL_SENT_STORE) || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }
function saveDelSent(o) { try { localStorage.setItem(DEL_SENT_STORE, JSON.stringify(o)); } catch { /* 覚えられなくても本体は二度当てない */ } }
async function syncDeleted(s) {
  if (DEMO || delBusy || !s || st.stale || !st.connected || !s.mkey || !DEL_PHASES.includes(s.phase)) return;
  const key = labKey();
  if (!key) return;
  if (delFetchedFor === s.mkey && Date.now() - delFetchedAt < DEL_REFETCH_MS) return;
  delBusy = true;
  const mkey = s.mkey;
  try {
    const res = await fetch(LAB_DEL_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, motor: mkey }) });
    if (!res.ok) return;
    const data = await res.json();
    delFetchedFor = mkey;
    delFetchedAt = Date.now();
    // 総合点の基準(モーターラボで機種ごとに決めたもの)を本体へ。前に送った値と同じなら送らない
    // (つなぎ直すと送り直す。本体も同じ値なら何もしない)
    if (st.status?.mkey === mkey && 'refs' in data) {
      const rt = refCommandText(data.refs);
      if (refSentFor[mkey] !== rt) send('sel.ref', rt, true, () => { refSentFor[mkey] = rt; });
    }
    const sent = delSent();
    const done = new Set(Array.isArray(sent[mkey]) ? sent[mkey] : []);
    for (const q of queue) if (q.op === 'sel.del') done.add(q.arg);   // 送っている途中の印は重ねない
    const todo = (Array.isArray(data.deleted) ? data.deleted : []).filter((sig) => !done.has(sig) && textArgOk(sig));
    if (!todo.length || st.status?.mkey !== mkey) return;   // 送るあいだに機種が変わったら、次の回に
    // 本体が ok と返した印だけ覚える(古い本体・SD に書けなかったときは、次につないだときに送り直す)
    for (const sig of todo) {
      send('sel.del', sig, true, () => {
        const o = delSent();
        const list = Array.isArray(o[mkey]) ? o[mkey] : [];
        if (!list.includes(sig)) o[mkey] = [...list, sig].slice(-300);
        saveDelSent(o);
      });
    }
  } catch (e) {
    console.warn('消した計測の印を受け取れませんでした', e);
  } finally {
    delBusy = false;
  }
}

// ===== バッテリーラボへ送る(満充電(1本)の記録を本体から集めて、受け口に送る) =====
// 電池の待機中・結果の画面で送る。本体は 1本ずつ記録を渡すので、読めた電池からすぐ送る
// (2026-11-29 実機: 14本ぶん読み終えてからまとめて送っていたので、次の電池を入れる(番号入力・充電中は読めない)
//  ほうが早く、途中で毎回やめになり、9〜14 の記録が届かなかった)。
// 充電した電池は「まだ送っていない」として覚え(この端末に残す)、次に送れるときに一番先に送る。
// ほかの電池(本体であとから番号を直した記録など)は、つないだあとに一度だけ順に見直す。
// 記録の一覧の画面を開いている間は、画面の記録と取り合うので待つ(閉じたら送る)
const BAT_SYNC_PHASES = [PHASE.BAT_READY, PHASE.BAT_RESULT];
const BAT_PENDING_STORE = 'kaede_phone_batlab_pending';
let batSweptConn = false;    // このつなぎで全部の電池を見直したか(つなぎ直したら戻す)
let batNeedCurve = [];       // 受け口の返事 needCurve(充電の形がまだ無い記録の日時)
let batCurveTried = new Set();   // このつなぎで集めようとした日時(つなぎ直したら戻す)
let batWantSync = false;
let batSyncBusy = false;
let batPrevPhase = -1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(100); }
  return false;
}
function batPending() {
  try { const a = JSON.parse(localStorage.getItem(BAT_PENDING_STORE) || '[]'); return Array.isArray(a) ? a.filter((n) => Number.isInteger(n) && n >= 1 && n <= 99) : []; }
  catch { return []; }
}
function setBatPending(a) { try { localStorage.setItem(BAT_PENDING_STORE, JSON.stringify(a.slice(0, 99))); } catch { /* 覚えられなくても見直しで送る */ } }
function batSyncOk() {
  return st.connected && !st.stale && BAT_SYNC_PHASES.includes(st.status?.phase) && !(local === 'cells' || (local && local.startsWith('cr:')));
}
function batLabCheck(s) {
  if (!s) return;
  const ph = s.phase;
  if (ph === PHASE.BAT_RESULT && batPrevPhase !== PHASE.BAT_RESULT && batPrevPhase !== -1) {
    // 充電した電池を「まだ送っていない」の先頭に(番号なしの回は記録がない)
    if (s.cell && Number.isInteger(s.cell_no) && s.cell_no > 0) setBatPending([s.cell_no, ...batPending().filter((n) => n !== s.cell_no)]);
    batWantSync = true;
  }
  if (st.connected && BAT_SYNC_PHASES.includes(ph) && (!batSweptConn || batPending().length)) batWantSync = true;
  batPrevPhase = ph;
  if (batWantSync && !batSyncBusy && batSyncOk()) syncBatLab();
}
// 番号 no の記録を本体から読み、受け口へ送る。{added, moved} / 読めない・送れないときは null
async function batSendCell(key, no) {
  st.cellRecs.complete = false; st.cellRecs.rows = [];
  send('bat.cellrecs', no, true);
  if (!await waitUntil(() => st.cellRecs.complete || !batSyncOk(), 8000) || !batSyncOk()) return null;
  let added = 0, moved = 0;
  for (const body of batLabBodies(key, st.cellRecs.rows)) {
    if (DEMO) { added += body.recs.length; batNeedCurve = body.recs.slice(0, 2).map((r) => r.dt); continue; }
    const res = await fetch(BATLAB_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) { if (res.status === 403) toast('バッテリーラボ: 送信キーが違います'); return null; }
    const j = await res.json();
    added += j.added || 0; moved += j.moved || 0;
    if (Array.isArray(j.needCurve)) batNeedCurve = j.needCurve;
  }
  return { added, moved };
}
async function syncBatLab() {
  const key = labKey();
  batWantSync = false;
  if (!key) { batSweptConn = true; setBatPending([]); return; }
  batSyncBusy = true;
  let added = 0, moved = 0, curves = 0, done = false;
  try {
    await sleep(1000);   // 結果の画面に入った直後は本体が記録を書いている
    if (!batSyncOk()) return;
    // 1) 充電した電池(まだ送っていない)を新しい順に
    for (const no of batPending()) {
      const r = await batSendCell(key, no);
      if (!r) return;
      added += r.added; moved += r.moved;
      setBatPending(batPending().filter((n) => n !== no));
    }
    // 2) つないだあと一度だけ、全部の電池を見直す(番号の付け替えなど)。終わったら生産年を本体へ
    if (!batSweptConn) {
      st.cells.complete = false; st.cells.rows = [];
      send('bat.cells', undefined, true);
      if (!await waitUntil(() => st.cells.complete || !batSyncOk(), 8000) || !batSyncOk()) return;
      const nos = st.cells.rows.map((r) => r.no).filter((n) => Number.isInteger(n));
      for (const no of nos) {
        const r = await batSendCell(key, no);
        if (!r) return;
        added += r.added; moved += r.moved;
      }
      // 番号ごとの生産年(バッテリーラボのメモの先頭「26-」など)を本体へ。本体は同じ年どうしだけでペアを組む
      let years = {};
      if (!DEMO) {
        const yr = await fetch(BATLAB_YEARS_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
        if (!yr.ok) return;
        years = (await yr.json()).years || {};
      }
      if (!batSyncOk()) return;
      for (const t of yearCommands(nos, years)) send('cell.year', t, true);
      batSweptConn = true;
    }
    // 3) 充電の形がまだ無い記録を、本体の SD のログから集めて送る(古い本体は断るので、このつなぎではやめる)
    for (const dt of curveTodo(batNeedCurve, batCurveTried)) {
      batCurveTried.add(dt);
      startCurve(st.curve, dt);
      let refused = false;
      send('bat.cellcurve', dt, true, null, () => { refused = true; });
      if (!await waitUntil(() => st.curve.done || refused || !batSyncOk(), 30000) || !batSyncOk()) return;
      if (refused) { batNeedCurve.forEach((d) => batCurveTried.add(d)); break; }
      if (st.curve.why === 'busy') batCurveTried.delete(dt);   // 本体が休ませた電圧を取っている途中: あとでもう一度
      const body = curveBody(key, st.curve);
      if (!body) continue;
      if (DEMO) { if (body.rows || body.lines) curves++; continue; }
      const res = await fetch(BATLAB_CURVE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) continue;
      if ((await res.json()).saved && (body.rows || body.lines)) curves++;
    }
    done = true;
  } catch (e) {
    console.warn('バッテリーラボへ送れませんでした', e);
  } finally {
    batSyncBusy = false;
    const text = [batLabToast(added, moved), curveToast(curves)].filter(Boolean).join(' / ');
    if (text) toast(text);
    if (!done && st.connected) batWantSync = true;   // 途中でやめた回は、次に送れるときに続きから送る
  }
}

const ownerField = () => `<label class="row"><span>所有者</span><input class="act" data-f="owner" list="ownerList" autocomplete="off" aria-label="所有者の名前"></label>
      <datalist id="ownerList">${loadOwners().map((o) => `<option value="${esc(o)}"></option>`).join('')}</datalist>`;
let shown = '';

const SCREENS = {
  connect() {
    if (!navigator.bluetooth && !DEMO) {
      return `<p class="h">このブラウザでは使えません</p><p class="note">Android の Chrome で開いてください。</p>`;
    }
    return `<p class="h">本体とつなぐ</p>
      <p class="note">KaedeSystem の電源を入れて、近くで「接続する」を押してください。初めてのときは本体に出る 6 桁の番号をスマホに入れます。</p>
      <div class="bottom"><button class="btn go" data-act="connect">接続する</button></div>`;
  },
  selector() {
    return `<span class="state">メニュー</span>
      <button class="btn go appbig act" data-cmd="app" data-arg="1">Battery Manager</button>
      <button class="btn go appbig act" data-cmd="app" data-arg="2">Motor Manager</button>
      <button class="btn go appbig act" data-cmd="app" data-arg="3">Speed Manager</button>`;
  },
  batSetup() {
    if (local === 'cells') return cellsHtml();
    if (local && local.startsWith('cr:')) return cellRecsHtml(+local.slice(3));
    // 3.00V の次の 7 番が満充電(2A で入れてピークか、始めの上がり方で決めた上限で止める)、8 番が満充電(1本、片側ダミー電池)
    const chips = PRESETS.map((v, k) => `<button class="chip act" data-cmd="bat.preset" data-arg="${k}" data-preset="${k}">${v.toFixed(2)}</button>`).join('')
      + `<button class="chip act" data-cmd="bat.preset" data-arg="${PRESETS.length}" data-full="1">満充電</button>`
      + `<button class="chip act" data-cmd="bat.preset" data-arg="${PRESETS.length + 1}" data-cell="1">1本</button>`
      + `<button class="chip act" data-cmd="bat.preset" data-arg="${FIN_PRESET1}" data-fin="1">40℃</button>`
      + `<button class="chip act" data-cmd="bat.preset" data-arg="${FIN_PRESET2}" data-fin="2">40℃2本</button>`
      + `<button class="chip act" data-cmd="bat.preset" data-arg="${PRESETS.length + 2}" data-wake="1">起こし</button>`;
    return `<span class="state" data-k="label"></span>
      <div class="big"><span data-k="v"></span><small>V</small></div>
      <p class="note">電池の電圧(目標は下のボタンで選びます)</p>
      <div class="chips">${chips}</div>
      <div class="chips">
        <button class="chip act" data-cmd="bat.fine" data-arg="-1">-0.01V</button>
        <button class="chip act" data-cmd="bat.fine" data-arg="1">+0.01V</button>
      </div>
      <p class="note">目標 <span data-k="preset"></span>(上の段を選んでから ±0.01V で微調整できます)</p>
      <p class="note" data-k="cellNote" hidden>片側にダミー電池を入れて、電池を 1本つないでください。つなぐと番号を聞きます。</p>
      <p class="note" data-k="finNote1" hidden>仕上げ40℃(1本): 走った直後の電池を満タンで止め、止めたあとの最高が 40℃ になるようにします。片側にダミー電池を入れて 1本つなぐと番号を聞きます。温度センサーを電池に向けてください。</p>
      <p class="note" data-k="finNote2" hidden>仕上げ40℃(2本): いつも同じ 2本セットを、ホルダーに入れたまま仕上げます。つなぐと 1本目の番号を聞き、相手とセンサー側を出します。</p>
      <p class="note" data-k="wakeNote" hidden>電池起こし: 4本用ホルダーをつないでください。つなぐとクールを聞きます(放電は放電器で)。</p>
      <p class="note warn" data-k="packNote" hidden>2本は片方の満タンを見のがしがちです。1本ずつなら「1本」が確実です。</p>
      <div data-k="countdownBox" hidden>
        <p class="say" data-k="countdown"></p>
        <button class="btn sub act" data-cmd="bat.cancel">キャンセル</button>
      </div>
      <button class="row act" data-act="buz"><span>ブザー</span><span data-k="buz"></span></button>
      <button class="row act" data-act="race"><span>レース用(早く完了)</span><span data-k="race"></span></button>
      <button class="row act" data-act="notify"><span>終わりの知らせ(振動・通知)</span><span data-k="notify"></span></button>
      <button class="row act" data-act="cells"><span>電池の記録・ペア</span><span>›</span></button>
      <div class="bottom pair">
        <button class="btn sub act" data-cmd="app" data-arg="0">メニューへ</button>
        <button class="btn sub act" data-cmd="app" data-arg="2">モーターへ</button>
      </div>`;
  },
  batRun() {
    return `<span class="state run" data-k="label"></span>
      <div class="big"><span data-k="v"></span><small>V</small></div>
      <div class="grid">
        <div class="cell"><b data-k="i"></b><span>電流 A</span></div>
        <div class="cell"><b data-k="mah"></b><span>充電量 mAh</span></div>
        <div class="cell"><b data-k="elapsed"></b><span>経過</span></div>
        <div class="cell"><b data-k="temp"></b><span>本体 / 電池 ℃</span></div>
      </div>
      <p class="note">目標 <span data-k="preset"></span></p>
      <div class="grid" data-k="fcBox" hidden>
        <div class="cell"><b data-k="fcPeak"></b><span>最大 V</span></div>
        <div class="cell"><b data-k="fcDrop"></b><span>下がり mV</span></div>
      </div>
      <p class="note" data-k="fcStop"></p>
      <p class="note" data-k="cellInfo"></p>
      <div class="bottom">
        <div class="pair" data-k="bdoneBox" hidden>
          <button class="btn sub act" data-cmd="bat.finish">直前仕上げ</button>
          <button class="btn sub act" data-cmd="bat.recheck">再確認</button>
        </div>
        ${stopBtn('長押しで停止')}
      </div>`;
  },
  batResult() {
    return `<span class="state">結果</span>
      <p class="say" data-k="resTitle">充電が終わりました</p>
      <div data-k="restBox" hidden>
        <div class="big rest"><span data-k="restLeft"></span></div>
        <p class="note">電池を休ませて電圧を測っています。0:00 になるまで外さないでください</p>
      </div>
      <div class="big"><span data-k="v"></span><small>V</small></div>
      <p class="note">現在の電圧(自然放電でどれだけ下がったか見えます)</p>
      <div class="grid">
        <div class="cell"><b data-k="mah"></b><span>充電量 mAh</span></div>
        <div class="cell"><b data-k="elapsed"></b><span>かかった時間</span></div>
      </div>
      <p class="note" data-k="cellInfo"></p>
      <p class="say" data-k="partner"></p>
      <div data-k="cellEditBox" hidden>
        <label class="row"><span>番号を直す(1〜99)</span><span class="tgt">
          <input class="act" inputmode="numeric" data-f="resNo" aria-label="直す番号">
          <button class="chip act" data-act="resRenum">直す</button></span></label>
        <button class="btn sub act" data-act="resDel">この記録を消す</button>
      </div>
      <div class="bottom">
        <button class="btn go act" data-k="resClose" data-cmd="close">閉じる</button>
        <button class="btn stop act" data-k="restQuit" data-long="close" hidden><span>長押しで途中でやめる</span></button>
      </div>`;
  },
  batWakeNo() {
    // 電池起こし: クールを選んで始める(本体の A / C と決定と同じ)
    const btns = [1, 2, 3, 4, 5, 6].map((c) => `<button class="chip act" data-cmd="bat.wake" data-arg="${c}" data-wakec="${c}">${c === 6 ? '仕上げ' : c}</button>`).join('');
    return `<span class="state">電池起こし</span>
      <p class="say">始めるクールを押してください</p>
      <div class="chips">${btns}</div>
      <p class="note" data-k="wakeNext"></p>
      <p class="note">5段(5A → 4A → 3A → 2A → 0.8A)を決めた量で自動で進めます。クールが終わったら、放電器で 0.9V×4 まで放電して並べかえ、つなぎ直してください。</p>
      <p class="note">仕上げ: クール 5 のあと放電してから、2本ずつ 0.8A で 800mAh(ピークが出たら止めます)。4本ではクール 1〜5、2本では仕上げだけ始まります。</p>
      <div class="bottom"><button class="btn sub act" data-cmd="bat.cancel">キャンセル</button></div>`;
  },
  batCellNo() {
    return `<span class="state">番号入力</span>
      <p class="say" data-k="cellSay"></p>
      <label class="row"><span>番号(1〜99)</span><input class="act" inputmode="numeric" data-f="cellNo" placeholder="なし" aria-label="電池の番号"></label>
      <p class="note" data-k="finFc" hidden></p>
      <p class="note">本体の A / C でも番号を動かせます(1 の下が「なし」)。決めると満充電(1本)を始めます。</p>
      <button class="btn sub act" data-act="cellGoNone">番号なしで充電(測らず・記録せず)</button>
      <button class="btn sub act" data-act="cellMeas" data-k="cellMeasBtn">測るだけ(充電しない・接触の疑いのあとの測り直し)</button>
      <div class="bottom pair">
        <button class="btn sub act" data-cmd="bat.cancel">キャンセル</button>
        <button class="btn go act" data-act="cellGo" data-k="cellGoBtn">決定して充電</button>
      </div>`;
  },
  // 仕上げ 40℃(2本): 1本目の番号 → 本体が相手とセンサー側を出す → 開始(本体の A/C・決定と同じ流れ)
  batFinNo() {
    return `<span class="state">仕上げ40℃(2本)</span>
      <p class="say" data-k="finSay"></p>
      <label class="row"><span>1本目の番号(1〜99)</span><span class="tgt">
        <input class="act" inputmode="numeric" data-f="finNo" aria-label="1本目の番号">
        <button class="chip act" data-act="finFirst">相手を出す</button></span></label>
      <div data-k="finMateBox" hidden>
        <label class="row"><span>相手の番号</span><span class="tgt">
          <input class="act" inputmode="numeric" data-f="finMate" aria-label="相手の番号">
          <button class="chip act" data-act="finMate">変える</button></span></label>
        <p class="say" data-k="finSensor"></p>
      </div>
      <p class="note" data-k="finFc"></p>
      <div class="bottom pair">
        <button class="btn sub act" data-cmd="bat.cancel">キャンセル</button>
        <button class="btn go act" data-act="finGo" data-k="finGoBtn">開始</button>
      </div>`;
  },
  batError() {
    return `<span class="state err" data-k="label"></span>
      <p class="say" data-k="error"></p>
      <p class="note">原因を取り除いてから解除してください。</p>
      <div class="bottom"><button class="btn go act" data-cmd="err.clear">解除</button></div>`;
  },
  motMenu() {
    if (local === 'crs') return crsSetupHtml();
    if (local === 'motors') return motorsHtml();
    return `<span class="state">モーター</span>
      <p class="h" data-k="label"></p>
      <button class="row act" data-act="crs"><span>慣らし</span><span data-k="crsSummary"></span></button>
      <button class="row act" data-act="motors"><span>機種</span><span data-k="motorName"></span></button>
      <button class="row act" data-cmd="sel.enter"><span>計測</span><span>›</span></button>
      <button class="row act" data-act="labKey"><span>モーターラボの送信キー</span><span data-k="labKeyState"></span></button>
      <button class="row act" data-cmd="man.enter"><span>手動運転</span><span>›</span></button>
      <div class="bottom pair">
        <button class="btn sub act" data-cmd="app" data-arg="0">メニューへ</button>
        <button class="btn sub act" data-cmd="app" data-arg="1">バッテリーへ</button>
      </div>`;
  },
  motBusy() {
    return `<span class="state" data-k="label"></span>
      <p class="say">本体で操作中です</p>
      <div data-k="liveBox" hidden>
        <div class="big"><span data-k="live"></span><small>rpm</small></div>
        <p class="note">今の回転数(本体の画面と同じ)</p>
      </div>
      <p class="note" data-k="busyNote"></p>
      <div class="bottom" data-k="busyStop">${stopBtn('長押しで停止')}</div>`;
  },
  prompt() {
    return `<span class="state" data-k="label"></span>
      <p class="say" data-k="prompt"></p>
      <div class="bottom">
        <button class="btn go act" data-act="next">次へ(モーターが回ります)</button>
        ${stopBtn()}
      </div>`;
  },
  run() {
    return `<span class="state run" data-k="label"></span>
      <div class="big"><span data-k="live"></span><small>rpm</small></div>
      <p class="note">今の回転数(本体の画面と同じ)。目標とは 3.0V の確認で比べます。</p>
      <div class="grid">
        <div class="cell"><b data-k="rpm"></b><span>1 分平均 rpm</span></div>
        <div class="cell"><b data-k="target"></b><span>目標 rpm(3.0V)</span></div>
        <div class="cell"><b data-k="checks"></b><span>確認</span></div>
        <div class="cell"><b data-k="elapsed"></b><span>経過 / 最大</span></div>
        <div class="cell"><b data-k="mv"></b><span>電圧 V</span></div>
        <div class="cell"><b data-k="i"></b><span>電流 A</span></div>
      </div>
      <div class="chart" data-k="chart"></div>
      ${checksBox()}
      <div class="bottom">
        <button class="btn sub act" data-act="skip" data-k="skipBtn" hidden></button>
        ${stopBtn()}
      </div>`;
  },
  fail() {
    return `<span class="state err" data-k="label"></span>
      <p class="say">回転数を測れませんでした</p>
      <p class="note">本体の画面で理由を確かめてから、やり直してください。</p>
      <div class="bottom">
        <button class="btn go act" data-act="retry">もう一度(モーターが回ります)</button>
        ${stopBtn()}
      </div>`;
  },
  result() {
    return `<span class="state">結果</span>
      <p class="say">慣らしが終わりました</p>
      <div class="grid">
        <div class="cell"><b data-k="rpm"></b><span>仕上がり rpm</span></div>
        <div class="cell"><b data-k="target"></b><span>目標 rpm</span></div>
        <div class="cell"><b data-k="elapsed"></b><span>慣らした時間</span></div>
        <div class="cell"><b data-k="checks"></b><span>確認</span></div>
      </div>
      ${checksBox()}
      <p class="note">詳しい結果は本体の画面を見てください。</p>
      <div class="bottom"><button class="btn go act" data-cmd="close">閉じる</button></div>`;
  },
  // ===== スピードマネージャー =====
  speed() {
    if (local === 'motors') return motorsHtml('spd.motor');
    const chips = GEARS_X10.map((g, k) => `<button class="chip act" data-cmd="spd.gear" data-arg="${k}" data-gear="${k}">${(g / 10).toFixed(1)}</button>`).join('');
    return `<span class="state run" data-k="label"></span>
      <div class="big"><span data-k="kmh"></span><small>km/h</small></div>
      <p class="note">モーター <b data-k="live"></b> rpm(タイヤを空転させた音から)</p>
      <div class="grid">
        <div class="cell"><b class="up" data-k="kmhMax"></b><span>最高 km/h</span></div>
        <div class="cell"><b class="up" data-k="smax"></b><span>最高 rpm</span></div>
      </div>
      <div class="row"><span>タイヤ径</span><span class="tgt">
        <input class="act" inputmode="decimal" data-f="spdTire" aria-label="タイヤ径"> mm
        <button class="chip act" data-act="spdTire">変更</button></span></div>
      <p class="note">ギヤ比(:1)</p>
      <div class="chips five">${chips}</div>
      <button class="row act" data-act="motors"><span>機種</span><span data-k="spdMotor"></span></button>
      <div class="bottom">
        <button class="btn sub act" data-act="spdClr">最高値を消す</button>
        <button class="btn sub act" data-cmd="app" data-arg="0">メニューへ</button>
      </div>`;
  },
  speedBusy() {
    return `<span class="state" data-k="label"></span>
      <p class="say">本体で設定を直しています</p>
      <p class="note" data-k="spdBand"></p>
      <p class="note">本体の「決定」か「やめる」で計測の画面に戻ると、スマホからも操作できます。</p>`;
  },
  // ===== 段階2 =====
  manual() {
    return `<span class="state" data-k="label"></span>
      <div class="big"><span data-k="live"></span><small>rpm</small></div>
      <p class="note" data-k="manNote"></p>
      <div class="grid">
        <div class="cell"><b data-k="mv"></b><span>電圧 V(測った値)</span></div>
        <div class="cell"><b data-k="i"></b><span>電流 A</span></div>
        <div class="cell"><b data-k="elapsed"></b><span>経過</span></div>
        <div class="cell"><b data-k="kv"></b><span>rpm / V</span></div>
      </div>
      <div class="row"><span>電圧</span><span class="tgt">
        <input class="act" inputmode="decimal" data-f="manV" aria-label="手動運転の電圧"> V
        <button class="chip act" data-act="manV">変更</button>
      </span></div>
      <p class="note">0.5〜3.0V。回っている途中でも変えられます</p>
      <div class="bottom" data-k="manBtns"></div>`;
  },
  selInput() {
    return `<span class="state" data-k="label"></span>
      <p class="note">機種は本体の帯をタップして選び直せます</p>
      <label class="row"><span>番号</span><input class="act" inputmode="numeric" data-f="selNo" aria-label="個体の番号"></label>
      <p class="note" data-k="selNoNote"></p>
      ${ownerField()}
      <p class="note">セレクターを付けて負荷L: カーボン飛ばし 5 秒 → 2.3V 10 秒 → 2.8V・105mΩ 10 秒<br>
        → 負荷H に切り替えて 2.8V・105mΩ 10 秒 → 外して無負荷(3.0V)10 秒(上限 5A)</p>
      <div class="bottom">
        <button class="btn go act" data-act="selStart">測定開始(モーターが回ります)</button>
        <button class="btn sub act" data-cmd="mot.home">戻る</button>
      </div>`;
  },
  selPrompt() {
    return `<span class="state run" data-k="label"></span>
      <p class="say" data-k="prompt"></p>
      <div class="big"><span data-k="live"></span><small>rpm</small></div>
      <p class="note">今の回転数</p>
      <div class="bottom">
        <button class="btn go act" data-act="next">次へ(モーターが回ります)</button>
        ${stopBtn()}
      </div>`;
  },
  selRun() {
    return `<span class="state run" data-k="label"></span>
      <p class="say">測っています</p>
      <div class="big"><span data-k="live"></span><small>rpm</small></div>
      <p class="note">今の回転数</p>
      <div class="bottom">${stopBtn()}</div>`;
  },
  selFail() {
    return `<span class="state err" data-k="label"></span>
      <p class="say">回転数を測れませんでした</p>
      <p class="note">本体の画面で理由を確かめてから、やり直してください。</p>
      <div class="bottom">
        <button class="btn go act" data-act="retry">もう一度(モーターが回ります)</button>
        <button class="btn sub act" data-cmd="mot.home">中止</button>
      </div>`;
  },
  selResult() {
    return `<span class="state" data-k="label"></span>
      <div data-k="selRes"></div>
      <details class="det"><summary>詳細(段ごとの値)</summary><div data-k="selDet"></div></details>
      <div data-k="ownerBox">${ownerField()}</div>
      <div class="bottom" data-k="selBtns"></div>`;
  },
  selList() {
    if (local) return unitsLocalHtml();
    return `<span class="state" data-k="label"></span>
      <div data-k="unitList"></div>
      <div class="bottom pair">
        <button class="btn go act" data-cmd="sel.input">番号入力へ</button>
        <button class="btn sub act" data-cmd="mot.home">ホームへ</button>
      </div>`;
  },
};

// 選別の一覧と詳細(ページの中だけで開く。本体は動かさない)
function unitsLocalHtml() {
  if (local === 'list') {
    return `<span class="state">一覧(推定回転数の速い順)</span>
      <div data-k="unitList"></div>
      <div class="bottom"><button class="btn sub" data-act="back">戻る</button></div>`;
  }
  return `<span class="state">個体の詳細</span>
    <div data-k="unitDetail"></div>
    <div class="bottom"><button class="btn sub" data-act="list">一覧へ</button></div>`;
}

const unitRow = (no) => st.units.rows.find((r) => r.no === no) ?? null;

// 作り直すのは中身が変わったときだけ(0.25 秒ごとの回転数で作り直さない)
function setHtml(k, html) {
  const el = view.querySelector(`[data-k="${k}"]`);
  if (el && el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
  return el;
}

// 手動運転のボタン(止まっている・回っている・一時停止で変わる)
function manButtons(run) {
  if (run === 2) return `<button class="btn sub act" data-cmd="man.pause">一時停止</button>${stopBtn('長押しで停止')}`;
  if (run === 3) return `<button class="btn go act" data-act="manStart">再開(モーターが回ります)</button>${stopBtn('長押しで停止')}`;
  return `<button class="btn go act" data-act="manStart">開始(モーターが回ります)</button>
    <button class="btn sub act" data-cmd="mot.home">戻る</button>`;
}

// 3.0V の確認の回転数を全部並べる枠(慣らし中と結果の一番下)
function checksBox() {
  return `<div class="checks">
      <p class="checksHead">3.0V の確認の回転数</p>
      <div data-k="chkList"></div>
    </div>`;
}

function checksRows(rpm) {
  if (!rpm.length) return '<p class="note">まだ確認していません</p>';
  return rpm.map((r, k) => {
    const d = k > 0 ? r - rpm[k - 1] : null;
    const diff = d === null ? '' : `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : '−'}${num(Math.abs(d))}</span>`;
    return `<div class="chkRow"><span>${k + 1} 回目</span><b>${num(r)}</b>${diff}</div>`;
  }).join('');
}

// ===== 電池の記録・ペア(満充電(1本)の記録。本体が bat.cells で {"t":"cr"} と {"t":"cp"} を送る) =====
function cellsHtml() {
  return `<span class="state">電池の記録・ペア</span>
    <div data-k="cellsBody"></div>
    <div class="bottom pair">
      <button class="btn sub act" data-act="back">もどる</button>
      <button class="btn sub act" data-act="cells">読み直す</button>
    </div>`;
}

function cellsBodyHtml() {
  const c = st.cells, p = st.cellPairs;
  if (!c.complete) return '<p class="note">本体から記録を読み込んでいます…</p>';
  if (c.n === 0) return '<p class="say">まだ記録がありません</p><p class="note">満充電(1本)で充電すると記録されます。</p>';
  let h = '';
  if (p.complete && p.n > 0) {
    const b = p.rows[0];
    h += `<p class="say">おすすめ No.${b.a} と No.${b.b}(差 ${num(b.d, 0)} mΩ)</p>`;
    for (const r of p.rows.slice(1, 3)) h += `<p class="note">No.${r.a} と No.${r.b}(差 ${num(r.d, 0)} mΩ)</p>`;
  } else if (p.complete) {
    h += '<p class="note">ペアなし(同じ生産年で比べられる記録のある電池が 2本必要。年はバッテリーラボのメモの先頭「26-」など)</p>';
  }
  // 値は 25℃に直した信頼できる最新の回(本体の一覧と同じ)。傾きは記録から求めるまで仮の値
  const r0 = c.rows[0] || {};
  const sl = typeof r0.sl === 'number' ? `${num(r0.sl, 1)} mΩ/℃${r0.sln ? '' : '(仮)'}` : '';
  h += `<p class="note">内部抵抗は 25℃に直した信頼できる最新の回(ピークか測るだけで、接触の疑いのない回)${sl ? `(直し ${sl})` : ''}。電池を押すと、その電池の記録(番号を変える・消す)を開きます。</p><div class="grid">`;
  for (const r of c.rows) {
    h += `<button class="cell act" data-cellno="${r.no}"><b>No.${r.no}</b><span>${typeof r.ir === 'number' ? `${num(r.ir, 1)} mΩ${r.d ? `(${esc(r.d)})` : ''}` : '—'} ・ ${r.cnt}回</span></button>`;
  }
  return h + '</div>';
}

// ===== その電池の記録(新しい順。本体が bat.cellrecs N で {"t":"ce"} を送る) =====
const REASON_TEXT = { PEAK: 'ピーク', VMAX: '電圧上限', FLAT: '伸びなくなった', RE: '測るだけ' };
function shortDt(dt) { return typeof dt === 'string' && dt.length >= 16 ? `${dt.slice(5, 7)}/${dt.slice(8, 10)} ${dt.slice(11, 16)}` : esc(String(dt || '')); }

function cellRecsHtml(no) {
  return `<span class="state">No.${no} の記録</span>
    <div data-k="cellRecsBody"></div>
    <div class="bottom pair">
      <button class="btn sub act" data-act="cells">もどる</button>
      <button class="btn sub act" data-act="recsReload">読み直す</button>
    </div>`;
}

function cellRecsBodyHtml() {
  const c = st.cellRecs;
  if (!c.complete) return '<p class="note">本体から記録を読み込んでいます…</p>';
  if (c.n === 0) return '<p class="say">この電池の記録はありません</p>';
  let h = '<p class="note">新しい順。番号を入れて「変える」で別の電池の記録にします。消した記録は元に戻せません。</p>';
  for (const r of c.rows) {
    const ir = typeof r.ir === 'number' ? `${num(r.ir, 1)} mΩ` : '—';
    // 温度のある記録: その回の温度と 25℃に直した値(25±10℃ の外は比べない)
    let tc = '';
    if (typeof r.tc === 'number') tc = `<span> ・ ${num(r.tc, 1)} ℃` + (typeof r.ir25 === 'number' ? ` → 25℃で ${num(r.ir25, 1)} mΩ${r.why === 'PEAK' || r.why === 'RE' ? '' : '(ピーク以外で止まったので比べない)'}` : '(25±10℃の外で比べない)') + '</span>';
    h += `<div class="cell recRow">
      <b>${shortDt(r.dt)}</b><span>${ir} ・ ${num(r.mah)} mAh ・ ${esc(REASON_TEXT[r.why] || String(r.why || ''))}</span>${tc}${r.sus ? `<span class="warn"> ・ 接触の疑い(${esc(susText(r.sus))})で比べない</span>` : ''}
      <div class="row"><span>番号</span><span class="tgt">
        <input class="act" inputmode="numeric" data-renum="${r.k}" value="${r.no}" aria-label="新しい番号">
        <button class="chip act" data-act="recRenum" data-k="${r.k}" data-dt="${esc(r.dt)}">変える</button>
        <button class="chip del act" data-act="recDel" data-k="${r.k}" data-dt="${esc(r.dt)}">消す</button></span></div>
    </div>`;
  }
  return h;
}

// 記録を直したら(ok でも、見つからなかったときも)一覧と記録を読み直す
function cellEditSend(op, text, okMsg, no) {
  if (!st.connected) { toast('つながっていません'); return; }
  const reload = () => { send('bat.cells'); if (no) send('bat.cellrecs', no); };
  send(op, text, true, () => { toast(okMsg); reload(); }, (res) => {
    toast(res === 'range' ? '記録が見つかりません。読み直しました' : res === 'state' ? 'いまは直せません(充電中・番号入力中)' : 'SD に書けませんでした');
    reload();
  });
}

function crsSetupHtml() {
  return `<span class="state">慣らしの設定</span>
    <label class="row"><span>慣らし方</span><select class="act" data-set="crs.mode" data-f="mode"></select></label>
    <div class="row"><span>目標</span><span class="tgt">
      <select class="act" data-f="tgtKind"><option value="auto">自動</option><option value="manual">手入力</option></select>
      <input class="act" inputmode="numeric" data-f="tgtRpm" aria-label="目標 rpm">
    </span></div>
    <label class="row"><span>電圧 V</span><input class="act" inputmode="decimal" data-f="v" aria-label="電圧"></label>
    <div class="row"><span>最大時間</span><span class="hm">
      <input class="act" inputmode="numeric" data-f="maxH" aria-label="時間">時間
      <input class="act" inputmode="numeric" data-f="maxM" aria-label="分">分
    </span></div>
    <label class="row"><span>確認の間隔</span><select class="act" data-set="crs.check" data-f="check">
      <option value="30">30分</option><option value="60">60分</option></select></label>
    <label class="row"><span>定期ゴミ取り</span><select class="act" data-set="crs.periodic" data-f="periodic">
      <option value="0">しない</option><option value="1">する</option></select></label>
    <label class="row"><span>事前チェック</span><select class="act" data-set="crs.pre" data-f="pre">
      <option value="0">しない</option><option value="1">する</option></select></label>
    <label class="row"><span>事後チェック</span><select class="act" data-set="crs.post" data-f="post">
      <option value="0">しない</option><option value="1">する</option></select></label>
    <label class="row"><span>個体の番号</span><input class="act" inputmode="numeric" data-f="unit" aria-label="個体の番号"></label>
    <div class="bottom">
      <button class="btn go act" data-act="start">開始</button>
      <button class="btn sub" data-act="back">戻る</button>
    </div>`;
}

function motorsHtml(cmd = 'mot.type') {
  const list = st.config?.motors ?? [];
  const rows = list.map((name, k) => `<button class="row act" data-cmd="${cmd}" data-arg="${k}" data-motor="${k}"><span>${esc(name)}</span><span></span></button>`).join('');
  return `<span class="state">機種</span>${rows || '<p class="note">機種の一覧を待っています…</p>'}
    <div class="bottom"><button class="btn sub" data-act="back">戻る</button></div>`;
}

// ===== 値の書き換え =====
function setK(k, text) {
  for (const el of view.querySelectorAll(`[data-k="${k}"]`)) el.textContent = text;
}

// 1 分ごとの回転数(慣らし電圧)。目標は 3.0V の確認の値なので同じ軸には描かない
function chartSvg(rpm) {
  const vals = rpm.filter((v) => v > 0);
  if (!vals.length) return '<svg viewBox="0 0 300 100"><text x="150" y="55" fill="#a9aab0" font-size="12" text-anchor="middle">1分ごとの回転数がここに出ます</text></svg>';
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 200) { const mid = (hi + lo) / 2; hi = mid + 100; lo = mid - 100; }
  const n = Math.max(rpm.length - 1, 1);
  const y = (v) => (92 - ((v - lo) / (hi - lo)) * 84).toFixed(1);
  const pts = rpm.map((v, k) => (v > 0 ? `${((k / n) * 296 + 2).toFixed(1)},${y(v)}` : null)).filter(Boolean).join(' ');
  const label = (v, yy) => `<text x="4" y="${yy}" fill="#a9aab0" font-size="10">${Math.round(v).toLocaleString('ja-JP')}</text>`;
  return `<svg viewBox="0 0 300 100" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#7fe3a3" stroke-width="2" vector-effect="non-scaling-stroke"/>${label(hi, 11)}${label(lo, 97)}</svg>`;
}

function crsSummary(c) {
  if (!c) return '';
  const prog = c.mode > 0 ? (c.progs?.find((p) => p.mode === c.mode)?.name ?? 'プログラム') : 'おまかせ';
  const tgt = c.tgt_manual ? `${num(c.tgt_rpm)}rpm` : `自動 ${num(c.auto_rpm)}rpm`;
  return `${prog}・${tgt}`;
}

// 入力中の欄は書き換えない
function setField(f, value) {
  const el = view.querySelector(`[data-f="${f}"]`);
  if (!el || el === document.activeElement) return;
  el.value = String(value);
}

function fillCrsSetup() {
  const c = st.config, s = st.status;
  if (!c) return;
  const modeSel = view.querySelector('[data-f="mode"]');
  if (modeSel && modeSel !== document.activeElement) {
    const opts = [`<option value="0">おまかせ</option>`].concat((c.progs ?? []).map((p) => `<option value="${p.mode}">${esc(p.name)}</option>`));
    const html = opts.join('');
    if (modeSel.dataset.html !== html) { modeSel.innerHTML = html; modeSel.dataset.html = html; }
    modeSel.value = String(c.mode);
  }
  setField('tgtKind', c.tgt_manual ? 'manual' : 'auto');
  const rpmEl = view.querySelector('[data-f="tgtRpm"]');
  if (rpmEl && rpmEl !== document.activeElement) {
    rpmEl.value = String(c.tgt_manual ? c.tgt_rpm : Math.round(c.auto_rpm || 0));
    rpmEl.disabled = !c.tgt_manual;
  }
  setField('v', (c.v10 / 10).toFixed(1));
  setField('maxH', Math.floor(c.max_min / 60));
  setField('maxM', c.max_min % 60);
  setField('check', c.check_min);
  setField('periodic', c.periodic);
  setField('pre', c.pre);
  setField('post', c.post);
  const unitEl = view.querySelector('[data-f="unit"]');
  if (unitEl && !unitEl.value && s?.next_unit) unitEl.value = String(s.next_unit);
}

function render() {
  const scr = screenFor(st);
  if (scr !== localFor) { local = null; localFor = scr; }
  const key = local ? `${scr}:${local}` : scr;
  if (key !== shown) {
    shown = key;
    view.innerHTML = SCREENS[scr]();
    bindLongPresses(view);
  }
  const s = st.status;
  view.classList.toggle('off', !st.connected);

  // 上の帯
  const banner = $('banner');
  if (!st.versionOk) {
    banner.hidden = false; banner.className = 'banner bad';
    banner.textContent = '本体のプログラムとページの版が違います。ページを読み込み直してください。';
  } else if (st.stale) {
    banner.hidden = false; banner.className = 'banner';
    banner.textContent = '切断中: 最後の値を表示しています';
  } else {
    banner.hidden = true;
  }
  if (st.connected) setConn('on', '接続中');
  else if (!device && !DEMO) setConn('', '未接続');

  if (!s) return;
  setK('label', s.label || '');
  setK('v', num(s.v, 3));
  setK('i', num(s.i, 2));
  // 本体 = PPS 自身の温度、電池 = NCIR Unit(読めないときは —)
  setK('temp', `${num(s.temp, 0)} / ${typeof s.btemp === 'number' ? num(s.btemp, 1) : '—'}`);
  setK('mah', num(s.mah));
  setK('preset', s.fin ? `仕上げ40℃(${s.fin}本)` : s.wake ? '電池起こし(4本)' : (s.cell ? '満充電(1本)' : (s.full ? '満充電' : `${num(s.preset, 2)} V`)));
  // 満充電(1本): 番号と内部抵抗、結果では相性のよい相手
  if (s.fin && s.phase === PHASE.BAT_RUN) {
    // 仕上げ 40℃: 番号・今の電流・止めたあとの予想・始めの温度(2本はセンサー側も)
    setK('cellInfo', `${finTitle(s)}  ${finRunText(s)}` + (s.fin === 2 ? `  センサー側 ${s.fin_sn ? `No.${s.fin_sn}` : 'どちらでも'}` : ''));
  } else if (s.fin && s.phase === PHASE.BAT_RESULT) {
    setK('cellInfo', `${finTitle(s)}  ${finReasonText(s.fin_rs)}  温度 ${num(s.fin_t0, 1)} → ${num(s.fin_t1, 1)}  最高 ${num(s.fin_max, 1)}℃`
      + (s.fin === 2 ? `  センサー側 ${s.fin_sn ? `No.${s.fin_sn}` : 'どちらでも'}` : ''));
  } else if (s.wake && s.wk_s) {
    // 電池起こし: 今のクール・段・その段の量
    setK('cellInfo', `${s.wk_c === 6 ? '仕上げ(2本)' : `クール${s.wk_c} 段${s.wk_s}/5`}  ${num(s.wk_a, 1)}A  ${num(s.wk_got)} / ${num(s.wk_tgt)} mAh${s.wk_rest ? '(ピークが出たので休み中)' : ''}`);
  } else if (s.wake && s.phase === PHASE.BAT_RESULT) {
    setK('cellInfo', s.wk_c === 6 ? '電池起こし 仕上げの結果。もう 1組も 2本をつないで「仕上げ」'
      : `電池起こし クール${s.wk_c} の結果。放電器で 0.9V×4 まで放電・並べかえてから、つなぎ直して次のクールへ`);
  } else if (s.cell && s.cell_no) {
    setK('cellInfo', `No.${s.cell_no}` + (typeof s.cell_ir === 'number' ? `  内部抵抗 ${num(s.cell_ir, 1)} mΩ` : '')
      + (typeof s.cell_ir === 'number' && typeof s.cell_temp === 'number' ? `(${num(s.cell_temp, 1)} ℃)` : ''));
  } else if (s.cell && s.cell_no === 0 && (s.phase === PHASE.BAT_RUN || s.phase === PHASE.BAT_RESULT)) {
    setK('cellInfo', '番号なし(測らず・記録せず)');
  } else {
    setK('cellInfo', '');
  }
  setK('partner', s.fin ? (s.phase === PHASE.BAT_RESULT ? finJudge(s).text : '')
    : s.cell && s.cell_del ? 'この記録は消しました'
    : (s.cell && s.cell_sus ? `接触の疑い(${susText(s.cell_sus)})。入れ直して番号を入れ、「測るだけ」で測り直してください(この回は比べません)`
    : (s.cell && s.partner ? `相性のよい相手 No.${s.partner}(差 ${num(s.partner_d, 0)} mΩ)` : '')));
  // 満充電: 最大・下がりと止める条件(本体の画面と同じ値。満充電の充電中だけ届く)
  const fcOn = typeof s.fc_vmax === 'number' && s.fc_vmax > 0;
  const hasPeak = fcOn && typeof s.fc_peak === 'number' && s.fc_peak > 0;
  setK('fcPeak', hasPeak ? num(s.fc_peak, 3) : '—');
  setK('fcDrop', hasPeak ? `−${num(s.fc_drop, 1)}` : '—');
  setK('fcStop', !fcOn ? '' : (hasPeak ? '' : 'ピークを見ています。') + `−${num(s.fc_dmv, 0)} mV か ${num(s.fc_vmax, 2)} V で止めます`);
  for (const el of view.querySelectorAll('[data-k="fcBox"],[data-k="fcStop"]')) el.hidden = !fcOn;   // 通常の充電では場所を取らない
  // 結果画面: 直前の記録を直せるとき(本体が cell_k と cell_dt を送る)
  const editBox = view.querySelector('[data-k="cellEditBox"]');
  if (editBox) {
    editBox.hidden = !(s.cell && s.cell_dt);
    const f = view.querySelector('[data-f="resNo"]');
    if (f && document.activeElement !== f && !resNoEdited && s.cell_no) f.value = String(s.cell_no);
  }
  setK('error', s.error || 'エラー');
  setK('prompt', s.prompt || '本体の案内を見てください');
  setK('rpm', num(s.rpm));
  setK('target', num(s.target));
  setK('checks', s.checks_max ? `${s.checks} / ${s.checks_max}` : String(s.checks ?? 0));
  setK('elapsed', s.max_s ? `${mmss(s.elapsed_s)} / ${hm(Math.round(s.max_s / 60))}` : mmss(s.elapsed_s));

  if (scr === 'batWakeNo') {
    for (const el of view.querySelectorAll('[data-wakec]')) el.classList.toggle('on', +el.dataset.wakec === s.wk_c);
    setK('wakeNext', s.wk_c ? `本体の次のクール: ${s.wk_c === 6 ? '仕上げ' : s.wk_c}` : '');
  }
  if (scr === 'batSetup') {
    for (const el of view.querySelectorAll('[data-preset]')) {
      // 満充電を選んでいる間は電圧の段は光らせない(preset は直前の段のまま送られてくる)
      el.classList.toggle('on', !s.full && !s.cell && !s.wake && !s.fin && Math.abs(PRESETS[+el.dataset.preset] - s.preset) < 0.01);
    }
    const fullChip = view.querySelector('[data-full]');
    if (fullChip) fullChip.classList.toggle('on', !!s.full);
    const cellChip = view.querySelector('[data-cell]');
    if (cellChip) cellChip.classList.toggle('on', !!s.cell && !s.fin);   // 仕上げ(1本)も本体では 1本の扱い
    const cellNote = view.querySelector('[data-k="cellNote"]');
    if (cellNote) cellNote.hidden = !s.cell || !!s.fin;
    for (const el of view.querySelectorAll('[data-fin]')) el.classList.toggle('on', s.fin === +el.dataset.fin);
    for (const k of [1, 2]) { const n = view.querySelector(`[data-k="finNote${k}"]`); if (n) n.hidden = s.fin !== k; }
    const wakeChip = view.querySelector('[data-wake]');
    if (wakeChip) wakeChip.classList.toggle('on', !!s.wake);
    const wakeNote = view.querySelector('[data-k="wakeNote"]');
    if (wakeNote) wakeNote.hidden = !s.wake;
    const packNote = view.querySelector('[data-k="packNote"]');
    if (packNote) packNote.hidden = !(s.full && !s.cell);   // 本体の待機画面と同じ警告
    const box = view.querySelector('[data-k="countdownBox"]');
    if (box) box.hidden = s.phase !== PHASE.BAT_COUNTDOWN;   // 記録・ペアの画面では無い
    setK('countdown', `あと ${s.detect_s} 秒で充電を始めます`);
    const cb = view.querySelector('[data-k="cellsBody"]');
    if (cb) cb.innerHTML = cellsBodyHtml();   // 記録は少しずつ届くので毎回書き直す
    const rb = view.querySelector('[data-k="cellRecsBody"]');
    if (rb) {   // 番号の欄を書いている途中で消さないよう、中身が変わったときだけ書き直す
      const html = cellRecsBodyHtml();
      if (html !== rb.dataset.html) { rb.innerHTML = html; rb.dataset.html = html; }
    }
  }
  if (scr === 'batCellNo') {
    // 仕上げ(1本)も同じ番号入力。測るだけは出さず、温度の見込みを出す
    setK('cellSay', s.fin ? '仕上げ40℃  電池の番号を入れてください' : '電池の番号を入れてください');
    const fc = view.querySelector('[data-k="finFc"]');
    if (fc) { fc.hidden = !s.fin; fc.textContent = s.fin ? finForecastText(s) : ''; fc.classList.toggle('warn', !!s.fin && (finShort(s) || typeof s.btemp !== 'number')); }
    const mb = view.querySelector('[data-k="cellMeasBtn"]');
    if (mb) mb.hidden = !!s.fin;
    setK('cellGoBtn', s.fin ? '決定して仕上げ' : '決定して充電');
    const f = view.querySelector('[data-f="cellNo"]');
    // 本体の A/C で番号を動かしたら欄もついていく(スマホで書きかえたら、その番号を使う)
    if (f && !cellNoEdited && document.activeElement !== f) f.value = s.cell_no ? String(s.cell_no) : '';   // 0 = 番号なし(欄は空で「なし」)
  } else {
    cellNoEdited = false;
  }
  if (scr === 'batFinNo') {
    setK('finSay', s.fin_ms ? `No.${s.cell_no} + No.${s.fin_m} でいい?` : '1本目の番号を入れてください');
    const box = view.querySelector('[data-k="finMateBox"]');
    if (box) box.hidden = !s.fin_ms;
    setK('finSensor', s.fin_ms ? finSensorText(s) : '');
    const se = view.querySelector('[data-k="finSensor"]');
    if (se) se.classList.toggle('warn', !!s.fin_ms && !s.fin_sn);
    const fc = view.querySelector('[data-k="finFc"]');
    if (fc) { fc.textContent = finForecastText(s); fc.classList.toggle('warn', finShort(s) || typeof s.btemp !== 'number'); }
    const go = view.querySelector('[data-k="finGoBtn"]');
    if (go) go.disabled = !s.fin_ms;
    // 本体の A/C で番号を動かしたら欄もついていく(スマホで書きかえたら、その番号を使う)
    const fn = view.querySelector('[data-f="finNo"]');
    if (fn && !finNoEdited && document.activeElement !== fn) fn.value = s.cell_no ? String(s.cell_no) : '';
    const fm = view.querySelector('[data-f="finMate"]');
    if (fm && !finMateEdited && document.activeElement !== fm) fm.value = s.fin_m ? String(s.fin_m) : '';
  } else {
    finNoEdited = false; finMateEdited = false;
  }
  if (scr !== 'batResult') resNoEdited = false;
  setK('live', num(s.live));
  setK('mv', num(s.v, 2));
  if (scr === 'motBusy') {
    view.querySelector('[data-k="liveBox"]').hidden = !(typeof s.live === 'number');
    const running = s.phase === PHASE.MOT_RUN;
    view.querySelector('[data-k="busyStop"]').hidden = !running;
    setK('busyNote', running ? '止めることだけできます。' : '本体の操作が終わるまで、スマホからは操作できません。');
  }
  if (scr === 'run') {
    view.querySelector('[data-k="chart"]').innerHTML = chartSvg(st.history.rpm);
  }
  const chk = view.querySelector('[data-k="chkList"]');
  if (chk) {
    const html = checksRows(st.checks.rpm);
    if (chk.dataset.html !== html) { chk.dataset.html = html; chk.innerHTML = html; }   // 0.25 秒ごとに作り直さない
  }
  renderStage2(scr, s);
  if (scr === 'speed' || scr === 'speedBusy') renderSpeed(scr, s);
  if (scr === 'motMenu') {
    const c = st.config;
    setK('crsSummary', crsSummary(c));
    setK('motorName', c?.motors?.[c.motor] ?? '');
    setK('labKeyState', labKey() ? '入力済み' : '未入力');
    if (local === 'crs') fillCrsSetup();
    if (local === 'motors') {
      for (const el of view.querySelectorAll('[data-motor]')) {
        el.lastElementChild.textContent = +el.dataset.motor === c?.motor ? '使用中' : '';
      }
    }
  }
}
let wasConnected = false;
store.onChange = () => {
  if (st.connected !== wasConnected) { wasConnected = st.connected; delFetchedFor = ''; refSentFor = {}; batSweptConn = false; batNeedCurve = []; batCurveTried = new Set(); batPrevPhase = -1; }   // つなぎ直したら受け取り直す
  render();
  const ev = chargeEvent(chargeWatch, st.status);
  if (ev) fireNotice(ev);
  updateWakeLock();
  labUploadIfRequested(st.status);
  syncDeleted(st.status);
  batLabCheck(st.status);
};

// スピードマネージャーの値。速度はページで計算する(本体の画面と同じ式)
function speedBand(s) {
  const motor = st.config?.motors?.[s.smot] ?? '';
  return `${num(s.tire / 10, 1)}mm ・ ${num(s.gear / 10, 1)}:1 ・ ${motor}`;
}
function renderSpeed(scr, s) {
  setK('spdBand', speedBand(s));
  if (scr !== 'speed') return;
  if (local === 'motors') {
    for (const el of view.querySelectorAll('[data-motor]')) el.lastElementChild.textContent = +el.dataset.motor === s.smot ? '使用中' : '';
    return;
  }
  const kmh = speedKmh(s.live, s.gear, s.tire);
  const kmhMax = speedKmh(s.smax, s.gear, s.tire);
  setK('kmh', kmh === null ? '---' : num(kmh, 1));
  setK('live', typeof s.live === 'number' ? num(s.live) : '---');
  setK('kmhMax', kmhMax === null ? '---' : num(kmhMax, 1));
  setK('smax', typeof s.smax === 'number' ? num(s.smax) : '---');
  setK('spdMotor', st.config?.motors?.[s.smot] ?? '');
  setField('spdTire', (s.tire / 10).toFixed(1));
  for (const el of view.querySelectorAll('[data-gear]')) el.classList.toggle('on', +el.dataset.gear === s.gi);
}

function bindLongPresses(root) {
  for (const el of root.querySelectorAll('[data-long]')) bindLongPress(el, () => send(el.dataset.long));
}

// 段階2 の画面の値
function renderStage2(scr, s) {
  if (scr === 'batSetup') {
    setK('buz', s.buz ? 'ON' : 'OFF');
    setK('race', s.race ? 'ON' : 'OFF');
    setK('notify', notifyLabel());
  }
  if (scr === 'batRun') view.querySelector('[data-k="bdoneBox"]').hidden = !s.bdone;
  if (scr === 'batResult') {
    // 満充電(1本): 2分たつまで外さない(本体の結果画面と同じ残り時間)。その間は「閉じる」を長押しにする
    const left = restLeft(s);
    setK('resTitle', left !== null ? 'まだ外さないで'
      : s.rest_end === 1 ? '測定が終わりました。外してOK'
      : s.rest_end === 2 ? '2分たつ前に外しました' : '充電が終わりました');
    if (left !== null) setK('restLeft', mmss(left));
    view.querySelector('[data-k="restBox"]').hidden = left === null;
    view.querySelector('[data-k="restQuit"]').hidden = left === null;
    view.querySelector('[data-k="resClose"]').hidden = left !== null;
  }
  if (scr === 'run') {
    const b = view.querySelector('[data-k="skipBtn"]');
    b.hidden = !s.skip;
    b.textContent = s.label === '冷却中' ? '冷却を飛ばす' : '休憩を飛ばす(モーターが回ります)';
  }
  if (scr === 'manual') {
    view.querySelector('.state')?.classList.toggle('run', s.run === 2);
    setK('manNote', s.run === 1 ? 'モーターをつないだのを検出しました(まもなく回ります)'
      : s.run === 0 ? '「開始」を押すと、下の電圧で回ります' : '今の回転数(本体の画面と同じ)');
    setK('kv', typeof s.live === 'number' && s.v > 0.1 ? num(s.live / s.v) : '—');
    setField('manV', (s.mset / 10).toFixed(1));
    const box = view.querySelector('[data-k="manBtns"]');
    if (box.dataset.run !== String(s.run)) { box.dataset.run = String(s.run); box.innerHTML = manButtons(s.run); bindLongPresses(box); }
  }
  const rows = st.units.rows;
  if (local === 'list' || (scr === 'selList' && !local)) setHtml('unitList', unitListHtml(rows, null));
  if (local?.startsWith('d:')) {
    const r = unitRow(+local.slice(2));
    setHtml('unitDetail', r ? unitDetailHtml(r) : '<p class="note">この個体の記録がありません</p>');
  }
  if (scr === 'selResult') {
    setHtml('selRes', measResultHtml(s));
    // 詳細は本体が結果のときに 1 回送ってくる。途中からつないだなどで無ければ頼む(3 秒に 1 回まで)
    const d = st.measDetail && st.measDetail.no === s.sel_no ? st.measDetail : null;
    setHtml('selDet', measDetailHtml(d));
    if (!d && !st.stale && st.connected && Date.now() - detailAskedAt > 3000) { detailAskedAt = Date.now(); send('sel.detail'); }
    view.querySelector('[data-k="ownerBox"]').hidden = !!s.msaved;   // 保存したあとは変えられない
    // ボタン: 保存前 = 保存 / 終了。保存後 = (再送) / 次を測る / 終了
    const btns = view.querySelector('[data-k="selBtns"]');
    const sig = `${s.msaved}:${s.mup}:${labKey() ? 1 : 0}`;
    if (btns.dataset.sig !== sig) {
      btns.dataset.sig = sig;
      btns.innerHTML = !s.msaved
        ? `<button class="btn go act" data-act="selSave">保存(モーターラボに登録)</button>
           <button class="btn sub act" data-act="selEnd">終了(保存しない)</button>`
        : `${s.mup === 7 || s.mup === 4 ? '<button class="btn sub act" data-act="labKey">送信キーを入れる</button>' : ''}
           ${canResend(s) ? '<button class="btn go act" data-act="selSave">モーターラボに再送</button>' : ''}
           <div class="pair">
             <button class="btn go act" data-cmd="sel.input">次を測る</button>
             <button class="btn sub act" data-cmd="sel.end">終了</button>
           </div>`;
    }
  }
  if (scr === 'selInput' || scr === 'selResult') {
    // 所有者の欄: 本体が持っている名前を入れておく(打っている途中は書き換えない)
    const o = view.querySelector('[data-f="owner"]');
    if (o && o !== document.activeElement && o.value !== (s.owner || '')) o.value = s.owner || '';
  }
  if (scr === 'selInput') {
    const f = view.querySelector('[data-f="selNo"]');
    if (f && !f.value && s.next_unit) f.value = String(s.next_unit);
    const no = parseInt(f?.value, 10);
    setK('selNoNote', !(no >= 1 && no <= 999) ? '番号は 1〜999' : '');
  }
}

// ===== 押したとき =====
view.addEventListener('click', async (e) => {
  const el = e.target.closest('button');
  if (!el || el.disabled) return;
  if (el.dataset.unit) { local = `d:${el.dataset.unit}`; render(); return; }
  if (el.dataset.cellno) {
    st.cellRecs.complete = false; st.cellRecs.rows = [];
    local = `cr:${el.dataset.cellno}`; send('bat.cellrecs', +el.dataset.cellno); render(); return;
  }
  if (el.dataset.cmd) {
    send(el.dataset.cmd, el.dataset.arg === undefined ? undefined : Number(el.dataset.arg));
    if (el.dataset.cmd === 'mot.type' || el.dataset.cmd === 'spd.motor') { local = null; render(); }
    return;
  }
  const s = st.status;
  switch (el.dataset.act) {
    case 'connect': connectTap(); break;
    case 'crs': local = 'crs'; render(); break;
    case 'list': local = 'list'; render(); break;
    case 'cells': local = 'cells'; send('bat.cells'); render(); break;
    case 'recsReload': if (local && local.startsWith('cr:')) send('bat.cellrecs', +local.slice(3)); break;
    case 'recRenum': {
      const no = parseInt(view.querySelector(`[data-renum="${el.dataset.k}"]`)?.value, 10);
      if (!(no >= 1 && no <= 99)) { toast('電池の番号は 1〜99 で入れてください'); return; }
      const cur = local && local.startsWith('cr:') ? +local.slice(3) : 0;
      if (no === cur) { toast('同じ番号です'); return; }
      if (await ask(`${shortDt(el.dataset.dt)} の記録を No.${no} に変えますか?`, '変える'))
        cellEditSend('cell.renum', `${el.dataset.k}|${el.dataset.dt}|${no}`, `No.${no} に変えました`, cur);
      break;
    }
    case 'recDel': {
      const cur = local && local.startsWith('cr:') ? +local.slice(3) : 0;
      if (await ask(`${shortDt(el.dataset.dt)} の記録を消しますか?\n消した記録は元に戻せません。`, '消す'))
        cellEditSend('cell.del', `${el.dataset.k}|${el.dataset.dt}`, '記録を消しました', cur);
      break;
    }
    case 'resRenum': {
      const no = parseInt(view.querySelector('[data-f="resNo"]')?.value, 10);
      if (!(no >= 1 && no <= 99)) { toast('電池の番号は 1〜99 で入れてください'); return; }
      if (!s?.cell_dt) return;
      if (no === s.cell_no) { toast('同じ番号です'); return; }
      resNoEdited = false;
      cellEditSend('cell.renum', `${s.cell_k}|${s.cell_dt}|${no}`, `No.${no} に直しました`, 0);
      break;
    }
    case 'resDel':
      if (!s?.cell_dt) return;
      if (await ask(`No.${s.cell_no} のこの記録を消しますか?\n消した記録は元に戻せません。`, '消す'))
        cellEditSend('cell.del', `${s.cell_k}|${s.cell_dt}`, '記録を消しました', 0);
      break;
    case 'cellGo': {
      const raw = (view.querySelector('[data-f="cellNo"]')?.value || '').trim();
      if (raw === '' && s?.cell_no === 0) { send('bat.cellno', 0); break; }   // 本体で「なし」にしてある
      const no = parseInt(raw, 10);
      if (!(no >= 1 && no <= 99)) { toast('電池の番号は 1〜99 で入れてください'); return; }
      send('bat.cellno', no);
      break;
    }
    case 'finFirst': {   // 仕上げ(2本): 1本目を決めて、本体に相手とセンサー側を出してもらう
      const no = parseInt((view.querySelector('[data-f="finNo"]')?.value || '').trim(), 10);
      if (!(no >= 1 && no <= 99)) { toast('電池の番号は 1〜99 で入れてください'); return; }
      finNoEdited = false; finMateEdited = false;
      send('bat.finno', no);
      break;
    }
    case 'finMate': {
      const no = parseInt((view.querySelector('[data-f="finMate"]')?.value || '').trim(), 10);
      if (!(no >= 1 && no <= 99)) { toast('電池の番号は 1〜99 で入れてください'); return; }
      if (no === s?.cell_no) { toast('1本目と同じ番号は選べません'); return; }
      finMateEdited = false;
      send('bat.finmate', no);
      break;
    }
    case 'finGo':
      if (!s?.fin_ms) { toast('先に「相手を出す」を押してください'); return; }
      send('bat.fingo', undefined, false, null, (res) => toast(res === 'busy'
        ? '始められませんでした(温度センサーが電池を読めているか確かめてください)' : (REJECT_TEXT[res] || '始められませんでした')));
      break;
    case 'cellGoNone': send('bat.cellno', 0); break;   // 0 = 番号なし: 内部抵抗を測らず、記録もしない
    case 'cellMeas': {   // 充電せず内部抵抗だけ測る(本体の決定長押しと同じ)。満充電の直後(30分以内)でなければ比べない
      const no = parseInt((view.querySelector('[data-f="cellNo"]')?.value || '').trim(), 10) || s?.cell_no;
      if (!(no >= 1 && no <= 99)) { toast('電池の番号は 1〜99 で入れてください'); return; }
      send('bat.cellmeas', no);
      break;
    }
    case 'buz': send('bat.buzzer', s?.buz ? 0 : 1); break;
    case 'race': send('bat.race', s?.race ? 0 : 1); break;
    case 'notify': toggleNotify(); break;
    case 'skip':
      if (s?.label === '冷却中') { if (await ask('冷却を飛ばしますか?\n本体の案内が出たら、それに従ってください。', '飛ばす')) send('skip'); }
      else if (await ask('休憩を飛ばして次のステップへ進みますか?\nモーターが回ることがあります。', '飛ばす')) send('skip');
      break;
    case 'manV': {
      const v = Math.round(parseFloat(view.querySelector('[data-f="manV"]').value) * 10);
      if (!(v >= 5 && v <= 30)) { toast('電圧は 0.5〜3.0V で入れてください'); return; }
      send('man.v', v);
      break;
    }
    case 'spdTire': {
      const v = Math.round(parseFloat(view.querySelector('[data-f="spdTire"]').value) * 10);
      if (!(v >= TIRE_X10_MIN && v <= TIRE_X10_MAX)) { toast('タイヤ径は 22.0〜31.0mm で入れてください'); return; }
      send('spd.tire', v);
      break;
    }
    case 'spdClr':
      if (await ask('最高値を消しますか?', '消す')) send('spd.clr');
      break;
    case 'manStart':
      if (await ask(`${num((s?.mset ?? 0) / 10, 1)}V でモーターを回します。`, '回す')) send('man.start');
      break;
    case 'selStart': {
      const no = parseInt(view.querySelector('[data-f="selNo"]').value, 10);
      if (!(no >= 1 && no <= 999)) { toast('個体の番号は 1〜999 で入れてください'); return; }
      const owner = s?.owner || '';
      if (await ask(`${no} 番(所有者: ${owner || '未入力'})を測ります。\nセレクターを付けて負荷L(2.3V・2.8V 各 10 秒)→ 負荷H に切り替えて 10 秒 → 外して無負荷 10 秒。本体の案内に従ってください。`, '測る')) {
        send('sel.start', no);
      }
      break;
    }
    case 'selSave':
      if (!s?.owner && !(await ask('所有者が入っていません。このまま保存しますか?\n(モーターラボで後から直せます)', '保存する'))) return;
      send('sel.save');
      break;
    case 'labKey': editLabKey(); break;
    case 'selEnd':
      if (await ask('保存しないで終わりますか?\nこの計測は残りません。', '終了')) send('sel.end');
      break;
    case 'motors': local = 'motors'; render(); break;
    case 'back': local = null; render(); break;
    case 'next':
      if (await ask(`${s?.prompt || '本体の案内'}\n\nできていますか? 進めるとモーターが回ります。`)) send('next');
      break;
    case 'retry':
      if (await ask('もう一度測ります。モーターが回ります。')) send('retry');
      break;
    case 'start': {
      const no = parseInt(view.querySelector('[data-f="unit"]').value, 10);
      if (!(no >= 1 && no <= 999)) { toast('個体の番号は 1〜999 で入れてください'); return; }
      if (await ask(`No.${no} の慣らしを始めますか?\n本体に「セレクターを外してください」と出たら、外してから「次へ」を押します。`, '始める')) {
        send('crs.start', no);
      }
      break;
    }
  }
});

// 番号の欄は、1文字でも触ったら本体の番号で上書きしない(消した数字が復活しないように)。
// change は欄を離れるまで来ないので、input の時点で「書きかえた」ことにする
view.addEventListener('input', (e) => {
  const f = e.target.dataset && e.target.dataset.f;
  if (f === 'cellNo') cellNoEdited = true;
  else if (f === 'finNo') finNoEdited = true;
  else if (f === 'finMate') finMateEdited = true;
  else if (f === 'resNo') resNoEdited = true;
});

// 設定の欄: 決めたとき(change)に送る。値の範囲は本体が見る
view.addEventListener('change', (e) => {
  const el = e.target;
  const f = el.dataset.f;
  if (!f) return;
  if (f === 'cellNo') { cellNoEdited = true; return; }
  if (f === 'finNo') { finNoEdited = true; return; }
  if (f === 'finMate') { finMateEdited = true; return; }
  if (f === 'resNo') { resNoEdited = true; return; }
  if (f === 'selNo' || f === 'manV' || f === 'spdTire') { render(); return; }   // 送るのはボタンを押したとき
  if (f === 'owner') {
    const name = el.value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (!textArgOk(name)) { toast('所有者の名前が長すぎます(日本語でおよそ 15 文字まで)'); return; }
    rememberOwner(name);
    send('sel.owner', name);
    return;
  }
  const int = (v) => parseInt(v, 10);
  switch (f) {
    case 'mode': case 'check': case 'periodic': case 'pre': case 'post':
      send(el.dataset.set, int(el.value));
      break;
    case 'tgtKind': {
      const rpmEl = view.querySelector('[data-f="tgtRpm"]');
      if (el.value === 'auto') send('crs.target', 0);
      else { rpmEl.disabled = false; rpmEl.focus(); }
      break;
    }
    case 'tgtRpm': {
      const v = int(el.value);
      if (Number.isInteger(v)) send('crs.target', v);
      break;
    }
    case 'v': {
      const v = Math.round(parseFloat(el.value) * 10);
      if (Number.isInteger(v)) send('crs.v10', v);
      break;
    }
    case 'maxH': case 'maxM': {
      const h = int(view.querySelector('[data-f="maxH"]').value) || 0;
      const m = int(view.querySelector('[data-f="maxM"]').value) || 0;
      send('crs.max', h * 60 + m);
      break;
    }
  }
});

// ===== 見本(?demo=1): Bluetooth を使わずに全部の画面を出す =====
const demo = {
  phase: 0,
  spd: { tire: 235, gi: 0, smot: 2, smax: 36210 },
  meas: { owner: 'かえで', saved: 0, up: 0, req: 0 },
  cell: 0,   // 見本で満充電(1本)を選んでいるか
  fin: 0, fms: 0, fm: 14, fno: 13,   // 見本で仕上げ(1本 / 2本)を選んでいるか・2本の相手の確認・相手
  status(phase) {
    const base = { t: 's', phase, label: '', prompt: '', v: 0, i: 0, temp: 28.5, btemp: 24.3, cell_temp: null, target: 0, elapsed_s: 0, max_s: 0, rpm: null, live: null,
      checks: 0, checks_max: 0, mah: 0, preset: 2.8, detect_s: 0, error: '', next_unit: 12,
      run: 0, mset: 30, skip: 0, sel_no: 0, note: '', buz: 1, race: 0, bdone: 0, full: 0,
      cell: demo.cell, cell_no: 7, fin: (phase === 1 || phase === 2) ? demo.fin : 0, fin_tg: demo.fin === 2 ? 39.5 : 40, cell_ir: null, partner: 0, partner_d: null,
      tire: demo.spd.tire, gear: GEARS_X10[demo.spd.gi], gi: demo.spd.gi, smot: demo.spd.smot, smax: demo.spd.smax,
      mload: null, ml: null, mh: null, mrank: 0, mtotal: 0, msaved: 0, mup: 0, owner: demo.meas.owner };
    const set = {
      0: {}, 1: { label: 'READY', v: 2.41 }, 2: { label: 'READY', v: 2.41, detect_s: 3 },
      3: { label: 'CHARGE', v: 2.63, i: 1.24, mah: 312, elapsed_s: 754 }, 4: { label: 'RESULT', mah: 690, elapsed_s: 1830 },
      5: { label: 'ERROR', error: 'OVER TEMP' }, 6: { label: 'ハイパーダッシュ3' }, 7: { label: '計測', live: 30480 },
      8: { label: '手動運転', rpm: 21000, live: 21030 }, 9: { label: 'コース1/3 診断(前)', prompt: 'セレクターを外してください' },
      10: { label: '慣らし', rpm: 15980, live: 16020, target: 36000, elapsed_s: 4321, max_s: 21600, checks: 1, checks_max: 6, v: 1.5, i: 0.63 },
      11: { label: '測れませんでした' }, 12: { label: '結果', rpm: 36210, target: 36000, elapsed_s: 14400, max_s: 21600, checks: 4, checks_max: 6 },
      13: { label: '手動運転', run: 0, v: 0.02 }, 14: { label: '手動運転 回転中', run: 2, live: 32480, v: 2.98, i: 1.12, elapsed_s: 222 },
      15: { label: '計測　番号入力', next_unit: 13 }, 16: { label: '計測 No.13', prompt: 'セレクターを付けて負荷Lにしてください', live: 28910, sel_no: 13 },
      17: { label: '計測 No.13', live: 28880, sel_no: 13 }, 18: { label: '計測 No.13 測れませんでした', sel_no: 13 },
      19: { label: '計測　結果', sel_no: 13, mload: 15820, ml: 16340, mh: 15300, mrank: 3, mtotal: 12, mscore: 80, mbrank: 1, mref: 1, msaved: demo.meas.saved, mup: demo.meas.up,
        mreq2: demo.meas.up === 3 ? demo.meas.req : 0, mkey: 'single__ハイパーダッシュ', mdate: '2026-11-10' },
      20: { label: '計測　一覧' },
      21: { phase: 14, label: '手動運転 一時停止', run: 3, live: 32100, v: 0, elapsed_s: 240 },
      22: { phase: 10, label: '冷却中', skip: 1, target: 36000 },
      23: { phase: 3, label: 'DONE', v: 2.80, i: 0.01, mah: 690, elapsed_s: 1830, bdone: 1 },
      24: { phase: 21, label: 'スピード', live: 34870 }, 25: { phase: 22, label: '本体で設定中' },
      26: { phase: 21, label: 'スピード', live: null },
      27: { phase: 23, label: 'READY', v: 1.32, cell: 1 },
      28: { phase: 3, label: 'FULL', v: 1.62, i: 2.0, mah: 120, elapsed_s: 240, cell: 1, cell_ir: 42.5,
        fc_peak: 1.8352, fc_drop: 1.4, fc_dmv: 3, fc_vmax: 1.86 },
      29: { phase: 4, label: 'RESULT', mah: 310, elapsed_s: 560, cell: 1, cell_ir: 42.5, cell_temp: 31.2, partner: 3, partner_d: 2,
        cell_del: 0, cell_k: 12, cell_dt: '2026-11-25 19:30:12' },
      // 満充電(1本)のあと休ませている間 / 2分たった / たつ前に外した
      38: { phase: 4, label: 'RESULT', v: 1.52, mah: 96, elapsed_s: 182, cell: 1, cell_no: 1, cell_ir: 81.6, cell_temp: 16.8, rest_s: 83 },
      39: { phase: 4, label: 'RESULT', v: 1.49, mah: 96, elapsed_s: 182, cell: 1, cell_no: 1, cell_ir: 81.6, cell_temp: 16.8, rest_end: 1 },
      40: { phase: 4, label: 'RESULT', v: 0.81, mah: 96, elapsed_s: 182, cell: 1, cell_no: 1, cell_ir: 81.6, cell_temp: 16.8, rest_end: 2 },
      // 電池起こし(4本): クール選択 / 充電中
      30: { phase: 24, label: 'READY', v: 4.92, wake: 1, wk_c: 2 },
      31: { phase: 3, label: 'WAKE', v: 6.21, i: 4.0, mah: 160, elapsed_s: 140, wake: 1, wk_c: 2, wk_s: 2, wk_got: 40, wk_tgt: 100, wk_a: 4, wk_rest: 0 },
      // 仕上げ 40℃: 1本の番号 / 2本の番号・相手 / 2本の充電中 / 2本の結果 / 1本の結果 / 1本の充電中
      32: { phase: 23, label: 'READY', v: 1.462, cell: 1, cell_no: 9, btemp: 31.2, fin: 1, fin_tg: 40, fin_mx: 38.3, fin_need: 32.8 },
      33: { phase: 25, label: 'READY', v: 2.933, btemp: 32.6, cell_no: demo.fno, fin: 2, fin_ms: demo.fms, fin_m: demo.fms ? demo.fm : 0,
        fin_sn: demo.fms ? 14 : 0, fin_tg: 39.5, fin_mx: 39.9, fin_need: 32.3 },
      34: { phase: 3, label: 'FULL', v: 3.6271, i: 5.0, mah: 62, elapsed_s: 46, btemp: 37.1, cell_no: 13, fin: 2, fin_m: 14, fin_sn: 14,
        fin_a: 5.0, fin_pr: 39.3, fin_tg: 39.5, fin_hold: 1, fin_t0: 32.8, fc_peak: 3.6278, fc_drop: 2.1, fc_dmv: 6, fc_vmax: 4.12 },
      35: { phase: 4, label: 'RESULT', mah: 100, elapsed_s: 73, cell_no: 13, fin: 2, fin_m: 14, fin_sn: 14, fin_tg: 39.5,
        fin_t0: 32.8, fin_t1: 38.9, fin_max: 40.2, fin_obs: 0, fin_rs: 'PEAK' },
      36: { phase: 4, label: 'RESULT', mah: 87, elapsed_s: 70, cell: 1, cell_no: 9, fin: 1, fin_tg: 40,
        fin_t0: 33.0, fin_t1: 39.0, fin_max: 39.8, fin_obs: 0, fin_rs: 'HOT' },
      37: { phase: 3, label: 'FULL', v: 1.83, i: 4.5, mah: 30, elapsed_s: 25, btemp: 34.2, cell: 1, cell_no: 9, fin: 1,
        fin_a: 4.5, fin_pr: 38.6, fin_tg: 40, fin_hold: 0, fin_t0: 33.0, fc_peak: 1.8312, fc_drop: 0.0, fc_dmv: 3, fc_vmax: 2.05 },
    };
    return JSON.stringify({ ...base, ...set[phase] });
  },
  show(phase) {
    this.phase = phase;
    const chk = phase === 10 ? [34120, 35020] : phase === 12 ? [34120, 35020, 35680, 36210] : [];
    store.apply(JSON.stringify({ t: 'k', course: 1, rpm: chk }));
    store.apply(this.status(phase));
    if (phase === 15 || phase === 19 || phase === 20) this.units();
    if (phase === 19) this.detail();
  },
  units() {
    const rows = [
      { no: 7, bi: 1, date: '11/08', nref: 36110, nl: 37200, prev: '前回 11/01 より +1.2%', pt: 1, life: '寿命 80%', lt: 1, ba: '慣らし前 → 後 +2.4%', flags: '' },
      { no: 13, bi: 0, date: '11/09', nref: 35420, nl: 36980, prev: '前回なし', pt: 0, life: '寿命 64%', lt: 1, ba: '', flags: '？ 測り直しをすすめます(熱だれ)' },
      { no: 2, bi: 1, date: '11/05', nref: 34870, nl: 36010, prev: '前回 10/30 より -0.8%', pt: 2, life: '寿命 22%', lt: 2, ba: '', flags: '' },
    ];
    rows.forEach((r, i) => store.apply(JSON.stringify({ t: 'u', i, n: rows.length, ...r })));
  },
  cells() {
    const rows = [{ no: 1, ir: 40.2, cnt: 3, mah: 305, sl: 0.5, sln: 0 }, { no: 2, ir: 55.0, cnt: 2, mah: 290, sl: 0.5, sln: 0 },
      { no: 3, ir: 42.1, cnt: 4, mah: 312, sl: 0.5, sln: 0 }, { no: 7, ir: 42.5, cnt: 1, mah: 310, sl: 0.5, sln: 0 }];
    rows.forEach((r, i) => store.apply(JSON.stringify({ t: 'cr', i, n: rows.length, ...r })));
    store.apply(JSON.stringify({ t: 'cp', i: 0, n: 1, a: 1, b: 3, d: 1.9 }));
  },
  cellRecs(no) {
    const rows = [{ k: 12, dt: '2026-11-25 19:30:12', no, ir: 42.5, why: 'PEAK', mah: 98, tc: 31.2, ir25: 45.6 },
      { k: 9, dt: '2026-11-25 08:10:00', no, ir: 61.5, why: 'PEAK', mah: 80, tc: 29.0, ir25: 63.5, jm: 260, nz: 2, sus: 5 },
      { k: 7, dt: '2026-11-24 21:05:40', no, ir: 44.1, why: 'FLAT', mah: 60 },
      { k: 2, dt: '2026-11-24 12:10:03', no, ir: null, why: 'VMAX', mah: 18 }];
    rows.forEach((r, i) => store.apply(JSON.stringify({ t: 'ce', i, n: rows.length, ...r })));
  },
  // 充電の形(見本): 1本目は 120点を 3行で、2本目はログが無い
  cellCurve(dt) {
    if (demo.curveN++ % 2 === 1) { store.apply(JSON.stringify({ t: 'cc', d: dt, end: 1, ok: 0, n: 0, why: 'nolog' })); return; }
    const rows = Array.from({ length: 120 }, (_, t) => [t * 10, 1400 + Math.round(t * 0.8), 2000, t * 55, 250 + Math.round(t / 4)]);
    for (let s = 0; s < rows.length; s += 40) store.apply(JSON.stringify({ t: 'cc', d: dt, s, r: rows.slice(s, s + 40) }));
    store.apply(JSON.stringify({ t: 'cc', d: dt, end: 1, ok: 1, n: rows.length, f: '/kaede/20261125_190000.csv' }));
  },
  curveN: 0,
  detail() {
    store.apply(JSON.stringify({ t: 'md', no: 13, l23: [13420, 1.85, 2.30], l: [16340, 2.30, 2.56], h: [15300, 2.95, 2.49],
      nl: [41200, 0.42, 3.00], lcv: 0.008, hcv: 0.011, ps: [100, 50, 50, 100], wf: 0 }));
  },
};

function demoCommand(id, op, arg) {
  setTimeout(() => {
    store.apply(JSON.stringify({ t: 'r', id, res: 'ok' }));
    const p = demo.phase;
    if (op === 'spd.tire') demo.spd.tire = arg;
    if (op === 'spd.gear') demo.spd.gi = arg;
    if (op === 'spd.motor') { demo.spd.smot = arg; demo.spd.smax = null; }
    if (op === 'spd.clr') demo.spd.smax = null;
    if (op === 'sel.owner') demo.meas.owner = arg || '';
    if (op === 'sel.save') { demo.meas.saved = 1; demo.meas.up = 3; demo.meas.req++; }   // 送信中 → ページが送って sel.uploaded
    if (op === 'sel.uploaded') demo.meas.up = arg;
    if (op === 'sel.detail') demo.detail();
    if (op === 'sel.start' || op === 'sel.input') { demo.meas.saved = 0; demo.meas.up = 0; }
    const go = { app: [0, 1, 6, 24][arg], 'bat.cancel': 1, stop: p >= 13 ? 6 : p >= 9 ? 12 : p >= 6 ? 6 : 1, 'err.clear': 1,
      close: p === 4 ? 1 : 6, next: p === 16 ? 17 : 10, retry: p === 18 ? 16 : 9, 'crs.start': 9,
      'man.enter': 13, 'man.start': 14, 'man.pause': 21, 'mot.home': 6, 'sel.enter': 15, 'sel.start': 16, 'sel.startbi': 16,
      'sel.redo': 16, 'sel.input': 15, 'sel.save': 19, 'sel.uploaded': 19, 'sel.end': 6, 'sel.owner': p, skip: 10, 'bat.finish': 3, 'bat.recheck': 3,
      'spd.tire': p, 'spd.gear': p, 'spd.motor': p, 'spd.clr': p }[op];
    if (go !== undefined) demo.show(go);
    if (op === 'bat.cellno') demo.show(demo.fin === 1 ? 37 : 28);
    // 仕上げ(見本): 選ぶと待機、2本は 1本目 → 相手の確認 → 充電中
    if (op === 'bat.preset' && (arg === FIN_PRESET1 || arg === FIN_PRESET2)) {
      demo.fin = arg === FIN_PRESET1 ? 1 : 2; demo.cell = 0; demo.fms = 0;
      demo.show(1);
      return;
    }
    if (op === 'bat.preset') demo.fin = 0;
    if (op === 'bat.finno') { demo.fms = 1; demo.fno = arg; demo.fm = arg >= 99 ? 1 : arg + 1; demo.show(33); return; }
    if (op === 'bat.finmate') { demo.fm = arg; demo.show(33); return; }
    if (op === 'bat.fingo') { demo.fms = 0; demo.show(34); return; }
    if (op === 'bat.cells') demo.cells();
    if (op === 'bat.cellrecs') demo.cellRecs(arg);
    if (op === 'bat.cellcurve') demo.cellCurve(arg);
    // 電池起こし(見本): 選ぶとクール選択、クールを押すと充電中の表示
    if (op === 'bat.preset' && arg === PRESETS.length + 2) {
      demo.show(30);
      return;
    }
    if (op === 'bat.wake') {
      demo.show(31);
      return;
    }
    if (op === 'bat.preset') {
      demo.cell = arg === PRESETS.length + 1 ? 1 : 0;
      store.apply(arg === PRESETS.length + 1
        ? demo.status(demo.phase)
        : arg >= PRESETS.length
        ? demo.status(demo.phase).replace('"full":0', '"full":1')
        : demo.status(demo.phase).replace('"preset":2.8', `"preset":${PRESETS[arg]}`));
    }
  }, 150);
}

function startDemo() {
  store.markConnected();
  store.apply('{"t":"hello","v":1}');
  store.apply(JSON.stringify({ t: 'c', mode: 0, v10: 15, max_min: 360, check_min: 60, periodic: 0, pre: 1, post: 1,
    tgt_manual: 0, tgt_rpm: 35000, auto_rpm: 35004, motor: 2,
    motors: ['トルクチューン2', 'アトミックチューン2', 'ハイパーダッシュ3', 'マッハダッシュPRO', 'ライトダッシュ'],
    progs: [{ mode: 2, name: 'じっくり' }] }));
  const rpm = Array.from({ length: 72 }, (_, k) => 15500 + 600 * (1 - Math.exp(-k / 25)) + (k % 7) * 15);
  store.apply(JSON.stringify({ t: 'h', course: 24, from: 0, rpm, i: rpm.map(() => 0.63) }));
  const bar = $('demo');
  bar.hidden = false;
  const names = ['選択', '電池待機', '数え中', '充電中', '充電結果', 'エラー', 'モーター', '本体操作', '本体運転', '案内', '慣らし中', '失敗', '結果',
    '手動', '手動回転', '計測番号', '計測案内', '計測中', '計測失敗', '計測結果', '(旧)一覧', '手動一時停止', '冷却中', '充電完了待ち',
    'スピード', 'スピード設定中', 'スピード測れず', '1本番号', '1本充電中', '1本結果', '起こしクール', '起こし充電中',
    '40℃番号', '40℃2本番号', '40℃2本充電中', '40℃2本結果', '40℃結果', '40℃充電中', '1本休ませ中', '1本外してOK', '1本早外し'];
  bar.innerHTML = names.map((n, k) => `<button data-demo="${k}">${n}</button>`).join('') + '<button data-demo="cut">切断</button>';
  bar.addEventListener('click', (e) => {
    const k = e.target.dataset.demo;
    if (k === undefined) return;
    if (k === 'cut') { store.markDisconnected(); return; }
    if (!st.connected) store.markConnected();
    demo.show(+k);
  });
  setConn('on', '見本');
  demo.show(0);
}

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
if (DEMO) startDemo();
render();
