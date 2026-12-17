(() => {
  'use strict';
  if (!location.hostname.endsWith('google.com') || location.pathname !== '/url') return;

  const isGoogleHost = host => host === 'google.com' || host.endsWith('.google.com');

  const go = raw => {
    try {
      const u = new URL(raw);
      if (/^https?:$/.test(u.protocol) && (u.hostname !== location.hostname || u.pathname !== '/url')) {
        location.replace(u.href);
        return true;
      }
    } catch {}
    return false;
  };

  const run = () => {
    const p = new URLSearchParams(location.search);
    if (go(p.get('q') || p.get('url'))) return;
    const primary = document.querySelector('div.XNLerd > a[href]');
    if (primary && go(primary.href)) return;
    for (const a of document.querySelectorAll('a[href^="http"]')) {
      try {
        const u = new URL(a.href);
        if (!isGoogleHost(u.hostname) && go(u.href)) return;
      } catch {}
    }
  };

  run();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true });
  }
})();
