(() => {
  'use strict';
  for (const m of ['pushState', 'replaceState']) {
    const orig = history[m];
    history[m] = function () {
      const res = orig.apply(this, arguments);
      window.dispatchEvent(new CustomEvent('tm-route-change', { detail: m }));
      return res;
    };
  }

  let isGenerating = false;
  window.addEventListener('tm-generating-state', e => {
    isGenerating = Boolean(e.detail);
  });

  const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
  const visDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  if (hiddenDesc?.get && visDesc?.get) {
    try {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get() { return isGenerating ? false : hiddenDesc.get.call(this); }
      });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get() { return isGenerating ? 'visible' : visDesc.get.call(this); }
      });
    } catch {}
  }

  document.addEventListener('visibilitychange', e => {
    if (isGenerating) e.stopImmediatePropagation();
  }, true);

  const pendingRafs = new Map();
  const origRaf = window.requestAnimationFrame?.bind(window);
  const origCancelRaf = window.cancelAnimationFrame?.bind(window);
  if (origRaf && origCancelRaf) {
    window.requestAnimationFrame = function (cb) {
      if (typeof cb !== 'function') return origRaf(cb);
      let id = 0;
      id = origRaf(ts => {
        pendingRafs.delete(id);
        cb(ts);
      });
      pendingRafs.set(id, cb);
      return id;
    };
    window.cancelAnimationFrame = function (id) {
      pendingRafs.delete(id);
      return origCancelRaf(id);
    };
    window.addEventListener('tm-wake-tick', () => {
      if (!pendingRafs.size) return;
      const batch = [...pendingRafs.entries()];
      pendingRafs.clear();
      const now = performance.now();
      for (const [id, cb] of batch) {
        origCancelRaf(id);
        try { cb(now); } catch {}
      }
    });
  }

  const SAVE_HOST_RE = /(?:clients6\.google\.com|drive\.googleapis\.com|generativelanguage\.googleapis\.com)/i;
  const SAVE_PATH_RE = /(?:Prompt|Save|Update|Create|Drive|files)/i;

  function emitNetSignal(url, method, ok, status = 0) {
    if (!url || !SAVE_HOST_RE.test(url)) return;
    const upper = (method || 'GET').toUpperCase();
    if (upper === 'GET' && ok) return;
    if (!ok || SAVE_PATH_RE.test(url)) {
      window.dispatchEvent(new CustomEvent('tm-save-network', {
        detail: { ok: Boolean(ok), status, method: upper, url: String(url).slice(0, 240) }
      }));
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input?.url || '');
      const method = init?.method || (typeof input === 'object' && input?.method) || 'GET';
      const p = origFetch.apply(this, arguments);
      if (url && SAVE_HOST_RE.test(url)) {
        p.then(
          res => emitNetSignal(url, method, res.ok, res.status),
          () => emitNetSignal(url, method, false, 0)
        );
      }
      return p;
    };
  }

  const XHR = window.XMLHttpRequest;
  if (XHR?.prototype) {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      this._tmMethod = method;
      this._tmUrl = typeof url === 'string' ? url : String(url || '');
      return origOpen.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      const url = this._tmUrl;
      if (url && SAVE_HOST_RE.test(url)) {
        const method = this._tmMethod || 'GET';
        this.addEventListener('load', () => {
          const ok = this.status >= 200 && this.status < 400;
          emitNetSignal(url, method, ok, this.status);
        }, { once: true });
        this.addEventListener('error', () => emitNetSignal(url, method, false, 0), { once: true });
      }
      return origSend.apply(this, arguments);
    };
  }
})();
