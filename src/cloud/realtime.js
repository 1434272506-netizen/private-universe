// The database sends invalidations, so a snapshot can always recover any missed
// message. A dirty flag forces a second read if a write lands during a read.
const PARTIAL = Symbol('partial');

export function partialSnapshot(rows) {
  return { [PARTIAL]: rows };
}

export function createGardenSync(client, spaceId, loaders, onStatus) {
  const life = new AbortController();
  const sections = new Map(Object.entries(loaders).map(([name, load]) =>
    [name, { load, rows: [], listeners: new Set(), dirty: false, reading: null, loaded: false, failed: false }]));
  let channel, reconnectTimer, retryTimer, initialTimer, renewTimer;
  let joined = false, closed = false, paused = false;
  let finishInitial;
  const initialJoin = new Promise(resolve => { finishInitial = resolve; });
  const hasFailure = () => [...sections.values()].some(section => section.failed);
  const status = () => onStatus(!navigator.onLine ? 'offline' : joined && !hasFailure() ? 'connected' : 'reconnecting');

  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { void refreshAll(); }, 4000);
  }

  function refresh(name) {
    const section = sections.get(name);
    if (closed || paused || !section) return Promise.resolve(false);
    section.dirty = true;
    if (!section.reading) {
      section.reading = (async () => {
        try {
          let complete = true;
          while (section.dirty && !closed && !paused) {
            section.dirty = false;
            const loaded = await section.load(life.signal);
            if (closed || paused || section.dirty) continue;
            const isPartial = Boolean(loaded && typeof loaded === 'object' && PARTIAL in loaded);
            const rows = isPartial ? loaded[PARTIAL] : loaded;
            complete = !isPartial;
            section.loaded = true;
            if (JSON.stringify(section.rows) !== JSON.stringify(rows)) {
              section.rows = rows;
              for (const listener of section.listeners) listener(rows);
            }
          }
          if (closed || paused) return false;
          section.failed = !complete;
          if (!hasFailure()) clearTimeout(retryTimer);
          status();
          if (!complete) scheduleRetry();
          return complete;
        } catch {
          if (!closed && !paused) {
            section.failed = true;
            status();
            scheduleRetry();
          }
          return false;
        }
      })().finally(() => { section.reading = null; });
    }
    return section.reading;
  }

  async function refreshAll() {
    if (closed || paused || !navigator.onLine) return false;
    clearTimeout(retryTimer);
    const results = await Promise.all([...sections.keys()].map(refresh));
    if (closed || paused) return false;
    const ok = !results.includes(false) && !hasFailure();
    status();
    if (!ok) scheduleRetry();
    return ok;
  }

  function connect() {
    if (channel || closed || paused || !navigator.onLine) return;
    const active = client.channel(`garden:${spaceId}`, { config: { private: true } });
    channel = active;
    active.on('broadcast', { event: 'change' }, ({ payload }) => {
      if (channel === active && joined) void refresh(payload?.table);
    }).subscribe(state => {
      if (channel !== active || paused || closed) return;
      joined = state === 'SUBSCRIBED';
      status();
      if (joined) {
        clearTimeout(reconnectTimer);
        finishInitial();
        void refreshAll();
      } else if (state === 'CLOSED' || state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        // Give the SDK's own rejoin a chance, then create a fresh subscription.
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(restartConnection, state === 'CLOSED' ? 1000 : 8000);
      }
    });
  }

  async function disconnect() {
    channel = null;
    joined = false;
    clearTimeout(reconnectTimer);
    await client.removeAllChannels();
  }
  async function reconnect() {
    if (closed || paused || !navigator.onLine) return;
    await disconnect();
    connect();
    await refreshAll();
  }
  // The same tab may experience multiple connectivity events around a wake.
  let restart = null;
  function restartConnection() {
    if (!restart) restart = reconnect().catch(() => status()).finally(() => { restart = null; });
  }
  window.addEventListener('online', restartConnection, { signal: life.signal });
  window.addEventListener('offline', () => { joined = false; status(); }, { signal: life.signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !navigator.onLine || paused) return;
    if (!joined) restartConnection();
    else void refreshAll();
  }, { signal: life.signal });
  window.addEventListener('pagehide', event => {
    if (!event.persisted) { void close(); return; }
    paused = true;
    void disconnect().catch(() => {});
  }, { signal: life.signal });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    paused = false;
    restartConnection();
  }, { signal: life.signal });

  async function close() {
    if (closed) return;
    closed = true;
    life.abort();
    clearTimeout(retryTimer);
    clearTimeout(initialTimer);
    clearInterval(renewTimer);
    finishInitial();
    for (const section of sections.values()) section.listeners.clear();
    await disconnect().catch(() => {});
  }
  return {
    async start() {
      await client.realtime.setAuth();
      if (closed) return false;
      connect();
      initialTimer = setTimeout(finishInitial, 7000);
      await initialJoin;
      clearTimeout(initialTimer);
      const ready = await refreshAll();
      const usable = ready || [...sections.values()].every(section => section.loaded);
      if (usable) renewTimer = setInterval(() => { if (!document.hidden) void refresh('photos'); }, 40 * 60 * 1000);
      return usable;
    },
    close, refresh,
    get(name) { return sections.get(name).rows; },
    watch(name, listener) {
      const { listeners, rows } = sections.get(name);
      listeners.add(listener);
      listener(rows);
      return () => listeners.delete(listener);
    }
  };
}
