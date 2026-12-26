import { findTarget, bounds, chest, toScreen } from '/hit.js';
import { shootOut, shootIn, spark, clearBullets, drawBullets } from '/bullets.js';
import { Enemy, drawEnemy, drawEnemyArrow, startMotion, stopMotion } from '/enemy.js';

// 1.x系は利用状況の計測データをGoogleへ送るため、送らない0.10.21に固定している
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const FIRE_INTERVAL = 320;     // サーバー側の最短間隔(250ms)より長くして、通信のゆらぎで弾かれないようにする
const STALE_MS = 500;          // これより古い検出結果では当たりにしない
const PART_NAME = { head: '頭', body: '胴体', limb: '手足' };

const $ = id => document.getElementById(id);
const video = $('video'), overlay = $('overlay'), ctx = overlay.getContext('2d');

let detector = null, stream = null, loopRunning = false;
let people = [], detectedAt = 0, lastVideoTime = -1, target = null;
let token = null, state = null, lastFire = 0, countTimer = null, toastTimer = null;
let enemy = null, enemyView = null; // 練習モードの敵と、その画面上の姿
let wakeLock = null, audio = null;

// ---------- カメラと人物検出 ----------
async function startCamera() {
  if (stream && stream.active) return;
  if (!navigator.mediaDevices) throw new Error('カメラを使うにはHTTPSのURLで開いてください');
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
    });
  } catch (e) {
    throw new Error(e.name === 'NotAllowedError'
      ? 'カメラが許可されていません。ブラウザの設定で許可してください'
      : 'カメラを開けませんでした。ほかのアプリが使っていないか確認してください');
  }
  video.srcObject = stream;
  await video.play();
}

async function loadDetector() {
  if (detector) return;
  try {
    const { FilesetResolver, PoseLandmarker } = await import(MP + '/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks(MP + '/wasm');
    const create = delegate => PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'VIDEO',
      numPoses: 3,
      minPoseDetectionConfidence: 0.6,
      minPosePresenceConfidence: 0.6
    });
    detector = await create('GPU').catch(() => create('CPU'));
  } catch (e) {
    console.error(e);
    throw new Error('人物検出の読み込みに失敗しました。通信状態を確認してください');
  }
}

function loop(now) {
  requestAnimationFrame(loop);
  if (!token || video.readyState < 2) return;
  if (state && state.practice) {
    updateEnemy(now);
  } else if (detector && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const result = detector.detectForVideo(video, now);
    people = result.landmarks.map(l => toScreen(l, video.videoWidth, video.videoHeight, innerWidth, innerHeight));
    detectedAt = now;
  }
  target = now - detectedAt < STALE_MS ? findTarget(aimPoint(), people) : null;
  $('shutter').classList.toggle('locked', !!target);
  draw();
}

// 練習モードでは、写った人の代わりに敵ロボットを的にする
function updateEnemy(now) {
  people = [];
  if (!enemy) return;
  const k = Math.max(innerWidth / video.videoWidth, innerHeight / video.videoHeight);
  const view = { w: innerWidth, h: innerHeight, videoLong: Math.max(video.videoWidth, video.videoHeight) * k };
  enemy.update(view);
  enemyView = enemy.project(view);
  if (enemyView.inFront && !enemy.diedAt) people = [enemyView.points];
  detectedAt = now;
}

const aimPoint = () => ({ x: innerWidth / 2, y: innerHeight / 2 });

