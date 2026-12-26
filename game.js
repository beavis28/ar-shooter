'use strict';
// 対戦ルール。HP・残弾・勝敗はすべてここ（サーバー側）で決める。
const crypto = require('crypto');

const RULES = {
  hp: 100,
  ammo: 8,
  reloadMs: 1500,
  cooldownMs: 250,
  flightMs: 350, // 弾が届くまでの時間。ダメージは着弾時に入る
  countdownMs: 3000,
  disconnectMs: 15000,
  damage: { head: 40, body: 25, limb: 15 },
  // 練習モードの敵: 休む → 構える（合図）→ 撃つ、のくり返し。構えている間に当てると中断する
  bot: { restMs: [1200, 2600], aimMs: 900, accuracy: 0.55 }
};
const MAX_ROOMS = 500;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 紛らわしい文字を除く

class GameError extends Error {}

class Game {
  constructor(overrides) {
    this.rules = Object.assign({}, RULES, overrides);
    this.rooms = new Map();
    this.players = new Map(); // token -> player
  }

  create(practice) {
    if (this.rooms.size >= MAX_ROOMS) throw new GameError('満室です。しばらくしてからお試しください');
    let code;
    do {
      code = Array.from(crypto.randomBytes(4)).map(b => CODE_CHARS[b % CODE_CHARS.length]).join('');
    } while (this.rooms.has(code));
    const room = { code, practice: !!practice, phase: 'lobby', players: [], winner: null, startsAt: 0, timer: null, botTimer: null };
    this.rooms.set(code, room);
    const player = this._addPlayer(room);
    if (practice) {
      const bot = this._addPlayer(room);
      this.players.delete(bot.token);
      clearTimeout(bot.dropTimer);
      bot.bot = true;
      bot.ready = true;
    }
    return player;
  }

