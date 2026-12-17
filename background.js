// ais-newtab/background.js
const ACCOUNTS_SCRIPT_ID = 'accounts-sync';
const REDIRECT_SCRIPT_ID = 'google-redirect';
const NATIVE_NTP_URL = 'chrome://new-tab-page/';
const SESSIONS_KEY = 'tm_sessions';
const SESSIONS_AUTO_MARK_KEY = 'tm_sessions_auto_mark';
const ACTIVE_TICK_KEY = 'tm_active_session_tick';
const WARM_PAIRS_KEY = 'tm_warm_pairs';
const AUTO_SYNC_TABS_KEY = 'tm_auto_sync_tabs';
const STREAMING_TABS_KEY = 'tm_streaming_tabs';
const HEARTBEAT_ALARM = 'tm_session_heartbeat';
const GEN_KEEPALIVE_ALARM = 'tm_gen_keepalive';
const QUALIFY_MS = 30 * 60 * 1000;
const MAX_TICK_SLICE_MS = 5 * 60 * 1000;
const AUTO_SYNC_TIMEOUT_MS = 10000;
const MAX_GEN_KEEPALIVE_MS = 30 * 60 * 1000;

let warmCache = null;
let warmChain = Promise.resolve();
let autoSyncCache = null;
let autoSyncChain = Promise.resolve();
let streamingCache = null;
let streamingChain = Promise.resolve();
let newTabLauncherEnabled = null;
let permsReconciled = false;
let hasActiveTick = null;
let guideTabId = null;
let guidePendingUntil = 0;
let urlFocusTabId = null;
let urlFocusPendingUntil = 0;
let unfocusCloseTimer = 0;
let sessionChain = Promise.resolve();
const pendingWarmSwitch = new Map();
const readyLauncherTabs = new Set();

const withSessionLock = fn => {
  const next = sessionChain.then(fn, fn);
  sessionChain = next.catch(() => {});
  return next;
};

const withWarmLock = fn => {
  const next = warmChain.then(fn, fn);
  warmChain = next.catch(() => {});
  return next;
};

const withAutoSyncLock = fn => {
  const next = autoSyncChain.then(fn, fn);
  autoSyncChain = next.catch(() => {});
  return next;
};

const withStreamLock = fn => {
  const next = streamingChain.then(fn, fn);
  streamingChain = next.catch(() => {});
  return next;
};

async function loadWarmPairs() {
  if (warmCache) return warmCache;
  const res = await chrome.storage.session.get(WARM_PAIRS_KEY);
  const raw = res[WARM_PAIRS_KEY];
  warmCache = (raw && typeof raw === 'object' && raw.l2w && raw.w2l)
    ? { l2w: { ...raw.l2w }, w2l: { ...raw.w2l }, wWin: { ...(raw.wWin || {}) } }
    : { l2w: {}, w2l: {}, wWin: {} };
  return warmCache;
}

async function saveWarmPairs(pairs) {
  warmCache = pairs;
  await chrome.storage.session.set({ [WARM_PAIRS_KEY]: pairs });
}

async function loadAutoSyncTabs() {
  if (autoSyncCache) return autoSyncCache;
  const res = await chrome.storage.session.get(AUTO_SYNC_TABS_KEY);
  const raw = res[AUTO_SYNC_TABS_KEY];
  autoSyncCache = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? { ...raw } : {};
  return autoSyncCache;
}

async function saveAutoSyncTabs(map) {
  autoSyncCache = map;
  await chrome.storage.session.set({ [AUTO_SYNC_TABS_KEY]: map });
}

async function loadStreamingTabs() {
  if (streamingCache) return streamingCache;
  const res = await chrome.storage.session.get(STREAMING_TABS_KEY);
  const raw = res[STREAMING_TABS_KEY];
  streamingCache = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? { ...raw } : {};
  return streamingCache;
}

async function saveStreamingTabs(map) {
  streamingCache = map;
  await chrome.storage.session.set({ [STREAMING_TABS_KEY]: map });
}

function startTabKeepalive(tabId) {
  if (tabId == null) return Promise.resolve();
  return withStreamLock(async () => {
    const map = await loadStreamingTabs();
    map[String(tabId)] = Date.now();
    await saveStreamingTabs(map);
    chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
    chrome.alarms?.create(GEN_KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  });
}

function stopTabKeepalive(tabId, restoreDiscardable = true) {
  if (tabId == null) return Promise.resolve();
  return withStreamLock(async () => {
    const map = await loadStreamingTabs();
    const key = String(tabId);
    if (!(key in map)) return;
    delete map[key];
    await saveStreamingTabs(map);
    if (restoreDiscardable) chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
    if (!Object.keys(map).length) chrome.alarms?.clear(GEN_KEEPALIVE_ALARM).catch(() => {});
  });
}

function runGenerationKeepalive() {
  return withStreamLock(async () => {
    const map = await loadStreamingTabs();
    const keys = Object.keys(map);
    if (!keys.length) {
      chrome.alarms?.clear(GEN_KEEPALIVE_ALARM).catch(() => {});
      return;
    }

    const now = Date.now();
    let changed = false;

    for (const key of keys) {
      const tabId = Number(key);
      const startedAt = Number(map[key]) || 0;
      if (!Number.isInteger(tabId) || now - startedAt > MAX_GEN_KEEPALIVE_MS) {
        delete map[key];
        changed = true;
        if (Number.isInteger(tabId)) chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
        continue;
      }

      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || !tab.url?.startsWith('https://aistudio.google.com/')) {
        delete map[key];
        changed = true;
        if (tab) chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
        continue;
      }

      const win = tab.windowId != null ? await chrome.windows.get(tab.windowId).catch(() => null) : null;
      const browserInactive = !win || !win.focused || win.state === 'minimized' || !tab.active;
      if (!browserInactive) continue;

      const reply = await chrome.tabs.sendMessage(tabId, { type: 'GENERATION_WAKE_TICK', browserInactive: true }).catch(() => null);
      if (reply && reply.streaming === false) {
        delete map[key];
        changed = true;
        chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
      }
    }

    if (changed) {
      await saveStreamingTabs(map);
      if (!Object.keys(map).length) chrome.alarms?.clear(GEN_KEEPALIVE_ALARM).catch(() => {});
    }
  });
}