function draw() {
  const dpr = Math.min(devicePixelRatio || 1, 2), w = innerWidth, h = innerHeight;
  if (overlay.width !== Math.round(w * dpr) || overlay.height !== Math.round(h * dpr)) {
    overlay.width = Math.round(w * dpr);
    overlay.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // ファインダーの三分割線
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,.22)';
  ctx.beginPath();
  for (const t of [1 / 3, 2 / 3]) {
    ctx.moveTo(w * t, 0); ctx.lineTo(w * t, h);
    ctx.moveTo(0, h * t); ctx.lineTo(w, h * t);
  }
  ctx.stroke();

  if (enemy && enemyView) {
    drawEnemy(ctx, enemyView);
    if (!enemyView.visible && !enemy.diedAt) drawEnemyArrow(ctx, enemyView, w, h);
  }

  for (const pts of people) {
    const locked = target && target.pts === pts;
    const b = bounds(pts);
    brackets(b.x, b.y, b.w, b.h, locked ? '#ff4b3a' : '#ffd23f', locked ? 4 : 2);
  }

  const { x, y } = aimPoint();
  ctx.lineWidth = 2;
  ctx.strokeStyle = target ? '#ff4b3a' : '#fff';
  ctx.shadowColor = '#000';
  ctx.shadowBlur = 4;
  ctx.beginPath();
  ctx.arc(x, y, 17, 0, Math.PI * 2);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.moveTo(x + dx * 11, y + dy * 11);
    ctx.lineTo(x + dx * 25, y + dy * 25);
  }
  ctx.stroke();
  ctx.shadowBlur = 0;

  drawBullets(ctx);
}

function brackets(x, y, w, h, color, width) {
  const n = Math.min(w, h) * 0.2;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
    ctx.moveTo(cx + sx * n, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * n);
  }
  ctx.stroke();
}

// ---------- 音と振動 ----------
function unlockAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!audio && AC) audio = new AC();
  if (audio && audio.state !== 'running') audio.resume();
}

function tone(from, to, seconds, type = 'square', volume = 0.15) {
  if (!audio) return;
  const t = audio.currentTime, osc = audio.createOscillator(), gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + seconds);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + seconds);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + seconds);
}

const vibrate = pattern => { if (navigator.vibrate) navigator.vibrate(pattern); };

function pulse(id) {
  const el = $(id);
  el.classList.remove('go');
  void el.offsetWidth; // アニメーションを最初からやり直す
  el.classList.add('go');
}

function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 900);
}

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* 非対応でも遊べる */ }
}

// ---------- 通信 ----------
async function api(name, body = {}) {
  let res;
  try {
    res = await fetch('/api/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ token }, body))
    });
  } catch (e) {
    throw new Error('サーバーに接続できません');
  }
  // トンネルが返すエラーページはJSONではない
  const data = await res.json().catch(() => null);
  if (!data) throw new Error('サーバーに接続できません');
  if (!res.ok) throw Object.assign(new Error(data.error), { rejected: res.status === 409 });
  return data;
}

const HANDLERS = {
  state(data) { state = data; render(); },
  hit({ part, damage }) {
    spark(aimPoint());
    if (enemy) enemy.hurt();
    toast(`${PART_NAME[part]}に命中 −${damage}`);
    tone(900, 1500, 0.12, 'sine', 0.25);
  },
  incoming({ hit }) { showIncoming(hit); },
  aiming({ ms }) {
    if (enemy) enemy.aim(ms);
    tone(300, 900, ms / 1000, 'triangle', 0.12);
  },
  damaged() {
    pulse('hurt');
    vibrate([80, 40, 120]);
    tone(180, 50, 0.35, 'sawtooth', 0.3);
  },
  nearmiss() {
    toast('撃たれた！');
    tone(2200, 500, 0.15, 'sine', 0.1);
  }
};

// 相手が画面に写っていれば相手の胸元から、写っていなければ画面の左右の外から飛んでくる
function showIncoming(hit) {
  const w = innerWidth, h = innerHeight;
  const robot = enemy && enemyView;
  const side = robot ? robot.side : Math.random() < 0.5 ? -1 : 1;
  const visible = robot ? robot.visible : performance.now() - detectedAt < STALE_MS && people.length > 0;
  const from = visible ? (robot ? robot.points[16] : chest(people)) : { x: w / 2 + side * w * 0.6, y: h * 0.35 };
  const to = hit ? { x: w / 2, y: h * 0.55 } : { x: w / 2 + side * (w / 2 + 130), y: h * 0.4 };
  shootIn(from, to, state.flightMs);
  tone(700, 1300, state.flightMs / 1000, 'sine', 0.08);
}

