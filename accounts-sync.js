(() => {
  'use strict';
  if (location.hostname !== 'accounts.google.com') return;

  const isAutoSync = new URLSearchParams(location.search).get('tw_auto_sync') === '1';
  const isChooserPage = /\/AccountChooser\b/i.test(location.pathname) || isAutoSync;
  let closeScheduled = false;

  function scheduleAutoClose() {
    if (!isAutoSync || closeScheduled) return;
    closeScheduled = true;
    setTimeout(() => {
      chrome.runtime.sendMessage({ type: 'CLOSE_SELF_TAB' }).catch(() => {});
    }, 300);
  }

  function saveAccounts(accounts) {
    if (!accounts.length) return false;
    accounts.sort((a, b) => a.index - b.index);
    chrome.storage.local.set({ tw_accounts: accounts, tw_accounts_updated: Date.now() });
    scheduleAutoClose();
    return true;
  }

  function scrapeFromDOM() {
    const accounts = [];
    const seenEmails = new Set();
    const seenIndices = new Set();

    document.querySelectorAll('[data-authuser], [data-profileindex], a[href*="authuser="]').forEach(el => {
      let rawIndex = el.getAttribute('data-authuser') ?? el.getAttribute('data-profileindex');
      if (rawIndex === null && el.tagName === 'A' && el.href) {
        try { rawIndex = new URL(el.href, location.href).searchParams.get('authuser'); } catch {}
      }
      const index = rawIndex !== null ? parseInt(rawIndex, 10) : NaN;
      if (isNaN(index) || index < 0) return;

      const text = el.innerText || el.textContent || '';
      if (/\bsigned out\b/i.test(text)) return;

      const emailNode = (el.hasAttribute('data-identifier') || el.hasAttribute('data-email'))
        ? el
        : el.querySelector('[data-identifier], [data-email]');
      const emailAttr = emailNode?.getAttribute('data-identifier') || emailNode?.getAttribute('data-email');
      const match = emailAttr?.includes('@') ? emailAttr : text.match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/)?.[0];
      if (!match) return;

      const email = match.toLowerCase().trim();
      if (seenEmails.has(email) || seenIndices.has(index)) return;
      seenEmails.add(email);
      seenIndices.add(index);

      const nameEl = el.querySelector('.pGzURd, [jsname="V1ur5d"], [data-name], .Wki6Te, .F978id, .Y5SJQ');
      const name = nameEl && !nameEl.textContent.includes('@')
        ? nameEl.textContent.trim()
        : (text.split('\n').map(l => l.trim()).find(l => l && !l.includes('@') && !/signed out/i.test(l)) || email.split('@')[0]);

      accounts.push({ index, prefix: index === 0 ? '' : `/u/${index}`, email, name });
    });

    return accounts;
  }

  async function fetchListAccounts() {
    try {
      const res = await fetch(
        'https://accounts.google.com/ListAccounts?gpsia=1&source=ChromiumBrowser&json=standard',
        { method: 'POST', credentials: 'include' }
      );
      if (!res.ok) return [];
      const data = JSON.parse((await res.text()).replace(/^\)\]\}'\s*/, ''));
      const list = Array.isArray(data?.[1]) ? data[1] : [];

      const accounts = [];
      const seen = new Set();
      let activeIndex = 0;

      for (const entry of list) {
        if (!Array.isArray(entry)) continue;
        const email = typeof entry[3] === 'string' ? entry[3].toLowerCase().trim() : '';
        if (!email || !email.includes('@')) continue;
        if (entry[14] === 1 || entry[14] === true || entry[9] === 0 || seen.has(email)) continue;
        seen.add(email);

        const name = (typeof entry[2] === 'string' && entry[2].trim()) ? entry[2].trim() : email.split('@')[0];
        const index = activeIndex++;
        accounts.push({ index, prefix: index === 0 ? '' : `/u/${index}`, email, name });
      }
      return accounts;
    } catch {
      return [];
    }
  }

  const trySyncFromDOM = () => saveAccounts(scrapeFromDOM());

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', trySyncFromDOM, { once: true });
  else trySyncFromDOM();

  if (isChooserPage) {
    let settleTimer = 0;
    const obs = new MutationObserver(() => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (trySyncFromDOM()) obs.disconnect();
      }, 150);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });

    setTimeout(async () => {
      clearTimeout(settleTimer);
      obs.disconnect();
      if (!closeScheduled && !trySyncFromDOM()) {
        if (!saveAccounts(await fetchListAccounts())) scheduleAutoClose();
      }
    }, 1200);
  }
})();
