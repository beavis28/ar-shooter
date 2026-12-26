// 骨格の点（画面座標のpx）から、照準がどの部位に当たっているかを判定する。
// 番号はMediaPipe Poseの33点に対応: 0鼻 7,8耳 11,12肩 13,14肘 15,16手首 23,24腰 25,26膝 27,28足首
const LIMBS = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28]];
const TORSO = [11, 12, 24, 23];
const MIN_VISIBILITY = 0.5;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function segmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function insidePolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// 体の大きさの目安。横向きだと肩幅が縮むので、胴の長さも使う
function bodyScale(pts) {
  return Math.max(dist(pts[11], pts[12]), 0.6 * dist(mid(pts[11], pts[12]), mid(pts[23], pts[24])));
}

function head(pts) {
  const s = bodyScale(pts);
  return {
    x: (pts[0].x + pts[7].x + pts[8].x) / 3,
    y: (pts[0].y + pts[7].y + pts[8].y) / 3 - s * 0.05,
    r: Math.max(dist(pts[7], pts[8]) * 0.75, s * 0.34)
  };
}

export function hitPart(aim, pts) {
  const s = bodyScale(pts);
  const h = head(pts);
  if (dist(aim, h) <= h.r) return 'head';

  const torso = TORSO.map(i => pts[i]);
  if (insidePolygon(aim, torso)) return 'body';
  if (torso.some((p, i) => segmentDistance(aim, p, torso[(i + 1) % 4]) <= s * 0.16)) return 'body';

  const seen = i => pts[i].visibility === undefined || pts[i].visibility >= MIN_VISIBILITY;
  if (LIMBS.some(([a, b]) => seen(a) && seen(b) && segmentDistance(aim, pts[a], pts[b]) <= s * 0.18)) return 'limb';
  return null;
}

// 複数人いるときは、照準に当たっている人のうち手前（大きく写っている）を選ぶ
export function findTarget(aim, people) {
  return people
    .map(pts => ({ pts, part: hitPart(aim, pts), scale: bodyScale(pts) }))
    .filter(t => t.part)
    .sort((a, b) => b.scale - a.scale)[0] || null;
}

// 一番手前（大きく写っている）の人の胸元
export function chest(people) {
  const pts = people.reduce((a, b) => (bodyScale(b) > bodyScale(a) ? b : a));
  const top = mid(pts[11], pts[12]), bottom = mid(pts[23], pts[24]);
  return { x: top.x + (bottom.x - top.x) * 0.3, y: top.y + (bottom.y - top.y) * 0.3 };
}

export function bounds(pts) {
  const h = head(pts), pad = bodyScale(pts) * 0.2;
  const seen = pts.filter(p => p.visibility === undefined || p.visibility >= MIN_VISIBILITY);
  const xs = seen.map(p => p.x).concat(h.x - h.r, h.x + h.r);
  const ys = seen.map(p => p.y).concat(h.y - h.r * 1.2);
  const x = Math.min(...xs) - pad, y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

// 映像内の0..1座標 → object-fit: cover で表示した画面のpx座標
export function toScreen(landmarks, videoW, videoH, screenW, screenH) {
  const k = Math.max(screenW / videoW, screenH / videoH);
  const ox = (screenW - videoW * k) / 2, oy = (screenH - videoH * k) / 2;
  return landmarks.map(p => ({ x: p.x * videoW * k + ox, y: p.y * videoH * k + oy, visibility: p.visibility }));
}
