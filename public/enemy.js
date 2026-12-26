// 練習モードの敵ロボット。現実の空間に立っているものとして位置をメートルで持ち、
// スマホの向き（傾きセンサー）に合わせて画面へ投影する。
// 世界座標: x=右, y=前, z=上。原点はスマホの真下の床。
const CAMERA_HEIGHT = 1.4;
const HALF_FOV = 33.5 * Math.PI / 180; // スマホの標準カメラの、映像の長辺側の画角の半分
const RAD = Math.PI / 180;
const DEATH_MS = 700;

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- スマホの向き ----------
const UPRIGHT = { alpha: 0, beta: 90, gamma: 0 }; // センサーが無いときは、まっすぐ構えた状態とみなす
let orientation = null;

// iOSではボタンを押した直後にしか許可を求められない
export async function startMotion() {
  const E = window.DeviceOrientationEvent;
  if (!E) return;
  if (E.requestPermission) {
    const answer = await E.requestPermission().catch(() => 'denied');
    if (answer !== 'granted') return;
  }
  addEventListener('deviceorientation', onOrientation);
}

export function stopMotion() {
  removeEventListener('deviceorientation', onOrientation);
  orientation = null;
}

function onOrientation(e) {
  if (e.beta !== null && e.alpha !== null) orientation = { alpha: e.alpha, beta: e.beta, gamma: e.gamma };
}

