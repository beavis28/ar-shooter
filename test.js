'use strict';
// 実際のHTTPサーバーを立て、2人のクライアントとして対戦を通しで確認する
const assert = require('assert');
const http = require('http');
const { Game } = require('./game');
const { createHandler } = require('./server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rules = { countdownMs: 50, reloadMs: 80, cooldownMs: 20, flightMs: 10, disconnectMs: 120 };
const server = http.createServer(createHandler(new Game(rules), { gapMs: 30 }));
let port;

function post(name, body, onRequest) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, path: '/api/' + name, method: 'POST' }, res => {
      let t = '';
      res.on('data', c => { t += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(t) }));
    });
    req.on('error', reject);
    if (onRequest) onRequest(req);
    req.end(JSON.stringify(body));
  });
}

async function client(name, body) {
  const { body: info } = await post(name, body);
  const c = { room: info.room, state: null, log: [], act: (n, b) => post(n, Object.assign({ token: info.token }, b)) };
  c.open = true;
  await new Promise(resolve => {
    (async () => {
      let after = 0;
      while (c.open) {
        const res = await post('poll', { token: info.token, after }, req => { c.req = req; }).catch(() => null);
        if (!res || res.status !== 200) return;
        res.body.events.forEach(e => {
          assert.strictEqual(e.id, after + 1, '出来事の抜けや重複がない');
          after = e.id;
          if (e.type === 'state') { c.state = e.data; resolve(); } else c.log.push(e.type);
        });
      }
    })().catch(e => { console.error(e); process.exit(1); });
  });
  return c;
}

async function start(a, b) {
  await a.act('ready');
  await b.act('ready');
  await sleep(20); // 状態はPOSTの応答とは別のリクエストで届く
  assert.strictEqual(a.state.phase, 'countdown');
  assert.strictEqual((await a.act('fire', { part: 'head' })).body.accepted, false, 'カウントダウン中は撃てない');
  await sleep(80);
  assert.strictEqual(a.state.phase, 'playing');
}

async function run() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;

  const a = await client('create', {});
  const b = await client('join', { room: a.room.toLowerCase() });
  assert.strictEqual((await post('join', { room: a.room })).status, 409, '3人目は入れない');
  assert.strictEqual((await post('join', { room: '0000' })).status, 409);
  await start(a, b);

  assert.strictEqual((await a.act('fire', { part: 'head' })).body.accepted, true);
  assert.strictEqual((await a.act('fire', { part: 'head' })).body.accepted, false, '連射制限');
  await sleep(30);
  assert.strictEqual(b.state.me.hp, 60);
  assert.strictEqual(a.state.foe.hp, 60);
  assert.deepStrictEqual([a.log, b.log], [['hit'], ['incoming', 'damaged']]);

  await a.act('fire', { part: null });
  await sleep(25);
  await a.act('fire', { part: 'constructor' });
  await sleep(30);
  assert.strictEqual(b.state.me.hp, 60, '外れや不正な部位ではダメージなし');
  assert.ok(b.log.includes('nearmiss'));

  while (a.state.me.ammo > 0 && !a.state.me.reloading) { await a.act('fire', { part: null }); await sleep(30); }
  assert.strictEqual(a.state.me.reloading, true, '撃ち切ると自動リロード');
  assert.strictEqual((await a.act('fire', { part: 'head' })).body.accepted, false);
  await sleep(100);
  assert.strictEqual(a.state.me.ammo, 8);

  for (let i = 0; i < 4; i++) { await b.act('fire', { part: 'body' }); await sleep(30); }
  assert.strictEqual(b.state.phase, 'finished');
  assert.deepStrictEqual([a.state.won, b.state.won, a.state.me.hp], [false, true, 0]);

  await start(a, b); // 再戦
  assert.deepStrictEqual([a.state.me.hp, b.state.me.hp, a.state.me.ammo], [100, 100, 8]);
  b.open = false;
  b.req.abort();
  await sleep(70);
  assert.strictEqual(a.state.foe.connected, false);
  await sleep(150);
  assert.deepStrictEqual([a.state.phase, a.state.won, a.state.foe], ['finished', true, null], '切断が続くと残った側の勝ち');

  // 弾が飛んでいる間はまだダメージが入らない
  const slow = new Game(Object.assign({}, rules, { flightMs: 60, countdownMs: 1 }));
  const p = slow.create(false), q = slow.join(p.room.code);
  slow.ready(p); slow.ready(q);
  await sleep(10);
  slow.fire(p, 'head');
  assert.strictEqual(q.hp, 100);
  await sleep(80);
  assert.strictEqual(q.hp, 60);

  const solo = await client('create', { practice: true });
  await solo.act('ready');
  await sleep(80);
  for (let i = 0; i < 3; i++) { await solo.act('fire', { part: 'head' }); await sleep(30); }
  assert.strictEqual(solo.state.won, true);
  await solo.act('leave');

  // 練習モードの敵は、合図を出してから撃ってくる。合図の間に当てると撃てない
  const bot = { restMs: [30, 30], aimMs: 60, accuracy: 1 };
  const g2 = new Game(Object.assign({}, rules, { countdownMs: 1, bot }));
  const human = g2.create(true), seen = [];
  g2.connect(human, type => { if (type !== 'state') seen.push(type); });
  g2.ready(human);
  await sleep(50);
  assert.deepStrictEqual(seen, ['aiming']);
  g2.fire(human, 'limb');
  await sleep(35); // 着弾で中断され、休みに戻る
  assert.deepStrictEqual(seen, ['aiming', 'hit']);
  await sleep(130);
  assert.deepStrictEqual(seen.slice(0, 5), ['aiming', 'hit', 'aiming', 'incoming', 'damaged']);
  g2.leave(human);
  const count = seen.length;
  await sleep(120);
  assert.strictEqual(seen.length, count, '退出後は撃ってこない');

  const status = path => new Promise(r => http.get({ port, path }, res => { res.resume(); r(res.statusCode); }));
  assert.strictEqual(await status('/'), 200);
  assert.strictEqual(await status('/../server.js'), 404);
  assert.strictEqual(await status('/api/events'), 404);
  assert.strictEqual((await post('poll', { token: 'abc' })).status, 409);
  console.log('OK: 対戦・再戦・切断・練習モード');
  process.exit(0);
}
run().catch(e => { console.error(e); process.exit(1); });