function trackAutoSyncTab(tabId) {
  if (tabId == null) return;
  const key = String(tabId);
  withAutoSyncLock(async () => {
    const map = await loadAutoSyncTabs();
    map[key] = Date.now() + AUTO_SYNC_TIMEOUT_MS;
    await saveAutoSyncTabs(map);
  });
  setTimeout(() => {
    withAutoSyncLock(async () => {
      const map = await loadAutoSyncTabs();
      if (!(key in map)) return;
      delete map[key];
      await saveAutoSyncTabs(map);
      chrome.tabs.remove(tabId).catch(() => {});
    });
  }, AUTO_SYNC_TIMEOUT_MS);
}

function untrackAutoSyncTab(tabId) {
  if (tabId == null) return;
  const key = String(tabId);
  return withAutoSyncLock(async () => {
    const map = await loadAutoSyncTabs();
    if (!(key in map)) return false;
    delete map[key];
    await saveAutoSyncTabs(map);
    return true;
  });
}

const isLauncherUrl = (url = '') =>
  /^(?:chrome|edge|brave|vivaldi|opera|chrome-search):\/\/(?:newtab|local-ntp)\b/i.test(url) ||
  url.startsWith(chrome.runtime.getURL('launcher.html'));

const isNtpOverrideTab = (url = '') =>
  /^(?:chrome|edge|brave|vivaldi|opera):\/\/newtab\/?$/i.test(url) ||
  url === chrome.runtime.getURL('launcher.html');

