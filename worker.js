// Cloudflare版の入口。public/ はCloudflareが直接配信し、/api/ だけがここに来る。
import { DurableObject } from 'cloudflare:workers';
import { Game } from './game.js';
import { createApi } from './api.js';

// 全ルームを1つのインスタンスのメモリで持つ。個人規模なら十分で、
// 常時動いても無料枠の稼働時間を超えない。再デプロイすると対戦中の部屋は消える。
export class Arena extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.api = createApi(new Game());
  }

  async fetch(request) {
    const name = new URL(request.url).pathname.slice('/api/'.length);
    const { status, data } = await this.api(name, await request.text(), cancel => {
      request.signal.addEventListener('abort', cancel);
    });
    return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
  }
}

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method !== 'POST' || !pathname.startsWith('/api/')) return new Response(null, { status: 404 });
    if (Number(request.headers.get('Content-Length')) > 1024) return new Response(null, { status: 413 });
    return env.ARENA.getByName('main', { locationHint: 'apac' }).fetch(request);
  }
};
