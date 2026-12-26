// 飛んでいる弾と着弾の火花。座標は画面のpx、時刻はperformance.now()のms。
const MINE = '255, 210, 63';
const THEIRS = '255, 75, 58';
const SPARK_MS = 350;

let bullets = [], sparks = [];

const lerp = (a, b, t) => a + (b - a) * t;

// 手前から奥へ: 最初は大きく速く、遠ざかるほど小さく遅く見える
export function shootOut(from, to, duration) {
  bullets.push({ from, to, duration, born: performance.now(), color: MINE, r0: 28, r1: 5, ease: t => 1 - (1 - t) ** 2 });
}

// 奥から手前へ: 近づくほど大きく速く見える
export function shootIn(from, to, duration) {
  bullets.push({ from, to, duration, born: performance.now(), color: THEIRS, r0: 4, r1: 70, ease: t => t ** 2 });
}

export function spark(at) {
  sparks.push({ at, born: performance.now(), angle: Math.random() * Math.PI });
}

export function clearBullets() {
  bullets = [];
  sparks = [];
}

export function drawBullets(ctx) {
  const now = performance.now();
  bullets = bullets.filter(b => now - b.born < b.duration);
  sparks = sparks.filter(s => now - s.born < SPARK_MS);

  for (const b of bullets) {
    const t = (now - b.born) / b.duration;
    // 尾を引かせる: 少し前の位置ほど薄く細く描く
    for (let i = 10; i >= 0; i--) {
      const past = t - i * 0.025;
      if (past < 0) continue;
      const k = b.ease(past), x = lerp(b.from.x, b.to.x, k), y = lerp(b.from.y, b.to.y, k);
      const r = lerp(b.r0, b.r1, k) * (1 - i * 0.07);
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 1.8);
      const alpha = i ? 0.35 * (1 - i / 11) : 1;
      glow.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
      glow.addColorStop(0.35, `rgba(${b.color}, ${alpha})`);
      glow.addColorStop(1, `rgba(${b.color}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, r * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const s of sparks) {
    const t = (now - s.born) / SPARK_MS;
    ctx.strokeStyle = `rgba(${MINE}, ${1 - t})`;
    ctx.lineWidth = 4 * (1 - t) + 1;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = s.angle + i * Math.PI / 5, inner = 10 + 40 * t, outer = 22 + 60 * t;
      ctx.moveTo(s.at.x + Math.cos(a) * inner, s.at.y + Math.sin(a) * inner);
      ctx.lineTo(s.at.x + Math.cos(a) * outer, s.at.y + Math.sin(a) * outer);
    }
    ctx.stroke();
  }
}