function extractPromptId(url = '') {
  try {
    const u = new URL(url);
    if (u.hostname !== 'aistudio.google.com') return null;
    const m = u.pathname.match(/(?:^|\/)prompts\/([^/?#]+)/i);
    if (!m) return null;
    const id = decodeURIComponent(m[1]);
    return (id === 'new_chat' || id === 'new') ? null : id;
  } catch {
    return null;
  }
}

function cleanPromptTitle(raw = '') {
  const cleaned = String(raw || '').replace(/\s*[|\-–]\s*Google AI Studio\s*$/i, '').trim();
  if (!cleaned || /^Google AI Studio$/i.test(cleaned)) return '';
  return cleaned;
}

async function readSessionsStore() {
  const res = await chrome.storage.local.get({ [SESSIONS_KEY]: {}, [SESSIONS_AUTO_MARK_KEY]: true });
  const sessions = (res[SESSIONS_KEY] && typeof res[SESSIONS_KEY] === 'object' && !Array.isArray(res[SESSIONS_KEY]))
    ? res[SESSIONS_KEY]
    : {};
  return { sessions, autoMark: res[SESSIONS_AUTO_MARK_KEY] !== false };
}

function mergeSession(sessions, id, patch, autoMark) {
  const prev = sessions[id] || {};
  const elapsed = (Number(prev.elapsed) || 0) + (Number(patch.addElapsed) || 0);
  const qualified = prev.qualified === true || patch.qualified === true || (autoMark && elapsed >= QUALIFY_MS);
  const next = {
    id,
    url: patch.url || prev.url || `https://aistudio.google.com/prompts/${encodeURIComponent(id)}`,
    title: patch.title || prev.title || 'Untitled prompt',
    elapsed,
    opens: (Number(prev.opens) || (prev.id ? 1 : 0)) + (Number(patch.addOpens) || 0),
    qualified,
    updatedAt: patch.updatedAt || prev.updatedAt || Date.now()
  };
  sessions[id] = next;
  return next;
}

async function commitActiveTick(keepRunning = true, now = Date.now()) {
  const tickRes = await chrome.storage.session.get(ACTIVE_TICK_KEY);
  const tick = tickRes[ACTIVE_TICK_KEY];
  if (!tick) {
    hasActiveTick = false;
    if (!keepRunning) chrome.alarms?.clear(HEARTBEAT_ALARM).catch(() => {});
    return null;
  }

  const rawDelta = Math.max(0, now - (Number(tick.startedAt) || now));
  const delta = Math.min(rawDelta, MAX_TICK_SLICE_MS);
  const { sessions, autoMark } = await readSessionsStore();
  mergeSession(sessions, tick.promptId, {
    url: tick.url,
    title: tick.title,
    addElapsed: delta,
    updatedAt: now
  }, autoMark);
  await chrome.storage.local.set({ [SESSIONS_KEY]: sessions });

  if (keepRunning) {
    const nextTick = { ...tick, startedAt: now };
    await chrome.storage.session.set({ [ACTIVE_TICK_KEY]: nextTick });
    hasActiveTick = true;
    return nextTick;
  }
  hasActiveTick = false;
  await chrome.storage.session.remove(ACTIVE_TICK_KEY);
  chrome.alarms?.clear(HEARTBEAT_ALARM).catch(() => {});
  return null;
}

async function isPopupOpen() {
  try {
    if (typeof chrome.runtime.getContexts === 'function') {
      const ctxs = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
      return ctxs.length > 0;
    }
  } catch {}
  return false;
}

async function syncActiveTracker(fromPopup = false) {
  return withSessionLock(async () => {
    const now = Date.now();
    const win = await chrome.windows.getLastFocused({ populate: false }).catch(() => null);
    if (!win || win.state === 'minimized') {
      await commitActiveTick(false, now);
      return null;
    }
    if (!win.focused && !fromPopup && !(await isPopupOpen())) {
      await commitActiveTick(false, now);
      return null;
    }

    const [activeTab] = await chrome.tabs.query({ active: true, windowId: win.id }).catch(() => []);
    const tabUrl = activeTab?.url || '';
    const promptId = extractPromptId(tabUrl);
    if (!activeTab?.id || !promptId) {
      await commitActiveTick(false, now);
      return null;
    }

    const title = cleanPromptTitle(activeTab.title);
    const tickRes = await chrome.storage.session.get(ACTIVE_TICK_KEY);
    const prevTick = tickRes[ACTIVE_TICK_KEY];

    if (prevTick && prevTick.promptId === promptId && prevTick.tabId === activeTab.id) {
      const updated = { ...prevTick, url: tabUrl, title: title || prevTick.title || '' };
      await chrome.storage.session.set({ [ACTIVE_TICK_KEY]: updated });
      hasActiveTick = true;
      if (title) {
        const { sessions, autoMark } = await readSessionsStore();
        mergeSession(sessions, promptId, { url: tabUrl, title, updatedAt: now }, autoMark);
        await chrome.storage.local.set({ [SESSIONS_KEY]: sessions });
      }
      chrome.alarms?.create(HEARTBEAT_ALARM, { periodInMinutes: 1 });
      return updated;
    }

    if (prevTick) await commitActiveTick(false, now);

    const { sessions, autoMark } = await readSessionsStore();
    const prevSession = sessions[promptId];
    const shouldCountOpen = !prevSession || (now - (Number(prevSession.updatedAt) || 0)) > 60000;
    mergeSession(sessions, promptId, {
      url: tabUrl,
      title,
      addOpens: shouldCountOpen ? 1 : 0,
      updatedAt: now
    }, autoMark);
    await chrome.storage.local.set({ [SESSIONS_KEY]: sessions });

    const nextTick = {
      tabId: activeTab.id,
      windowId: win.id,
      promptId,
      url: tabUrl,
      title,
      startedAt: now
    };
    await chrome.storage.session.set({ [ACTIVE_TICK_KEY]: nextTick });
    hasActiveTick = true;
    chrome.alarms?.create(HEARTBEAT_ALARM, { periodInMinutes: 1 });
    return nextTick;
  });
}

async function isNewTabLauncherEnabled() {
  if (newTabLauncherEnabled !== null) return newTabLauncherEnabled;
  const { tm_newtab_launcher } = await chrome.storage.local.get({ tm_newtab_launcher: true });
  newTabLauncherEnabled = tm_newtab_launcher !== false;
  return newTabLauncherEnabled;
}

async function getNewChatUrl(indexOverride = null) {
  let idx = indexOverride;
  if (idx == null) {
    const { tm_active_account_index } = await chrome.storage.local.get({ tm_active_account_index: 0 });
    idx = Number.isInteger(tm_active_account_index) ? tm_active_account_index : 0;
  }
  return idx > 0 ? `https://aistudio.google.com/u/${idx}/prompts/new_chat` : 'https://aistudio.google.com/prompts/new_chat';
}

async function notifyOpenOverlaysRefresh() {
  const tabs = await chrome.tabs.query({}).catch(() => []);
  for (const t of tabs) {
    const u = t.url || '';
    if (u.startsWith('https://aistudio.google.com/') || isLauncherUrl(u)) {
      chrome.tabs.sendMessage(t.id, { type: 'SHOW_SWITCHER_REFRESH' }).catch(() => {});
    }
  }
}

async function syncAccountsScript(triggerInitialSync = false) {
  const granted = await chrome.permissions.contains({ origins: ['https://accounts.google.com/*'] });
  const { tm_account_switcher, tw_accounts } = await chrome.storage.local.get({
    tm_account_switcher: null,
    tw_accounts: []
  });

  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [ACCOUNTS_SCRIPT_ID] }).catch(() => []);
  if (granted && tm_account_switcher === true) {
    if (!existing.length) {
      await chrome.scripting.registerContentScripts([{
        id: ACCOUNTS_SCRIPT_ID,
        matches: ['https://accounts.google.com/*'],
        js: ['accounts-sync.js'],
        runAt: 'document_start'
      }]).catch(() => {});
    }
    if (triggerInitialSync && (!Array.isArray(tw_accounts) || !tw_accounts.length)) {
      const target = await getNewChatUrl();
      const syncUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(target)}&tw_auto_sync=1`;
      const created = await chrome.tabs.create({ url: syncUrl, active: false }).catch(() => null);
      if (created?.id != null) trackAutoSyncTab(created.id);
    }
  } else if (existing.length) {
    await chrome.scripting.unregisterContentScripts({ ids: [ACCOUNTS_SCRIPT_ID] }).catch(() => {});
  }
}

async function reconcileSwitcherPermission() {
  const { tm_account_switcher } = await chrome.storage.local.get({ tm_account_switcher: null });
  if (tm_account_switcher === false) return false;
  const granted = await chrome.permissions.contains({ origins: ['https://accounts.google.com/*'] });
  if (!granted) return false;
  if (tm_account_switcher !== true) {
    await chrome.storage.local.set({ tm_account_switcher: true });
    await syncAccountsScript(true);
    notifyOpenOverlaysRefresh();
  }
  return true;
}

async function syncRedirectScript() {
  const granted = await chrome.permissions.contains({ origins: ['https://www.google.com/*'] });
  const { tm_google_redirect } = await chrome.storage.local.get({ tm_google_redirect: null });

  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [REDIRECT_SCRIPT_ID] }).catch(() => []);
  if (granted && tm_google_redirect === true) {
    if (!existing.length) {
      await chrome.scripting.registerContentScripts([{
        id: REDIRECT_SCRIPT_ID,
        matches: ['https://www.google.com/url*'],
        js: ['google-redirect.js'],
        runAt: 'document_start'
      }]).catch(() => {});
    }
  } else if (existing.length) {
    await chrome.scripting.unregisterContentScripts({ ids: [REDIRECT_SCRIPT_ID] }).catch(() => {});
  }
}

async function reconcileRedirectPermission() {
  const { tm_google_redirect } = await chrome.storage.local.get({ tm_google_redirect: null });
  if (tm_google_redirect === false) return false;
  const granted = await chrome.permissions.contains({ origins: ['https://www.google.com/*'] });
  if (!granted) return false;
  if (tm_google_redirect !== true) {
    await chrome.storage.local.set({ tm_google_redirect: true });
    await syncRedirectScript();
  }
  return true;
}

function reconcileOncePerWake() {
  if (permsReconciled) return;
  permsReconciled = true;
  reconcileSwitcherPermission();
  reconcileRedirectPermission();
}

function syncAllOptionalScripts() {
  permsReconciled = true;
  isNewTabLauncherEnabled();
  syncAccountsScript(false);
  reconcileSwitcherPermission();
  syncRedirectScript();
  reconcileRedirectPermission();
  syncActiveTracker();
  reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: false });
}

chrome.runtime.onInstalled.addListener(syncAllOptionalScripts);
chrome.runtime.onStartup.addListener(syncAllOptionalScripts);
chrome.windows.onFocusChanged.addListener(windowId => {
  reconcileOncePerWake();
  syncActiveTracker();
  handleWindowFocusForWarm(windowId);
});
chrome.windows.onBoundsChanged?.addListener(win => {
  if (!win?.id) return;
  loadWarmPairs().then(pairs => {
    if (Object.values(pairs.wWin || {}).includes(win.id)) return;
    if (win.state === 'minimized') {
      reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: false });
    } else if (win.focused) {
      reconcileWarmTabs({ rewarm: true, allowNoChromeFocus: false });
    }
  }).catch(() => {});
});
chrome.windows.onRemoved.addListener(() => {
  reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: true });
});
chrome.tabs.onActivated.addListener(() => {
  reconcileOncePerWake();
  syncActiveTracker();
  reconcileWarmTabs({ rewarm: true, allowNoChromeFocus: true });
});
chrome.tabs.onAttached.addListener(() => {
  reconcileWarmTabs({ rewarm: true, allowNoChromeFocus: true });
});
chrome.tabs.onDetached.addListener(() => {
  reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: true });
});
chrome.alarms?.onAlarm.addListener(alarm => {
  if (alarm?.name === HEARTBEAT_ALARM) syncActiveTracker();
  else if (alarm?.name === GEN_KEEPALIVE_ALARM) runGenerationKeepalive();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.tm_newtab_launcher) {
    newTabLauncherEnabled = changes.tm_newtab_launcher.newValue !== false;
  }
});

chrome.permissions.onAdded.addListener(async perms => {
  if (perms.origins?.some(o => o.includes('accounts.google.com'))) {
    await chrome.storage.local.set({ tm_account_switcher: true });
    await syncAccountsScript(true);
    notifyOpenOverlaysRefresh();
  }
  if (perms.origins?.some(o => o.includes('www.google.com'))) {
    await chrome.storage.local.set({ tm_google_redirect: true });
    await syncRedirectScript();
  }
});

chrome.permissions.onRemoved.addListener(async perms => {
  if (perms.origins?.some(o => o.includes('accounts.google.com'))) {
    await chrome.storage.local.set({ tm_account_switcher: false });
    await syncAccountsScript(false);
  }
  if (perms.origins?.some(o => o.includes('www.google.com'))) {
    await chrome.storage.local.set({ tm_google_redirect: false });
    await syncRedirectScript();
  }
});

async function closeWarmTarget(warmTabId, warmWinId = null) {
  if (warmWinId != null) {
    const win = await chrome.windows.get(warmWinId, { populate: true }).catch(() => null);
    if (win) {
      const otherTabs = (win.tabs || []).filter(t => t.id !== warmTabId);
      if (!otherTabs.length) {
        await chrome.windows.remove(warmWinId).catch(() => {});
        return;
      }
    }
  }
  if (warmTabId != null) {
    await chrome.tabs.remove(warmTabId).catch(() => {});
  }
}

async function isLauncherTabInActiveUse(launcherId, allowNoChromeFocus = false) {
  if (launcherId == null) return false;
  const tab = await chrome.tabs.get(launcherId).catch(() => null);
  if (!tab || !tab.active) return false;
  const url = tab.pendingUrl || tab.url || '';
  if (!isLauncherUrl(url)) return false;

  const win = tab.windowId != null
    ? await chrome.windows.get(tab.windowId).catch(() => null)
    : null;
  if (!win || win.state === 'minimized') return false;

  if (!win.focused && !(await isPopupOpen())) {
    if (!allowNoChromeFocus) return false;
    const allWins = await chrome.windows.getAll().catch(() => []);
    if (allWins.some(w => w.focused && w.id !== win.id)) return false;
  }
  return true;
}

async function canAutoRewarmTab(tab) {
  if (!tab?.id) return false;
  const url = tab.pendingUrl || tab.url || '';
  if (!isLauncherUrl(url)) return false;
  const { tm_prewarm_enabled, tm_newtab_launcher, tm_newtab_focus } = await chrome.storage.local.get({
    tm_prewarm_enabled: true,
    tm_newtab_launcher: true,
    tm_newtab_focus: 'prompt'
  });
  if (tm_prewarm_enabled === false) return false;
  if (url.startsWith(chrome.runtime.getURL('launcher.html?focus=1'))) return true;
  if (tm_newtab_launcher === false) return false;
  if (readyLauncherTabs.has(tab.id)) return true;
  return tm_newtab_focus === 'url' && isNtpOverrideTab(url);
}

function deletePairFrom(pairs, launcherId, warmId) {
  let changed = false;
  if (launcherId != null) {
    const lKey = String(launcherId);
    if (lKey in pairs.l2w) { delete pairs.l2w[lKey]; changed = true; }
  }
  if (warmId != null) {
    const wKey = String(warmId);
    if (wKey in pairs.w2l) { delete pairs.w2l[wKey]; changed = true; }
    if (wKey in pairs.wWin) { delete pairs.wWin[wKey]; changed = true; }
  }
  return changed;
}

async function reconcilePairsLocked(pairs, allowNoChromeFocus = true) {
  let changed = false;
  for (const [lKey, warmId] of Object.entries({ ...pairs.l2w })) {
    const launcherId = Number(lKey);
    const warmWinId = pairs.wWin?.[String(warmId)] ?? null;
    const warmTab = await chrome.tabs.get(warmId).catch(() => null);
    if (!warmTab) {
      if (deletePairFrom(pairs, launcherId, warmId)) changed = true;
      continue;
    }
    const active = await isLauncherTabInActiveUse(launcherId, allowNoChromeFocus);
    if (!active) {
      if (deletePairFrom(pairs, launcherId, warmId)) changed = true;
      await closeWarmTarget(warmId, warmWinId ?? warmTab.windowId);
    }
  }
  if (changed) await saveWarmPairs(pairs);
}

async function createWarmTabLocked(pairs, launcherTab, allowNoChromeFocus = true) {
  const launcherId = launcherTab?.id;
  if (launcherId == null) return null;

  await reconcilePairsLocked(pairs, allowNoChromeFocus);

  if (!(await isLauncherTabInActiveUse(launcherId, allowNoChromeFocus))) {
    return null;
  }

  const lKey = String(launcherId);
  if (pairs.l2w[lKey] != null) {
    const existingId = pairs.l2w[lKey];
    const existingTab = await chrome.tabs.get(existingId).catch(() => null);
    if (existingTab) return existingId;
    if (deletePairFrom(pairs, launcherId, existingId)) await saveWarmPairs(pairs);
  }

  const url = await getNewChatUrl();
  const winOpts = { url, type: 'normal', state: 'minimized' };
  if (launcherTab?.incognito) winOpts.incognito = true;

  const win = await chrome.windows.create(winOpts).catch(() => null);
  const created = win?.tabs?.[0] || null;
  if (!created?.id) {
    if (win?.id != null) await chrome.windows.remove(win.id).catch(() => {});
    return null;
  }
  if (win.state !== 'minimized') {
    chrome.windows.update(win.id, { state: 'minimized' }).catch(() => {});
  }

  if (!(await isLauncherTabInActiveUse(launcherId, allowNoChromeFocus))) {
    await closeWarmTarget(created.id, win.id);
    return null;
  }

  pairs.l2w[lKey] = created.id;
  pairs.w2l[String(created.id)] = launcherId;
  pairs.wWin[String(created.id)] = win.id;
  await saveWarmPairs(pairs);
  return created.id;
}

function reconcileWarmTabs({ rewarm = false, allowNoChromeFocus = true } = {}) {
  return withWarmLock(async () => {
    const pairs = await loadWarmPairs();
    await reconcilePairsLocked(pairs, allowNoChromeFocus);
    if (!rewarm) return;

    const win = await chrome.windows.getLastFocused({ populate: false }).catch(() => null);
    if (!win || win.state === 'minimized') return;
    if (!win.focused && !(await isPopupOpen())) return;

    const [activeTab] = await chrome.tabs.query({ active: true, windowId: win.id }).catch(() => []);
    if (!activeTab?.id || pairs.l2w[String(activeTab.id)] != null) return;
    if (!(await canAutoRewarmTab(activeTab))) return;

    await createWarmTabLocked(pairs, activeTab, allowNoChromeFocus);
  });
}

function handleWindowFocusForWarm(windowId) {
  clearTimeout(unfocusCloseTimer);
  unfocusCloseTimer = 0;

  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    unfocusCloseTimer = setTimeout(async () => {
      unfocusCloseTimer = 0;
      if (await isPopupOpen()) return;
      reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: false });
    }, 6000);
    return;
  }

  loadWarmPairs().then(pairs => {
    if (Object.values(pairs.wWin || {}).includes(windowId)) return;
    reconcileWarmTabs({ rewarm: true, allowNoChromeFocus: false });
  }).catch(() => {});
}

function popWarmFor(launcherId) {
  if (launcherId == null) return Promise.resolve(null);
  return withWarmLock(async () => {
    const pairs = await loadWarmPairs();
    const lKey = String(launcherId);
    const warmId = pairs.l2w[lKey] ?? null;
    const warmWinId = warmId != null ? (pairs.wWin?.[String(warmId)] ?? null) : null;
    if (warmId != null && deletePairFrom(pairs, launcherId, warmId)) {
      await saveWarmPairs(pairs);
    }
    return warmId != null ? { tabId: warmId, windowId: warmWinId } : null;
  });
}

function getWarmFor(launcherId) {
  if (launcherId == null) return Promise.resolve(null);
  return withWarmLock(async () => {
    const pairs = await loadWarmPairs();
    return pairs.l2w[String(launcherId)] ?? null;
  });
}

function moveWarmPairLocked(pairs, fromLauncherId, toLauncherId) {
  if (fromLauncherId == null || toLauncherId == null || fromLauncherId === toLauncherId) return false;
  const fromKey = String(fromLauncherId);
  const warmId = pairs.l2w[fromKey];
  if (warmId == null) return false;
  delete pairs.l2w[fromKey];
  pairs.l2w[String(toLauncherId)] = warmId;
  pairs.w2l[String(warmId)] = toLauncherId;
  return true;
}

function createWarmTab(launcherTab) {
  return withWarmLock(async () => {
    const pairs = await loadWarmPairs();
    return createWarmTabLocked(pairs, launcherTab, true);
  });
}

chrome.tabs.onCreated.addListener(async tab => {
  if (tab.id == null || tab.id === guideTabId || Date.now() < guidePendingUntil) return;
  const url = tab.pendingUrl || tab.url || '';
  if (!isNtpOverrideTab(url)) return;
  if (!(await isNewTabLauncherEnabled())) {
    chrome.tabs.update(tab.id, { url: NATIVE_NTP_URL }).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  const navUrl = info.url || tab?.url || '';
  if (pendingWarmSwitch.has(tabId) && info.status === 'complete' && navUrl.startsWith('https://aistudio.google.com/')) {
    const expectedIdx = pendingWarmSwitch.get(tabId);
    const m = navUrl.match(/^https:\/\/aistudio\.google\.com\/(?:u|b)\/(\d+)/);
    const actualIdx = m ? parseInt(m[1], 10) : 0;
    if (actualIdx === expectedIdx) pendingWarmSwitch.delete(tabId);
  }
  if (navUrl && !navUrl.startsWith('https://accounts.google.com/') && navUrl !== 'about:blank') {
    untrackAutoSyncTab(tabId).then(wasAutoSync => {
      if (wasAutoSync) chrome.tabs.remove(tabId).catch(() => {});
    });
  }

  if (info.url && !info.url.startsWith('https://aistudio.google.com/')) {
    stopTabKeepalive(tabId, true);
  }
  if (info.url && !isLauncherUrl(info.url)) {
    readyLauncherTabs.delete(tabId);
    reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: true });
  }
  if (!tab?.active || (!info.url && !info.title && info.status !== 'complete')) return;
  const isAiStudio = Boolean(tab.url?.startsWith('https://aistudio.google.com/'));
  if (!isAiStudio && hasActiveTick === false) return;
  syncActiveTracker();
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (tabId === guideTabId) { guideTabId = null; guidePendingUntil = 0; }
  if (tabId === urlFocusTabId) { urlFocusTabId = null; urlFocusPendingUntil = 0; }
  pendingWarmSwitch.delete(tabId);
  readyLauncherTabs.delete(tabId);
  untrackAutoSyncTab(tabId);
  reconcileWarmTabs({ rewarm: false, allowNoChromeFocus: true });
  stopTabKeepalive(tabId, false);
  chrome.storage.session.remove(`pending_${tabId}`).catch(() => {});
  withSessionLock(async () => {
    const tick = (await chrome.storage.session.get(ACTIVE_TICK_KEY))[ACTIVE_TICK_KEY];
    if (tick?.tabId === tabId) await commitActiveTick(false);
  });
});

chrome.commands.onCommand.addListener(cmd => {
  if (cmd === 'open-launcher') {
    chrome.tabs.create({ url: chrome.runtime.getURL('launcher.html?focus=1'), active: true });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const tab = sender.tab;
    switch (msg?.type) {
      case 'GENERATION_STARTED':
        await startTabKeepalive(tab?.id);
        return sendResponse({ ok: true });

      case 'GENERATION_STOPPED':
        await stopTabKeepalive(tab?.id, true);
        return sendResponse({ ok: true });

      case 'CHECK_SWITCHER_ENABLED':
        return sendResponse({ enabled: await reconcileSwitcherPermission() });

      case 'OPEN_FOOTER_GUIDE': {
        guidePendingUntil = Date.now() + 8000;
        const created = await chrome.tabs.create({ url: 'chrome://newtab', active: true });
        guideTabId = created.id;
        return sendResponse({ ok: true, tabId: created.id });
      }

      case 'CHECK_NTP_GUIDE': {
        const matchGuide = tab?.id != null && (tab.id === guideTabId || (guideTabId == null && Date.now() < guidePendingUntil));
        if (matchGuide) { guideTabId = null; guidePendingUntil = 0; }
        const matchUrlFocus = !matchGuide && tab?.id != null && (tab.id === urlFocusTabId || (urlFocusTabId == null && Date.now() < urlFocusPendingUntil));
        if (matchUrlFocus) { urlFocusTabId = null; urlFocusPendingUntil = 0; }
        return sendResponse({ showGuide: Boolean(matchGuide), skipPromptReopen: Boolean(matchUrlFocus) });
      }

      case 'REDIRECT_TO_NATIVE_NTP':
        if (tab?.id != null) {
          chrome.tabs.update(tab.id, { url: NATIVE_NTP_URL }).catch(() => {});
        }
        return sendResponse({ ok: true });

      case 'SYNC_ACCOUNTS_SCRIPT':
        await syncAccountsScript(Boolean(msg.triggerInitialSync));
        if (msg.notifyOverlays) notifyOpenOverlaysRefresh();
        return sendResponse({ ok: true });

      case 'SYNC_REDIRECT_SCRIPT':
        await syncRedirectScript();
        return sendResponse({ ok: true });

      case 'OPEN_BACKGROUND_TAB': {
        const opts = { url: msg.url, active: false };
        if (tab?.id != null) opts.openerTabId = tab.id;
        if (typeof tab?.index === 'number') opts.index = tab.index + 1;
        if (tab?.windowId != null) opts.windowId = tab.windowId;
        const created = await chrome.tabs.create(opts);
        if (created?.id != null && typeof msg.url === 'string' && msg.url.includes('tw_auto_sync=1')) {
          trackAutoSyncTab(created.id);
        }
        return sendResponse({ ok: true, tabId: created.id });
      }

      case 'CLOSE_SELF_TAB':
        if (tab?.id != null) {
          untrackAutoSyncTab(tab.id);
          chrome.tabs.remove(tab.id).catch(() => {});
        }
        return sendResponse({ ok: true });

      case 'SWITCH_WARM_ACCOUNT': {
        const warmId = tab?.id != null ? await getWarmFor(tab.id) : null;
        if (warmId != null) {
          const idx = Number.isInteger(msg.index) ? msg.index : 0;
          pendingWarmSwitch.set(warmId, idx);
          const url = await getNewChatUrl(idx);
          chrome.tabs.update(warmId, { url }).catch(() => { pendingWarmSwitch.delete(warmId); });
        }
        return sendResponse({ ok: true });
      }

      case 'CLEAR_WARM_SYSINST': {
        const warmId = tab?.id != null ? await getWarmFor(tab.id) : null;
        if (warmId != null) {
          chrome.tabs.sendMessage(warmId, { type: 'CLEAR_AUTO_SYSINST' }).catch(() => {});
        }
        return sendResponse({ ok: true });
      }

      case 'REOPEN_FOCUSED_LAUNCHER': {
        const createdId = await withWarmLock(async () => {
          const pairs = await loadWarmPairs();
          const opts = { url: chrome.runtime.getURL('launcher.html?focus=1'), active: true };
          if (typeof tab?.index === 'number') opts.index = tab.index;
          if (tab?.windowId != null) opts.windowId = tab.windowId;
          const created = await chrome.tabs.create(opts);
          if (created?.id != null) readyLauncherTabs.add(created.id);
          if (tab?.id != null && created?.id != null && moveWarmPairLocked(pairs, tab.id, created.id)) {
            await saveWarmPairs(pairs);
          }
          if (tab?.id != null) {
            readyLauncherTabs.delete(tab.id);
            chrome.tabs.remove(tab.id).catch(() => {});
          }
          return created?.id ?? null;
        });
        return sendResponse({ ok: true, tabId: createdId });
      }

      case 'REOPEN_URL_FOCUSED_LAUNCHER': {
        urlFocusPendingUntil = Date.now() + 4000;
        const createdId = await withWarmLock(async () => {
          const pairs = await loadWarmPairs();
          const opts = { active: true };
          if (typeof tab?.index === 'number') opts.index = tab.index;
          if (typeof tab?.windowId != null) opts.windowId = tab.windowId;
          const created = await chrome.tabs.create(opts);
          urlFocusTabId = created?.id ?? null;
          if (urlFocusTabId != null) readyLauncherTabs.add(urlFocusTabId);
          if (tab?.id != null && urlFocusTabId != null && moveWarmPairLocked(pairs, tab.id, urlFocusTabId)) {
            await saveWarmPairs(pairs);
          }
          if (tab?.id != null) {
            readyLauncherTabs.delete(tab.id);
            chrome.tabs.remove(tab.id).catch(() => {});
          }
          return urlFocusTabId;
        });
        return sendResponse({ ok: true, tabId: createdId });
      }

      case 'LAUNCHER_OPENED':
      case 'PREWARM_AISTUDIO': {
        const { tm_prewarm_enabled } = await chrome.storage.local.get({ tm_prewarm_enabled: true });
        if (tm_prewarm_enabled === false) return sendResponse({ ok: false, skipped: true });
        if (tab?.id != null) readyLauncherTabs.add(tab.id);
        return sendResponse({ ok: true, tabId: await createWarmTab(tab) });
      }

      case 'SUBMIT_FROM_LAUNCHER': {
        const launcherId = tab?.id;
        if (launcherId != null) readyLauncherTabs.delete(launcherId);
        const { tm_active_account_index } = await chrome.storage.local.get({ tm_active_account_index: 0 });
        const expectedAccountIndex = Number.isInteger(tm_active_account_index) ? tm_active_account_index : 0;
        const payload = {
          ...msg.payload,
          expectedAccountIndex,
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        };

        const warmEntry = launcherId != null ? await popWarmFor(launcherId) : null;
        let targetId = warmEntry?.tabId ?? null;
        if (targetId != null) {
          try {
            const warmTab = await chrome.tabs.get(targetId);
            if (tab?.windowId != null && warmTab.windowId !== tab.windowId) {
              const moveOpts = { windowId: tab.windowId };
              if (typeof tab.index === 'number') moveOpts.index = tab.index + 1;
              await chrome.tabs.move(targetId, moveOpts);
            }
            await chrome.tabs.update(targetId, { active: true });
            if (tab?.windowId != null) {
              await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
            }
          } catch {
            await closeWarmTarget(targetId, warmEntry?.windowId);
            targetId = null;
          }
        }
        if (targetId == null) {
          const createOpts = { url: await getNewChatUrl(expectedAccountIndex), active: true };
          if (tab?.windowId != null) createOpts.windowId = tab.windowId;
          if (typeof tab.index === 'number') createOpts.index = tab.index + 1;
          targetId = (await chrome.tabs.create(createOpts)).id;
        }

        const isSwitchingWarm = pendingWarmSwitch.delete(targetId);
        await chrome.storage.session.set({ [`pending_${targetId}`]: payload });
        if (!isSwitchingWarm) {
          chrome.tabs.sendMessage(targetId, { type: 'RUN_LAUNCH_PAYLOAD', payload }).catch(() => {});
        }
        if (launcherId != null && launcherId !== targetId) chrome.tabs.remove(launcherId).catch(() => {});
        return sendResponse({ ok: true, targetTabId: targetId });
      }

      case 'GET_PENDING_PAYLOAD': {
        if (tab?.id == null) return sendResponse({ payload: null });
        const key = `pending_${tab.id}`;
        const payload = (await chrome.storage.session.get(key))[key] || null;
        if (payload) await chrome.storage.session.remove(key);
        return sendResponse({ payload });
      }

      case 'CLEAR_PENDING_PAYLOAD':
        if (tab?.id != null) await chrome.storage.session.remove(`pending_${tab.id}`);
        return sendResponse({ ok: true });

      case 'GET_SESSIONS_STATE': {
        await syncActiveTracker(true);
        return sendResponse(await withSessionLock(async () => {
          const now = Date.now();
          const tick = await commitActiveTick(true, now);
          const { sessions, autoMark } = await readSessionsStore();
          return {
            sessions,
            autoMark,
            activePromptId: tick?.promptId || null,
            activeStartedAt: tick?.startedAt || null,
            now
          };
        }));
      }

      case 'TOGGLE_SESSION_MARK': {
        return sendResponse(await withSessionLock(async () => {
          const { sessions } = await readSessionsStore();
          const s = sessions[msg.id];
          if (!s) return { ok: false };
          s.qualified = !s.qualified;
          await chrome.storage.local.set({ [SESSIONS_KEY]: sessions });
          return { ok: true, qualified: s.qualified };
        }));
      }

      case 'SET_SESSIONS_AUTO_MARK': {
        return sendResponse(await withSessionLock(async () => {
          const enabled = Boolean(msg.enabled);
          await chrome.storage.local.set({ [SESSIONS_AUTO_MARK_KEY]: enabled });
          return { ok: true, autoMark: enabled };
        }));
      }

      case 'DELETE_SESSION': {
        return sendResponse(await withSessionLock(async () => {
          const { sessions } = await readSessionsStore();
          delete sessions[msg.id];
          await chrome.storage.local.set({ [SESSIONS_KEY]: sessions });
          return { ok: true };
        }));
      }

      case 'CLEAR_UNMARKED_SESSIONS': {
        return sendResponse(await withSessionLock(async () => {
          const tick = (await chrome.storage.session.get(ACTIVE_TICK_KEY))[ACTIVE_TICK_KEY];
          const { sessions } = await readSessionsStore();
          const kept = {};
          for (const [id, s] of Object.entries(sessions)) {
            if (s.qualified || id === tick?.promptId) kept[id] = s;
          }
          await chrome.storage.local.set({ [SESSIONS_KEY]: kept });
          return { ok: true };
        }));
      }

      case 'OPEN_SESSION_URL': {
        const targetId = msg.id;
        const targetUrl = msg.url;
        const tabs = await chrome.tabs.query({ url: 'https://aistudio.google.com/*' }).catch(() => []);
        const match = tabs.find(t => extractPromptId(t.url || '') === targetId);
        if (match?.id != null) {
          await chrome.tabs.update(match.id, { active: true }).catch(() => {});
          if (match.windowId != null) await chrome.windows.update(match.windowId, { focused: true }).catch(() => {});
        } else if (targetUrl) {
          await chrome.tabs.create({ url: targetUrl, active: true }).catch(() => {});
        }
        return sendResponse({ ok: true });
      }
    }
  })();
  return true;
});
