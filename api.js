'use strict';
// 対戦API。Mac版（server.js）とCloudflare版（worker.js）の両方から使う。
// 受信はロングポーリング: SSEはCloudflareのQuick Tunnelが非対応、
// WebSocketは自己署名証明書のiOS Safariで失敗しやすいため、普通のPOSTだけで作っている。
const { GameError } = require('./game');

const POLL_HOLD_MS = 10000;  // 新しい出来事がないときに応答を保留する時間
const POLL_GAP_MS = 4000;    // 次のポーリングがこの時間来なければ切断とみなす
const MAX_BODY = 1024;

// 戻り値の関数は { status, data } のPromiseを返す。
// onCancel には「相手が接続を切ったときに呼ぶ関数」を渡す（pollのときだけ呼ばれる）。
function createApi(game, options) {
  const poll = createPoller(game, (options && options.gapMs) || POLL_GAP_MS);
  const actions = {
    create: body => publicInfo(game.create(body.practice)),
    join: body => publicInfo(game.join(body.room)),
    ready: body => { game.ready(game.get(body.token)); },
    fire: body => ({ accepted: game.fire(game.get(body.token), body.part) }),
    reload: body => { game.reload(game.get(body.token)); },
    leave: body => { game.leave(game.get(body.token)); },
    poll: (body, onCancel) => poll(game.get(body.token), Number(body.after) || 0, onCancel)
  };

  return async (name, text, onCancel) => {
    if (!Object.prototype.hasOwnProperty.call(actions, name)) return { status: 404, data: { error: 'not found' } };
    const body = parse(text);
    if (!body) return { status: 400, data: { error: '不正なリクエストです' } };
    try {
      return { status: 200, data: (await actions[name](body, onCancel)) || {} };
    } catch (e) {
      if (e instanceof GameError) return { status: 409, data: { error: e.message } };
      console.error(e);
      return { status: 500, data: { error: 'サーバーエラー' } };
    }
  };
}

function parse(text) {
  if (text.length > MAX_BODY) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? body : null;
  } catch (e) {
    return null;
  }
}

function publicInfo(player) {
  return { token: player.token, room: player.room.code };
}

// 出来事に通し番号を付けてためておき、afterより後のものを返す。
// 応答が途中で失われても、クライアントが同じafterで聞き直せば取りこぼさない。
function createPoller(game, gapMs) {
  const boxes = new WeakMap(); // player -> 受信箱

  return (player, after, onCancel) => new Promise(resolve => {
    let box = boxes.get(player);
    if (!box) {
      box = { events: [], lastId: 0, waiting: null, hold: null, gap: null, connected: false };
      box.send = (type, data) => {
        box.events.push({ id: ++box.lastId, type, data });
        // 同じ処理の中で続けて起きた出来事を1回の応答にまとめる
        if (box.waiting) setTimeout(flush, 0, box);
      };
      box.expire = () => {
        box.connected = false;
        game.disconnect(player, box.send);
      };
      boxes.set(player, box);
    }

    if (box.waiting) reply(box); // 古いポーリングが残っていれば終わらせる
    clearTimeout(box.gap);
    box.events = box.events.filter(e => e.id > after);
    box.waiting = resolve;
    box.hold = setTimeout(reply, POLL_HOLD_MS, box);
    if (onCancel) onCancel(() => { if (box.waiting === resolve) reply(box); });
    if (!box.connected) {
      box.connected = true;
      game.connect(player, box.send);
    }
    flush(box);
  });

  function flush(box) {
    if (box.waiting && box.events.length) reply(box);
  }

  function reply(box) {
    const resolve = box.waiting;
    box.waiting = null;
    clearTimeout(box.hold);
    clearTimeout(box.gap);
    box.gap = setTimeout(box.expire, gapMs);
    resolve({ events: box.events });
  }
}

module.exports = { createApi, MAX_BODY };
