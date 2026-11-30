import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, closeSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { runtimeRevision } from './server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const url = 'http://127.0.0.1:5173/';
const identity = createHash('sha256').update(root).digest('hex').slice(0, 16);
const noBrowser = process.argv.includes('--no-browser');

async function running() {
  try {
    const response = await fetch(`${url}_paperdesk/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw new Error('occupied');
    const health = await response.json();
    if (health.app !== 'paperdesk' || health.workspace !== identity) throw new Error('occupied');
    return health;
  } catch (error) {
    if (error.message === 'occupied' || error instanceof SyntaxError) throw new Error('Port 5173 is in use by another app. Close that app and try again.');
    return false;
  }
}

function npm(command) {
  const result = spawnSync(process.platform === 'win32' ? 'cmd.exe' : 'npm',
    process.platform === 'win32' ? ['/d', '/s', '/c', `npm.cmd ${command}`] : command.split(' '),
    { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error(`Could not complete npm ${command}. Check the message above.`);
}

async function latest(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const times = await Promise.all(entries.map(async (entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? latest(target) : (await stat(target)).mtimeMs;
  }));
  return Math.max(0, ...times);
}

async function openEditorWindow() {
  if (process.platform === 'win32') {
    const runWindowsLauncher = async (command) => {
      const launcher = spawn('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; ${command}`], {
        windowsHide: true, stdio: 'ignore',
      });
      await new Promise((resolve, reject) => {
        launcher.once('error', reject);
        launcher.once('exit', (code) => code === 0 ? resolve() : reject(new Error('Windows could not open the editor window.')));
      });
    };
    const locations = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const browsers = [
      ...locations.map((location) => path.join(location, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...locations.map((location) => path.join(location, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ];
    for (const executable of browsers.filter(existsSync)) {
      try {
        // Explicit window style prevents inheriting a hidden/minimized launcher state.
        const quotedExecutable = executable.replace(/'/g, "''");
        await runWindowsLauncher(`Start-Process -FilePath '${quotedExecutable}' -ArgumentList @('--app=${url}', '--new-window', '--start-maximized') -WindowStyle Maximized`);
        console.log('Opened the Paperdesk window.');
        return;
      } catch { /* Try the next installed browser. */ }
    }
    // Wait for the Windows URL handler instead of exiting while it is starting.
    await runWindowsLauncher(`Start-Process -FilePath '${url}' -WindowStyle Maximized`);
    return;
  }
  const browser = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { browser.once('spawn', resolve); browser.once('error', reject); });
  browser.unref();
}

try {
  if (!existsSync(path.join(root, 'node_modules', '.bin', 'vite.cmd')) && !existsSync(path.join(root, 'node_modules', '.bin', 'vite'))) {
    console.log('Installing Paperdesk dependencies. Internet access is needed once.');
    npm('ci --cache .npm-cache');
  }
  const index = path.join(root, 'dist', 'index.html');
  const trackedInputs = ['package-lock.json', 'index.html', 'vite.config.ts', 'tsconfig.json', 'scripts/copy-pdf-assets.mjs', 'public/favicon.svg'];
  const inputs = Math.max(await latest(path.join(root, 'src')), ...await Promise.all(trackedInputs.map(async (file) => (await stat(path.join(root, file))).mtimeMs)));
  if (!existsSync(index) || inputs > (await stat(index)).mtimeMs) {
    console.log('Preparing Paperdesk…');
    npm('run build');
  }
  let current = await running();
  if (current && current.revision !== await runtimeRevision()) {
    console.log('Updating the local server…');
    const stopped = spawnSync(process.execPath, [path.join(root, 'scripts', 'stop-local.mjs')], { cwd: root, stdio: 'inherit', windowsHide: true });
    if (stopped.status !== 0) throw new Error('Could not update the running Paperdesk server.');
    for (let attempt = 0; attempt < 40; attempt++) {
      const health = await running();
      if (!health || health.pid !== current.pid) { current = health; break; }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (current && current.revision !== await runtimeRevision()) throw new Error('The previous server has not finished stopping. Please try again.');
  }
  if (!current) {
    const log = openSync(path.join(root, '.local-server.log'), 'a');
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'server.mjs')], {
      cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log],
    });
    child.unref();
    closeSync(log);
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      if (await running()) { ready = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!ready) throw new Error('The server did not start. Check .local-server.log in this folder.');
  }
  console.log(`Paperdesk is running at ${url}`);
  if (!noBrowser) {
    const health = await running();
    const reserved = await fetch(`${url}_paperdesk/launch`, {
      method: 'POST', headers: { Authorization: `Bearer ${health.lifecycle.token}` }, signal: AbortSignal.timeout(3000),
    });
    if (!reserved.ok) throw new Error('The local editor is not ready to open a window.');
    await openEditorWindow();
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
