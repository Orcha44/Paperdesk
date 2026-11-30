/** Keep the local server alive for as long as an editor window is open. */
export function connectLocalWindow() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) return;
  let connection: EventSource | null = null;
  let connecting = false;
  let generation = 0;

  const connect = async () => {
    if (connection || connecting) return;
    connecting = true;
    const attempt = ++generation;
    try {
      const response = await fetch('/_paperdesk/health', { cache: 'no-store', signal: AbortSignal.timeout(2000) });
      if (!response.ok) return;
      const health = await response.json();
      // A static host or the development server has no desktop lifecycle endpoint.
      if (attempt !== generation || health.app !== 'paperdesk' || health.lifecycle?.protocol !== 1
        || typeof health.lifecycle.token !== 'string') return;
      const stream = new EventSource(`/_paperdesk/window?token=${encodeURIComponent(health.lifecycle.token)}`);
      connection = stream;
      stream.addEventListener('shutdown', () => { stream.close(); if (connection === stream) connection = null; });
    } catch { /* The browser-only editor also works without a local server session. */ }
    finally { if (attempt === generation) connecting = false; }
  };

  window.addEventListener('pagehide', () => {
    generation++;
    connecting = false;
    connection?.close();
    connection = null;
  });
  window.addEventListener('pageshow', () => { void connect(); });
  void connect();
}