// 新しい出来事があるまでサーバーが応答を保留するので、届いたらすぐ次を聞きに行く
async function listen() {
  const mine = token;
  let after = 0;
  while (token === mine) {
    try {
      const { events } = await api('poll', { after });
      if (token !== mine) return;
      for (const e of events) {
        if (e.id <= after) continue;
        after = e.id;
        HANDLERS[e.type](e.data);
      }
    } catch (e) {
      if (token !== mine) return;
      if (e.rejected) return backToLobby(e.message); // 部屋がもう無い
      await new Promise(r => setTimeout(r, 1000));   // 一時的な通信断は聞き直す
    }
  }
}

function lobbyMessage(text, isError = false) {
  $('lobby-message').textContent = text;
  $('lobby-message').classList.toggle('error', isError);
}

async function enter(name, body) {
  unlockAudio();
  const buttons = document.querySelectorAll('#lobby button');
  buttons.forEach(b => { b.disabled = true; });
  try {
    const practice = body && body.practice;
    if (practice) await startMotion(); // iOSの許可画面はボタンを押した直後に出す必要がある
    lobbyMessage('カメラを準備しています…');
    await startCamera();
    if (!practice) {
      lobbyMessage('人物検出を読み込んでいます（初回は少し時間がかかります）…');
      await loadDetector();
    }
    token = (await api(name, body)).token;
    lobbyMessage('');
    $('lobby').hidden = true;
    $('hud').hidden = false;
    listen();
    keepAwake();
    if (!loopRunning) { loopRunning = true; requestAnimationFrame(loop); }
  } catch (e) {
    stopCamera();
    stopMotion();
    lobbyMessage(e.message, true);
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

function stopCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  video.srcObject = null;
}

function backToLobby(message = '') {
  token = null;
  state = null;
  people = [];
  target = null;
  clearBullets();
  enemy = enemyView = null;
  stopMotion();
  clearInterval(countTimer);
  countTimer = null;
  stopCamera();
  if (wakeLock) wakeLock.release();
  wakeLock = null;
  $('count').textContent = '';
  $('hud').hidden = true;
  $('panel').hidden = true;
  $('lobby').hidden = false;
  lobbyMessage(message, true);
}

// ---------- 画面の更新 ----------
function render() {
  const { me, foe, phase, practice } = state;
  setLife('my', me.hp);
  setLife('foe', foe ? foe.hp : state.maxHp);
  $('foe-name').textContent = practice ? '敵ロボット' : foe && !foe.connected ? '相手（再接続中）' : '相手';
  $('ammo-count').textContent = me.reloading ? '…' : me.ammo;
  $('shutter').disabled = phase !== 'playing' || me.reloading;
  $('reload').disabled = phase !== 'playing' || me.reloading || me.ammo === state.maxAmmo;
  $('reload').textContent = me.reloading ? '装填中' : 'リロード';

  if (practice && phase === 'countdown' && !countTimer) spawnEnemy();
  if (enemy && foe && foe.hp === 0) enemy.die();
  if (phase === 'countdown') startCount(state.startsIn);
  else stopCount(phase === 'playing');
  renderPanel();
}

function spawnEnemy() {
  enemy = new Enemy({ w: innerWidth, h: innerHeight, videoLong: Math.max(innerWidth, innerHeight) });
  enemyView = null;
}

function setLife(who, hp) {
  $(who + '-hp').style.width = (100 * hp / state.maxHp) + '%';
  $(who + '-hp-text').textContent = hp;
}

function renderPanel() {
  const { me, foe, phase, practice, room, won } = state;
  const finished = phase === 'finished';
  $('panel').hidden = phase === 'countdown' || phase === 'playing';
  $('panel-code').hidden = $('share').hidden = practice || !!foe;
  $('panel-code').textContent = room;
  $('ready').hidden = !foe;
  $('ready').disabled = me.ready;
  $('ready').textContent = me.ready ? '相手の準備を待っています' : finished ? 'もう一度' : '準備できた';

  if (finished) {
    $('panel-title').textContent = won ? '勝ち！' : '負け…';
    $('panel-text').textContent = foe ? (practice ? `残りHP ${me.hp}` : '') : '相手がルームを出ました。';
  } else if (!foe) {
    $('panel-title').textContent = '相手を待っています';
    $('panel-text').textContent = 'このコードかリンクを相手に伝えてください。';
  } else if (practice) {
    $('panel-title').textContent = '練習モード';
    $('panel-text').textContent = '動き回る敵ロボットとの対戦です。腕を上げて赤く光ったら撃ってくる合図。その間に当てれば止められます。画面の外に出たら、矢印の方へスマホを向けてください。';
  } else {
    $('panel-title').textContent = '相手が見つかりました';
    $('panel-text').textContent = '2〜5メートルほど離れて、準備ができたら押してください。';
  }
}

function startCount(ms) {
  if (countTimer) return;
  const end = performance.now() + ms;
  let shown = null;
  const tick = () => {
    const n = Math.max(1, Math.ceil((end - performance.now()) / 1000));
    if (n === shown) return;
    shown = n;
    $('count').textContent = n;
    tone(500, 500, 0.12, 'sine', 0.2);
  };
  tick();
  countTimer = setInterval(tick, 50);
}

function stopCount(started) {
  if (!countTimer) return;
  clearInterval(countTimer);
  countTimer = null;
  $('count').textContent = '';
  if (started) { toast('撃て！'); tone(900, 900, 0.3, 'sine', 0.25); }
}

// ---------- 操作 ----------
function fire() {
  const now = performance.now();
  if (!state || state.phase !== 'playing' || state.me.reloading || state.me.ammo <= 0) return;
  if (now - lastFire < FIRE_INTERVAL) return;
  lastFire = now;
  pulse('flash');
  shootOut({ x: innerWidth * 0.68, y: innerHeight * 0.84 }, aimPoint(), state.flightMs);
  tone(1400, 120, 0.13);
  vibrate(25);
  // 描画が詰まっていた場合に、古い位置の相手へ当たらないようにする
  const fresh = now - detectedAt < STALE_MS;
  send('fire', { part: fresh && target ? target.part : null });
}

const send = (name, body) => api(name, body).catch(e => toast(e.message));

$('create').onclick = () => enter('create');
$('practice').onclick = () => enter('create', { practice: true });
$('join-form').onsubmit = e => {
  e.preventDefault();
  const room = $('code').value.trim().toUpperCase();
  if (room.length !== 4) { lobbyMessage('4文字のルームコードを入力してください', true); return; }
  $('code').blur();
  enter('join', { room });
};
$('shutter').onpointerdown = e => { e.preventDefault(); fire(); };
$('reload').onclick = () => send('reload');
$('ready').onclick = () => { unlockAudio(); send('ready'); };
$('leave').onclick = () => { api('leave').catch(() => {}); backToLobby(); };
$('share').onclick = async () => {
  const url = `${location.origin}/?room=${state.room}`;
  try {
    if (navigator.share) await navigator.share({ title: 'シャッターシュート', url });
    else { await navigator.clipboard.writeText(url); toast('リンクをコピーしました'); }
  } catch (e) { /* 共有をキャンセルした場合。コードは画面に出ている */ }
};
addEventListener('keydown', e => {
  if (!token || e.repeat || e.target.closest('button, input')) return;
  if (e.code === 'Space') { e.preventDefault(); fire(); }
  if (e.code === 'KeyR') send('reload');
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !token) return;
  keepAwake();
  video.play().catch(() => {});
});
addEventListener('contextmenu', e => { if (e.target.closest('#hud')) e.preventDefault(); });

const invited = new URLSearchParams(location.search).get('room');
if (invited) $('code').value = invited.slice(0, 4).toUpperCase();
