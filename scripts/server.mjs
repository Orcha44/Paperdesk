import http from 'node:http';
import path from 'node:path';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

const workspaceRoot = fileURLToPath(new URL('../', import.meta.url));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.otf': 'font/otf' };

export async function runtimeRevision() {
  return createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex').slice(0, 16);
}

export async function startLocalServer({ root = workspaceRoot, port = 5173, shutdownGraceMs = 2000,
  recordFile = port === 5173 ? path.join(root, '.local-server.json') : null } = {}) {
  const dist = path.join(root, 'dist');
  const identity = createHash('sha256').update(root).digest('hex').slice(0, 16);
  const revision = await runtimeRevision();
  const token = randomUUID();
  const windows = new Set();
  let shutdownTimer;
  let closing = false;
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });

  const cancelShutdown = () => { clearTimeout(shutdownTimer); shutdownTimer = undefined; };
  const scheduleShutdown = (delay = shutdownGraceMs) => {
    cancelShutdown();
    if (!closing && !windows.size) shutdownTimer = setTimeout(() => { void stop(); }, delay);
  };

  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-cache');
    const address = server.address();
    if (!address || closing) { response.writeHead(503); response.end('Paperdesk is stopping'); return; }
    const allowedHosts = [`127.0.0.1:${address.port}`, `localhost:${address.port}`];
    if (!allowedHosts.includes(request.headers.host)) { response.writeHead(403); response.end('Forbidden'); return; }
    const origin = request.headers.origin;
    if (origin && !allowedHosts.some((host) => origin === `http://${host}`)) { response.writeHead(403); response.end('Forbidden'); return; }
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.pathname.startsWith('/_paperdesk/')) {
        if (request.headers['sec-fetch-site'] === 'cross-site') { response.writeHead(403); response.end('Forbidden'); return; }
        if (url.pathname === '/_paperdesk/health' && request.method === 'GET') {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ app: 'paperdesk', workspace: identity, pid: process.pid, revision,
            lifecycle: { protocol: 1, token, windows: windows.size } }));
          return;
        }
        if (url.pathname === '/_paperdesk/window' && request.method === 'GET') {
          if (url.searchParams.get('token') !== token) { response.writeHead(403); response.end('Forbidden'); return; }
          cancelShutdown();
          windows.add(response);
          response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
          response.flushHeaders();
          response.write('retry: 500\n: editor connected\n\n');
          const heartbeat = setInterval(() => response.write(': still connected\n\n'), 15000);
          response.once('close', () => {
            clearInterval(heartbeat);
            windows.delete(response);
            scheduleShutdown();
          });
          return;
        }
        if (['/_paperdesk/stop', '/_paperdesk/launch'].includes(url.pathname)) {
          if (request.method !== 'POST') { response.writeHead(405, { Allow: 'POST' }); response.end(); return; }
          if (request.headers.authorization !== `Bearer ${token}`) { response.writeHead(403); response.end('Forbidden'); return; }
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ ok: true }));
          if (url.pathname === '/_paperdesk/stop') void stop();
          else {
            // Allow a double-click to open a new window during the close/reload grace period.
            cancelShutdown();
            if (!windows.size) scheduleShutdown(15000);
          }
          return;
        }
        response.writeHead(404); response.end('Not found'); return;
      }
      if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405); response.end(); return; }
      const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, '');
      const target = path.resolve(dist, relative || 'index.html');
      if (!target.startsWith(dist + path.sep) || (await stat(target)).isDirectory()) {
        response.writeHead(404); response.end('Not found'); return;
      }
      const content = await readFile(target);
      response.writeHead(200, { 'Content-Type': mime[path.extname(target).toLowerCase()] || 'application/octet-stream' });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch {
      if (!response.headersSent) response.writeHead(404);
      response.end('Not found');
    }
  });

  async function removeRecord() {
    if (!recordFile) return;
    try {
      const saved = JSON.parse(await readFile(recordFile, 'utf8'));
      if (saved.pid === process.pid && saved.workspace === identity) await unlink(recordFile);
    } catch (error) { if (error.code !== 'ENOENT') console.error('Could not clean up the local server record:', error.message); }
  }

  function stop() {
    if (closing) return closed;
    closing = true;
    cancelShutdown();
    for (const response of windows) {
      response.write('event: shutdown\ndata: stopped\n\n');
      response.end();
    }
    server.close();
    server.closeIdleConnections();
    const force = setTimeout(() => server.closeAllConnections(), 1500);
    force.unref();
    void closed.then(() => clearTimeout(force));
    return closed;
  }

  server.once('close', () => { void removeRecord().finally(() => resolveClosed()); });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const boundPort = server.address().port;
  try {
    if (recordFile) await writeFile(recordFile, JSON.stringify({ pid: process.pid, workspace: identity, port: boundPort }));
  } catch (error) { await stop(); throw error; }
  return { url: `http://127.0.0.1:${boundPort}/`, port: boundPort, closed, stop };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await startLocalServer();
    process.once('SIGINT', () => { void app.stop(); });
    process.once('SIGTERM', () => { void app.stop(); });
    console.log(`Paperdesk is ready at ${app.url}`);
    await app.closed;
    console.log('Paperdesk stopped.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
