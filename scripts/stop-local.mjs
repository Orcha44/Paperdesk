import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const record = path.join(root, '.local-server.json');
const identity = createHash('sha256').update(root).digest('hex').slice(0, 16);
try {
  const saved = JSON.parse(await readFile(record, 'utf8'));
  const response = await fetch('http://127.0.0.1:5173/_paperdesk/health', { signal: AbortSignal.timeout(2000) });
  const health = await response.json();
  if (health.app !== 'paperdesk' || health.workspace !== identity || health.pid !== saved.pid || saved.workspace !== identity) {
    throw new Error('The process does not belong to this Paperdesk workspace. Nothing was stopped.');
  }
  if (health.lifecycle?.protocol === 1 && typeof health.lifecycle.token === 'string') {
    const stopped = await fetch('http://127.0.0.1:5173/_paperdesk/stop', {
      method: 'POST', headers: { Authorization: `Bearer ${health.lifecycle.token}` }, signal: AbortSignal.timeout(3000),
    });
    if (!stopped.ok) throw new Error('The local server could not be stopped.');
  } else {
    // Support stopping a server left running by an earlier launcher version.
    process.kill(saved.pid);
    await unlink(record);
  }
  console.log('Paperdesk stopped. Your saved workspace is kept in your browser.');
} catch (error) {
  if (error.code === 'ENOENT' || error.cause?.code === 'ECONNREFUSED') console.log('Paperdesk is already stopped.');
  else { console.error(error.message); process.exitCode = 1; }
}
