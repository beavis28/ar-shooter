'use strict';
// Mac版の入口。同じWi-Fi内やトンネル経由で遊ぶとき、手元で試すときに使う。
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Game } = require('./game');
const { createApi, MAX_BODY } = require('./api');

const PUBLIC = path.join(__dirname, 'public');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/hit.js': ['hit.js', 'text/javascript; charset=utf-8'],
  '/enemy.js': ['enemy.js', 'text/javascript; charset=utf-8'],
  '/bullets.js': ['bullets.js', 'text/javascript; charset=utf-8']
};
// 通信先の制限（CSP）はCloudflare版と同じ設定ファイルから読む
const CSP = /Content-Security-Policy: (.+)/.exec(fs.readFileSync(path.join(PUBLIC, '_headers'), 'utf8'))[1];

function createHandler(game, options) {
  const api = createApi(game, options);

  return (req, res) => {
    const pathname = req.url.split('?')[0];

    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      return readBody(req, text => {
        api(pathname.slice(5), text, cancel => res.on('close', cancel))
          .then(({ status, data }) => json(res, status, data));
      });
    }

    const file = Object.prototype.hasOwnProperty.call(FILES, pathname) && FILES[pathname];
    if (req.method !== 'GET' || !file) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP });
    fs.createReadStream(path.join(PUBLIC, file[0])).pipe(res);
  };
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req, done) {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', chunk => {
    text += chunk;
    if (text.length > MAX_BODY) req.destroy();
  });
  req.on('end', () => done(text));
}

function lanAddresses() {
  const nets = os.networkInterfaces();
  return Object.keys(nets)
    .reduce((all, name) => all.concat(nets[name]), [])
    .filter(n => (n.family === 'IPv4' || n.family === 4) && !n.internal && !n.address.startsWith('169.254.'))
    .map(n => n.address);
}

// スマホのブラウザはHTTPSでないとカメラを使えないため、LAN用の自己署名証明書を作る
function loadCertificate(ips) {
  const dir = path.join(__dirname, 'certs');
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const names = path.join(dir, 'names.txt');
  const san = ['DNS:localhost', 'IP:127.0.0.1'].concat(ips.map(ip => 'IP:' + ip)).join(',');
  const current = fs.existsSync(cert) && fs.existsSync(names) && fs.readFileSync(names, 'utf8') === san;
  if (!current) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365',
      '-keyout', key, '-out', cert, '-subj', '/CN=ar-shooter', '-addext', 'subjectAltName=' + san], { stdio: 'pipe' });
    fs.chmodSync(key, 0o600);
    fs.writeFileSync(names, san);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

function main() {
  const httpPort = Number(process.env.PORT) || 8080;
  const httpsPort = Number(process.env.HTTPS_PORT) || 8443;
  const handler = createHandler(new Game());

  // HTTPはこのMac（とCloudflareなどのトンネル）専用
  http.createServer(handler).listen(httpPort, '127.0.0.1', () => {
    console.log(`このMacから:   http://localhost:${httpPort}`);
  });

  const ips = lanAddresses();
  let credentials;
  try {
    credentials = loadCertificate(ips);
  } catch (e) {
    console.error('証明書を作れなかったため、スマホ用のHTTPSは起動しません:', e.message);
    return;
  }
  https.createServer(credentials, handler).listen(httpsPort, () => {
    ips.forEach(ip => console.log(`スマホから:    https://${ip}:${httpsPort}  （同じWi-Fi）`));
  });
}

if (require.main === module) main();
module.exports = { createHandler };