  join(code) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) throw new GameError('ルームが見つかりません');
    if (room.players.length >= 2) throw new GameError('このルームは満員です');
    const player = this._addPlayer(room);
    this._broadcast(room);
    return player;
  }

  _addPlayer(room) {
    const player = {
      token: crypto.randomBytes(16).toString('hex'),
      room, send: null, bot: false, ready: false,
      hp: this.rules.hp, ammo: this.rules.ammo,
      reloadTimer: null, lastShot: 0, dropTimer: null
    };
    room.players.push(player);
    this.players.set(player.token, player);
    this._scheduleDrop(player); // 接続しないまま放置された場合の掃除
    return player;
  }

  get(token) {
    const p = this.players.get(token);
    if (!p) throw new GameError('対戦から切断されました');
    return p;
  }

  connect(player, send) {
    clearTimeout(player.dropTimer);
    player.send = send;
    this._broadcast(player.room);
  }

  disconnect(player, send) {
    if (player.send !== send) return; // すでに再接続済み
    player.send = null;
    if (!this.players.has(player.token)) return;
    this._scheduleDrop(player);
    this._broadcast(player.room);
  }

  _scheduleDrop(player) {
    clearTimeout(player.dropTimer);
    player.dropTimer = setTimeout(() => this.leave(player), this.rules.disconnectMs);
  }

  leave(player) {
    const room = player.room;
    clearTimeout(player.dropTimer);
    clearTimeout(player.reloadTimer);
    this.players.delete(player.token);
    room.players = room.players.filter(p => p !== player);
    if (!room.players.some(p => !p.bot)) {
      clearTimeout(room.timer);
      clearTimeout(room.botTimer);
      room.phase = 'closed'; // 飛んでいる弾の着弾処理などを止める
      this.rooms.delete(room.code);
      return;
    }
    if (room.phase === 'playing') {
      this._finish(room, room.players[0]);
    } else if (room.phase === 'countdown') {
      clearTimeout(room.timer);
      room.phase = 'lobby';
      room.players.forEach(p => { p.ready = false; });
    }
    this._broadcast(room);
  }

  ready(player) {
    const room = player.room;
    if (room.phase !== 'lobby' && room.phase !== 'finished') return;
    player.ready = true;
    if (room.players.length === 2 && room.players.every(p => p.ready)) {
      room.players.forEach(p => {
        clearTimeout(p.reloadTimer);
        p.reloadTimer = null;
        p.hp = this.rules.hp;
        p.ammo = this.rules.ammo;
      });
      room.winner = null;
      room.phase = 'countdown';
      room.startsAt = Date.now() + this.rules.countdownMs;
      room.timer = setTimeout(() => {
        room.phase = 'playing';
        this._broadcast(room);
        if (room.practice) this._botRest(room);
      }, this.rules.countdownMs);
    }
    this._broadcast(room);
  }

  // part: 'head' | 'body' | 'limb' | null（外れ）
  fire(player, part) {
    const room = player.room;
    const now = Date.now();
    if (room.phase !== 'playing' || player.reloadTimer || player.ammo <= 0) return false;
    if (now - player.lastShot < this.rules.cooldownMs) return false;
    player.lastShot = now;
    player.ammo--;

    const foe = room.players.find(p => p !== player);
    const damage = Object.prototype.hasOwnProperty.call(this.rules.damage, part) ? this.rules.damage[part] : 0;
    this._send(foe, 'incoming', { hit: damage > 0 });
    setTimeout(() => this._land(player, foe, part, damage), this.rules.flightMs);
    if (player.ammo === 0) this.reload(player);
    this._broadcast(room);
    return true;
  }

  _land(player, foe, part, damage) {
    const room = player.room;
    if (room.phase !== 'playing') return; // 飛んでいる間に決着がついた
    if (!damage) return this._send(foe, 'nearmiss', {});
    foe.hp = Math.max(0, foe.hp - damage);
    this._send(player, 'hit', { part, damage });
    this._send(foe, 'damaged', { part, damage });
    if (foe.hp === 0) this._finish(room, player);
    else if (foe.bot) this._botRest(room);
    this._broadcast(room);
  }

  _botRest(room) {
    const [min, max] = this.rules.bot.restMs;
    clearTimeout(room.botTimer);
    room.botTimer = setTimeout(() => this._botAim(room), min + Math.random() * (max - min));
  }

  _botAim(room) {
    const bot = room.players.find(p => p.bot);
    const { aimMs, accuracy } = this.rules.bot;
    if (bot.reloadTimer) return this._botRest(room);
    this._send(room.players.find(p => !p.bot), 'aiming', { ms: aimMs });
    room.botTimer = setTimeout(() => {
      this.fire(bot, Math.random() < accuracy ? (Math.random() < 0.6 ? 'body' : 'limb') : null);
      this._botRest(room);
    }, aimMs);
  }

  reload(player) {
    if (player.room.phase !== 'playing' || player.reloadTimer || player.ammo === this.rules.ammo) return;
    player.reloadTimer = setTimeout(() => {
      player.reloadTimer = null;
      player.ammo = this.rules.ammo;
      this._broadcast(player.room);
    }, this.rules.reloadMs);
    this._broadcast(player.room);
  }

  _finish(room, winner) {
    room.phase = 'finished';
    room.winner = winner;
    clearTimeout(room.botTimer);
    room.players.forEach(p => {
      clearTimeout(p.reloadTimer);
      p.reloadTimer = null;
      p.ready = p.bot;
    });
  }

  _send(player, type, data) {
    if (player.send) player.send(type, data);
  }

  _broadcast(room) {
    room.players.forEach(me => {
      const foe = room.players.find(p => p !== me);
      this._send(me, 'state', {
        room: room.code,
        practice: room.practice,
        phase: room.phase,
        startsIn: room.phase === 'countdown' ? Math.max(0, room.startsAt - Date.now()) : 0,
        maxHp: this.rules.hp,
        maxAmmo: this.rules.ammo,
        flightMs: this.rules.flightMs,
        won: room.winner === me,
        me: { hp: me.hp, ammo: me.ammo, reloading: !!me.reloadTimer, ready: me.ready },
        foe: foe ? { hp: foe.hp, ready: foe.ready, connected: foe.bot || !!foe.send } : null
      });
    });
  }
}

module.exports = { Game, GameError, RULES };