// 画面の右・上・カメラの前方向を、世界座標のベクトルで返す
function cameraAxes() {
  const { alpha, beta, gamma } = orientation || UPRIGHT;
  const cA = Math.cos(alpha * RAD), sA = Math.sin(alpha * RAD);
  const cB = Math.cos(beta * RAD), sB = Math.sin(beta * RAD);
  const cG = Math.cos(gamma * RAD), sG = Math.sin(gamma * RAD);
  const X = [cA * cG - sA * sB * sG, sA * cG + cA * sB * sG, -cB * sG];
  const Y = [-sA * cB, cA * cB, sB];
  const Z = [cA * sG + sA * sB * cG, sA * sG - cA * sB * cG, cB * cG];
  const angle = orientation ? (screen.orientation ? screen.orientation.angle : window.orientation || 0) * RAD : 0;
  const c = Math.cos(angle), s = Math.sin(angle);
  return {
    right: X.map((v, i) => v * c - Y[i] * s),
    up: X.map((v, i) => v * s + Y[i] * c),
    forward: Z.map(v => -v)
  };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ---------- 敵 ----------
export class Enemy {
  // view: { w, h, videoLong } 画面の大きさと、表示中の映像の長辺（すべてpx）
  constructor(view) {
    const f = cameraAxes().forward;
    this.home = Math.atan2(f[0], f[1]); // 開始時に向いていた方向のまわりを動く
    this.x = 4 * Math.sin(this.home);
    this.y = 4 * Math.cos(this.home);
    this.phase = 0;
    this.stride = 0;
    this.crouch = 0;
    this.wantCrouch = false;
    this.restUntil = 0;
    this.aimFrom = this.aimUntil = 0;
    this.hurtUntil = 0;
    this.diedAt = 0;
    this.last = performance.now();
    this.pickGoal(view);
  }

  aim(ms) {
    this.aimFrom = performance.now();
    this.aimUntil = this.aimFrom + ms + 300; // 撃った後も少しだけ構えたまま
  }

  hurt() {
    this.hurtUntil = performance.now() + 350;
    this.aimUntil = 0;
  }

  die() {
    if (!this.diedAt) this.diedAt = performance.now();
  }

  pickGoal(view) {
    // センサーが無いと振り向けないので、画面に収まる範囲だけを動く
    const range = orientation ? 30 * RAD : Math.atan(view.w / 2 / focal(view)) * 0.65;
    const yaw = this.home + rand(-range, range), d = rand(2.5, 5);
    this.goal = { x: d * Math.sin(yaw), y: d * Math.cos(yaw) };
    this.speed = rand(1, 2.4);
  }

  update(view) {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (this.diedAt) return;

    const still = now < this.aimUntil || now < this.hurtUntil || now < this.restUntil;
    if (now > this.restUntil) this.wantCrouch = false;
    const dx = this.goal.x - this.x, dy = this.goal.y - this.y, left = Math.hypot(dx, dy);
    if (!still) {
      const step = Math.min(left, this.speed * dt);
      if (left > 0.05) {
        this.x += dx / left * step;
        this.y += dy / left * step;
        this.phase += step * 5;
      } else {
        this.pickGoal(view);
        if (Math.random() < 0.35) { // ときどき立ち止まってしゃがむ
          this.wantCrouch = true;
          this.restUntil = now + rand(600, 1300);
        }
      }
    }
    const ease = Math.min(1, dt * 8);
    this.stride += ((still ? 0 : 1) - this.stride) * ease;
    this.crouch += ((this.wantCrouch ? 1 : 0) - this.crouch) * ease;
  }

  // 投影結果。pointsはhit.jsがそのまま使えるよう、人物検出と同じ番号の点にする
  project(view) {
    const axes = cameraAxes(), f = focal(view);
    const d = Math.hypot(this.x, this.y);
    const side = [this.y / d, -this.x / d]; // 敵から見て横方向（常にこちらを向く）
    const now = performance.now();
    const fall = this.diedAt ? clamp((now - this.diedAt) / DEATH_MS, 0, 1) : 0;
    const shake = now < this.hurtUntil ? Math.sin(now / 18) * 0.05 : 0;

    const at = (lx, z) => {
      const p = [this.x + side[0] * (lx + shake), this.y + side[1] * (lx + shake), z * (1 - 0.9 * fall) - CAMERA_HEIGHT];
      const depth = dot(p, axes.forward);
      const k = f / Math.max(0.1, depth);
      return { x: view.w / 2 + dot(p, axes.right) * k, y: view.h / 2 - dot(p, axes.up) * k, depth };
    };

    const c = this.crouch, sw = Math.sin(this.phase) * this.stride;
    const lift = Math.max(0, Math.cos(this.phase)) * 0.12 * this.stride, lift2 = Math.max(0, -Math.cos(this.phase)) * 0.12 * this.stride;
    const hip = 0.92 - 0.42 * c, sh = 1.42 - 0.48 * c, head = 1.63 - 0.5 * c;
    const aiming = now < this.aimUntil;
    const pts = [];
    pts[0] = at(0, head);
    pts[7] = at(0.09, head);
    pts[8] = at(-0.09, head);
    pts[11] = at(0.21, sh);
    pts[12] = at(-0.21, sh);
    pts[23] = at(0.13, hip);
    pts[24] = at(-0.13, hip);
    pts[25] = at(0.14 + sw * 0.16 + c * 0.16, hip * 0.53 + lift);
    pts[26] = at(-0.14 - sw * 0.16 - c * 0.16, hip * 0.53 + lift2);
    pts[27] = at(0.14 + sw * 0.3, 0.05 + lift);
    pts[28] = at(-0.14 - sw * 0.3, 0.05 + lift2);
    pts[13] = at(0.3 - sw * 0.1, sh - 0.27);
    pts[15] = at(0.28 - sw * 0.25, sh - 0.5);
    pts[14] = aiming ? at(-0.34, sh - 0.12) : at(-0.3 + sw * 0.1, sh - 0.27);
    pts[16] = aiming ? at(-0.16, sh - 0.02) : at(-0.28 + sw * 0.25, sh - 0.5);

    const chest = at(0, sh - 0.15);
    const toRight = dot([this.x, this.y, 0], axes.right) > 0;
    return {
      points: pts,
      shadow: [at(-0.35, 0), at(0.35, 0)],
      scale: f / Math.max(0.1, chest.depth), // 1mあたりのpx
      visible: chest.depth > 0.3 && chest.x > 0 && chest.x < view.w && chest.y > 0 && chest.y < view.h,
      inFront: chest.depth > 0.3,
      side: toRight ? 1 : -1,
      charge: aiming ? clamp((now - this.aimFrom) / 700, 0, 1) : 0,
      hurt: now < this.hurtUntil,
      alpha: 1 - fall
    };
  }
}

const focal = view => view.videoLong / 2 / Math.tan(HALF_FOV);

// ---------- 描画 ----------
export function drawEnemy(ctx, e) {
  if (!e.inFront || e.alpha <= 0) return;
  const p = e.points, m = e.scale;
  const shell = e.hurt ? '#ffffff' : '#3d4a57', edge = '#10151a', light = e.charge ? '255, 60, 45' : '70, 225, 255';
  ctx.save();
  ctx.globalAlpha = e.alpha;
  ctx.lineCap = ctx.lineJoin = 'round';

  const [a, b] = e.shadow;
  ctx.fillStyle = 'rgba(0, 0, 0, .35)';
  ctx.beginPath();
  ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.x - a.x) / 8, 0, 0, Math.PI * 2);
  ctx.fill();

  const line = (ids, width, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width * m;
    ctx.beginPath();
    ids.forEach((id, i) => (i ? ctx.lineTo(p[id].x, p[id].y) : ctx.moveTo(p[id].x, p[id].y)));
    ctx.stroke();
  };
  const dot2 = (pt, r, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * m, 0, Math.PI * 2);
    ctx.fill();
  };
  const limb = (ids, width) => {
    line(ids, width + 0.03, edge);
    line(ids, width, shell);
    dot2(p[ids[1]], width * 0.42, `rgb(${light})`);
  };

  limb([23, 25, 27], 0.12);
  limb([24, 26, 28], 0.12);
  limb([11, 13, 15], 0.09);

  // 胴体
  ctx.beginPath();
  [11, 12, 24, 23].forEach((id, i) => (i ? ctx.lineTo(p[id].x, p[id].y) : ctx.moveTo(p[id].x, p[id].y)));
  ctx.closePath();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 0.17 * m;
  ctx.stroke();
  ctx.strokeStyle = ctx.fillStyle = shell;
  ctx.lineWidth = 0.13 * m;
  ctx.stroke();
  ctx.fill();
  const core = { x: (p[11].x + p[12].x + p[23].x + p[24].x) / 4, y: (p[11].y + p[12].y) / 2 * 0.65 + (p[23].y + p[24].y) / 2 * 0.35 };
  dot2(core, 0.075, edge);
  dot2(core, 0.05, `rgb(${light})`);

  // 頭とバイザー
  dot2(p[0], 0.155, edge);
  dot2(p[0], 0.135, shell);
  ctx.shadowColor = `rgb(${light})`;
  ctx.shadowBlur = 0.12 * m;
  line([7, 8], 0.06, `rgb(${light})`);
  ctx.shadowBlur = 0;

  limb([12, 14, 16], 0.09);
  if (e.charge) { // 銃口が赤く光るのが、撃ってくる合図
    const r = (0.08 + 0.16 * e.charge) * m, g = ctx.createRadialGradient(p[16].x, p[16].y, 0, p[16].x, p[16].y, r);
    g.addColorStop(0, '#fff');
    g.addColorStop(0.35, `rgba(${light}, .95)`);
    g.addColorStop(1, `rgba(${light}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p[16].x, p[16].y, r, 0, Math.PI * 2);
    ctx.fill();
  } else {
    dot2(p[16], 0.06, edge);
  }
  ctx.restore();
}

// 画面の外にいるとき、敵のいる側に矢印を出す
export function drawEnemyArrow(ctx, e, w, h) {
  const x = e.side > 0 ? w - 22 : 22, y = h / 2;
  ctx.fillStyle = '#ff4b3a';
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + e.side * 14, y);
  ctx.lineTo(x - e.side * 12, y - 22);
  ctx.lineTo(x - e.side * 12, y + 22);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}
