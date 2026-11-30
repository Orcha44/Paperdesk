import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { startLocalServer } from '../scripts/server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
let browser;

before(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
after(async () => { await browser?.close(); });

async function start(t, options = {}) {
  const app = await startLocalServer({ root, port: 0, ...options });
  t.after(() => app.stop());
  return app;
}

async function context(t) {
  const value = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  t.after(() => value.close());
  return value;
}

async function health(app) {
  return (await fetch(`${app.url}_paperdesk/health`, { signal: AbortSignal.timeout(2000) })).json();
}

async function windows(app, count) {
  await expect.poll(async () => (await health(app)).lifecycle.windows, { timeout: 5000 }).toBe(count);
}

async function stopped(app) {
  await Promise.race([
    app.closed,
    delay(5000, null, { ref: false }).then(() => { throw new Error('The local server did not stop after its window closed.'); }),
  ]);
  await assert.rejects(fetch(`${app.url}_paperdesk/health`, { signal: AbortSignal.timeout(1000) }));
}

test('closing the last editor stops the server, removes its record, and keeps saved work', { timeout: 20000 }, async (t) => {
  await mkdir(path.join(root, 'tmp'), { recursive: true });
  const recordFile = path.join(root, 'tmp', `server-${randomUUID()}.json`);
  const app = await start(t, { recordFile });
  const profile = await context(t);
  const page = await profile.newPage();
  await page.goto(app.url);
  await page.getByRole('button', { name: 'Add your first text', exact: true }).click();
  await page.getByLabel('Text content', { exact: true }).fill('Saved before closing שלום');
  await page.getByLabel('Text content', { exact: true }).press('Tab');
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await windows(app, 1);
  await page.close();
  await stopped(app);
  await assert.rejects(access(recordFile), { code: 'ENOENT' });

  const reopened = await start(t, { port: app.port, recordFile: null });
  const next = await profile.newPage();
  await next.goto(reopened.url);
  await expect(next.getByRole('button', { name: /^Saved before closing שלום/ })).toBeVisible();
  await windows(reopened, 1);
  await next.close();
  await stopped(reopened);
});

test('refresh reconnects and another open editor keeps the server running', { timeout: 15000 }, async (t) => {
  const app = await start(t);
  const profile = await context(t);
  const first = await profile.newPage();
  await first.goto(app.url);
  await windows(app, 1);
  await first.reload();
  await windows(app, 1);
  const second = await profile.newPage();
  await second.goto(app.url);
  await windows(app, 2);
  await first.close();
  await windows(app, 1);
  // Outlive the close grace period with the remaining window still connected.
  await delay(2200);
  assert.equal((await health(app)).lifecycle.windows, 1);
  await second.close();
  await stopped(app);
});

test('canceling the browser close warning leaves the server running', { timeout: 15000 }, async (t) => {
  const app = await start(t);
  const profile = await context(t);
  const page = await profile.newPage();
  await page.goto(app.url);
  await page.getByRole('button', { name: 'Add your first text', exact: true }).click();
  await windows(app, 1);
  const dismissed = new Promise((resolve) => {
    page.once('dialog', async (dialog) => { assert.equal(dialog.type(), 'beforeunload'); await dialog.dismiss(); resolve(); });
  });
  await page.getByLabel('Text content', { exact: true }).fill('Still editing');
  await page.close({ runBeforeUnload: true });
  await dismissed;
  assert.equal(page.isClosed(), false);
  await windows(app, 1);
  await delay(2200);
  assert.equal((await health(app)).lifecycle.windows, 1);
  await page.close();
  await stopped(app);
});

test('the Stop script endpoint shuts down even with an editor still open', { timeout: 10000 }, async (t) => {
  const app = await start(t);
  const profile = await context(t);
  const page = await profile.newPage();
  await page.goto(app.url);
  await windows(app, 1);
  const { lifecycle } = await health(app);
  const response = await fetch(`${app.url}_paperdesk/stop`, { method: 'POST', headers: { Authorization: `Bearer ${lifecycle.token}` } });
  assert.equal(response.status, 200);
  await stopped(app);
});

test('invalid stop requests cannot terminate the editor server', { timeout: 10000 }, async (t) => {
  const app = await start(t);
  assert.equal((await fetch(`${app.url}_paperdesk/stop`)).status, 405);
  assert.equal((await fetch(`${app.url}_paperdesk/stop`, { method: 'POST' })).status, 403);
  const { lifecycle } = await health(app);
  assert.equal((await fetch(`${app.url}_paperdesk/stop`, { method: 'POST', headers: { Origin: 'https://example.com', Authorization: `Bearer ${lifecycle.token}` } })).status, 403);
  assert.equal((await fetch(`${app.url}_paperdesk/window?token=invalid`)).status, 403);
  assert.equal((await health(app)).lifecycle.windows, 0);
});

test('startup waits for a window and reopening can extend the close grace period', { timeout: 10000 }, async (t) => {
  const app = await start(t, { shutdownGraceMs: 100 });
  await delay(200);
  const { lifecycle } = await health(app);
  const stream = await fetch(`${app.url}_paperdesk/window?token=${lifecycle.token}`);
  await windows(app, 1);
  await stream.body.cancel();
  await windows(app, 0);
  const reserved = await fetch(`${app.url}_paperdesk/launch`, { method: 'POST', headers: { Authorization: `Bearer ${lifecycle.token}` } });
  assert.equal(reserved.status, 200);
  await delay(200);
  assert.equal((await health(app)).app, 'paperdesk');
});
