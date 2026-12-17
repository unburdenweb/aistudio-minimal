// ais-newtab/popup.js
(() => {
  'use strict';

  const { STORAGE_KEYS } = window.AI_STUDIO_EXT;
  const HIDE_HINTS_KEY = 'tm_popup_hide_hints';
  const FOOTER_DISMISSED_CACHE = 'tm_popup_footer_dismissed';
  const POPUP_TAB_KEY = 'tm_popup_active_tab';
  const SORT_KEY = 'tm_popup_sessions_sort';

  /* ==========================================================================
     TAB NAVIGATION
     ========================================================================== */
  const tabSettingsBtn = document.getElementById('tabSettingsBtn');
  const tabSessionsBtn = document.getElementById('tabSessionsBtn');
  const panelSettings = document.getElementById('panelSettings');
  const panelSessions = document.getElementById('panelSessions');
  let activeTab = 'settings';
  let sessionsTickTimer = 0;

  function setPopupTab(tab) {
    activeTab = tab === 'sessions' ? 'sessions' : 'settings';
    try { localStorage.setItem(POPUP_TAB_KEY, activeTab); } catch {}
    const isSessions = activeTab === 'sessions';
    tabSettingsBtn.setAttribute('aria-selected', String(!isSessions));
    tabSessionsBtn.setAttribute('aria-selected', String(isSessions));
    panelSettings.hidden = isSessions;
    panelSessions.hidden = !isSessions;
    if (isSessions) {
      loadSessionsState();
      if (!sessionsTickTimer) sessionsTickTimer = setInterval(renderLiveSessionTick, 1000);
    } else if (sessionsTickTimer) {
      clearInterval(sessionsTickTimer);
      sessionsTickTimer = 0;
    }
  }

  try {
    if (localStorage.getItem(POPUP_TAB_KEY) === 'sessions') activeTab = 'sessions';
  } catch {}

  tabSettingsBtn.addEventListener('click', () => setPopupTab('settings'));
  tabSessionsBtn.addEventListener('click', () => setPopupTab('sessions'));

  /* ==========================================================================
     SETTINGS TAB
     ========================================================================== */
  const switches = [
    ['newTabLauncherToggle', STORAGE_KEYS.newTabLauncher, true],
    ['directOverlayToggle', STORAGE_KEYS.directOverlay, true],
    ['prewarmToggle', STORAGE_KEYS.prewarm, true],
    ['autoExpandThinkingToggle', STORAGE_KEYS.autoExpandThinking, true],
    ['autoCloseCodeblocksToggle', STORAGE_KEYS.autoCloseCodeblocks, true],
    ['codeblockPasteToggle', STORAGE_KEYS.codeblockPaste, true],
    ['sidebarCollapseToggle', STORAGE_KEYS.sidebarCollapse, true],
    ['easterEggsToggle', STORAGE_KEYS.easterEggs, false]
  ];

  const autoSysInstBtn = document.getElementById('autoSysInstToggle');
  const sysInstBox = document.getElementById('sysInstBox');
  const sysInstInput = document.getElementById('sysInstInput');
  const sysInstStatus = document.getElementById('sysInstStatus');
  const sysInstClearBtn = document.getElementById('sysInstClearBtn');
  let sysInstSaveTimer = 0;
  let sysInstDirty = false;

  const toggleHintsBtn = document.getElementById('toggleHints');
  const applyHints = hidden => {
    document.body.classList.toggle('hide-hints', hidden);
    toggleHintsBtn.textContent = hidden ? 'Show hints' : 'Hide hints';
  };

  let hintsHidden = false;
  try { hintsHidden = localStorage.getItem(HIDE_HINTS_KEY) === '1'; } catch {}
  applyHints(hintsHidden);

  toggleHintsBtn.addEventListener('click', () => {
    hintsHidden = !hintsHidden;
    try { localStorage.setItem(HIDE_HINTS_KEY, hintsHidden ? '1' : '0'); } catch {}
    applyHints(hintsHidden);
  });

  const setupCard = document.getElementById('footerGuideCard');
  let footerDismissed = false;
  let launcherEnabled = true;

  const updateSetupVisibility = () => {
    setupCard.hidden = footerDismissed || !launcherEnabled;
  };
  const setSetupHidden = hidden => {
    footerDismissed = hidden;
    updateSetupVisibility();
    try { localStorage.setItem(FOOTER_DISMISSED_CACHE, hidden ? '1' : '0'); } catch {}
  };
  try {
    if (localStorage.getItem(FOOTER_DISMISSED_CACHE) === '1') {
      footerDismissed = true;
      setupCard.hidden = true;
    }
  } catch {}

  const focusBtn = document.getElementById('newTabFocusToggle');
  const prewarmBtn = document.getElementById('prewarmToggle');
  const syncLauncherDependents = on => {
    launcherEnabled = on;
    focusBtn.disabled = !on;
    prewarmBtn.disabled = !on;
    updateSetupVisibility();
  };

  const renderSwitch = (btn, on) => {
    btn.setAttribute('aria-checked', String(on));
    btn.querySelector('.switch-state').textContent = on ? 'On' : 'Off';
  };

  const renderFocus = mode => {
    const isPrompt = mode !== 'url';
    focusBtn.setAttribute('aria-checked', String(isPrompt));
    focusBtn.querySelector('.switch-state').textContent = isPrompt ? 'Prompt' : 'URL';
    focusBtn.querySelector('.btn-hint').textContent = isPrompt ? 'Cursor starts in prompt bar' : 'Cursor starts in URL bar';
  };

  const switcherBtn = document.getElementById('accountSwitcherToggle');
  const redirectBtn = document.getElementById('googleRedirectToggle');
  let hasAccountPerm = false;
  let hasRedirectPerm = false;

  const defaults = Object.fromEntries(switches.map(([, k, d]) => [k, d]));
  defaults[STORAGE_KEYS.newTabFocus] = 'prompt';
  defaults[STORAGE_KEYS.footerGuideDismissed] = false;
  defaults[STORAGE_KEYS.autoSystemInstructions] = false;
  defaults[STORAGE_KEYS.systemInstructionsText] = '';
  defaults[STORAGE_KEYS.accountSwitcher] = null;
  defaults[STORAGE_KEYS.googleRedirect] = null;

  const updateSysInstStatus = (stateLabel = 'Saved') => {
    const len = sysInstInput.value.trim().length;
    sysInstClearBtn.disabled = sysInstInput.value.length === 0;
    sysInstStatus.textContent = len ? `${len} chars · ${stateLabel}` : 'Empty — nothing injected';
  };

  const flushSysInstText = () => {
    clearTimeout(sysInstSaveTimer);
    sysInstSaveTimer = 0;
    if (!sysInstDirty) return;
    sysInstDirty = false;
    chrome.storage.local.set({ [STORAGE_KEYS.systemInstructionsText]: sysInstInput.value });
    updateSysInstStatus('Saved');
  };

  chrome.storage.local.get(defaults, async res => {
    setSetupHidden(res[STORAGE_KEYS.footerGuideDismissed] === true);

    switches.forEach(([id, key, def]) => {
      const btn = document.getElementById(id);
      renderSwitch(btn, def ? res[key] !== false : res[key] === true);
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('aria-checked') !== 'true';
        renderSwitch(btn, next);
        chrome.storage.local.set({ [key]: next });
        if (key === STORAGE_KEYS.newTabLauncher) syncLauncherDependents(next);
      });
    });

    syncLauncherDependents(res[STORAGE_KEYS.newTabLauncher] !== false);

    const sysInstOn = res[STORAGE_KEYS.autoSystemInstructions] === true;
    renderSwitch(autoSysInstBtn, sysInstOn);
    sysInstBox.hidden = !sysInstOn;
    sysInstInput.value = typeof res[STORAGE_KEYS.systemInstructionsText] === 'string'
      ? res[STORAGE_KEYS.systemInstructionsText]
      : '';
    updateSysInstStatus('Saved');

    autoSysInstBtn.addEventListener('click', () => {
      const next = autoSysInstBtn.getAttribute('aria-checked') !== 'true';
      renderSwitch(autoSysInstBtn, next);
      sysInstBox.hidden = !next;
      chrome.storage.local.set({ [STORAGE_KEYS.autoSystemInstructions]: next });
      if (next && !sysInstInput.value.trim()) sysInstInput.focus();
    });

    sysInstInput.addEventListener('input', () => {
      sysInstDirty = true;
      updateSysInstStatus('Saving...');
      clearTimeout(sysInstSaveTimer);
      sysInstSaveTimer = setTimeout(flushSysInstText, 180);
    });
    sysInstInput.addEventListener('change', flushSysInstText);
    sysInstInput.addEventListener('blur', flushSysInstText);
    window.addEventListener('pagehide', flushSysInstText);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushSysInstText();
    });

    sysInstClearBtn.addEventListener('click', () => {
      clearTimeout(sysInstSaveTimer);
      sysInstSaveTimer = 0;
      sysInstDirty = false;
      sysInstInput.value = '';
      chrome.storage.local.set({ [STORAGE_KEYS.systemInstructionsText]: '' });
      updateSysInstStatus('Saved');
      sysInstInput.focus();
    });

    renderFocus(res[STORAGE_KEYS.newTabFocus]);
    focusBtn.addEventListener('click', () => {
      const next = focusBtn.getAttribute('aria-checked') === 'true' ? 'url' : 'prompt';
      renderFocus(next);
      chrome.storage.local.set({ [STORAGE_KEYS.newTabFocus]: next });
    });

    hasAccountPerm = await chrome.permissions.contains({ origins: ['https://accounts.google.com/*'] });
    const shouldSwitcherBeOn = hasAccountPerm && res[STORAGE_KEYS.accountSwitcher] !== false;
    if (shouldSwitcherBeOn && res[STORAGE_KEYS.accountSwitcher] !== true) {
      await chrome.storage.local.set({ [STORAGE_KEYS.accountSwitcher]: true });
      chrome.runtime.sendMessage({ type: 'SYNC_ACCOUNTS_SCRIPT', triggerInitialSync: true, notifyOverlays: true }).catch(() => {});
    }
    renderSwitch(switcherBtn, shouldSwitcherBeOn);

    hasRedirectPerm = await chrome.permissions.contains({ origins: ['https://www.google.com/*'] });
    const shouldRedirectBeOn = hasRedirectPerm && res[STORAGE_KEYS.googleRedirect] !== false;
    if (shouldRedirectBeOn && res[STORAGE_KEYS.googleRedirect] !== true) {
      await chrome.storage.local.set({ [STORAGE_KEYS.googleRedirect]: true });
      chrome.runtime.sendMessage({ type: 'SYNC_REDIRECT_SCRIPT' }).catch(() => {});
    }
    renderSwitch(redirectBtn, shouldRedirectBeOn);
  });

  switcherBtn.addEventListener('click', () => {
    const turningOn = switcherBtn.getAttribute('aria-checked') !== 'true';
    if (!turningOn) {
      renderSwitch(switcherBtn, false);
      chrome.storage.local.set({ [STORAGE_KEYS.accountSwitcher]: false });
      chrome.runtime.sendMessage({ type: 'SYNC_ACCOUNTS_SCRIPT' }).catch(() => {});
      return;
    }

    if (hasAccountPerm) {
      renderSwitch(switcherBtn, true);
      chrome.storage.local.set({ [STORAGE_KEYS.accountSwitcher]: true });
      chrome.runtime.sendMessage({ type: 'SYNC_ACCOUNTS_SCRIPT', triggerInitialSync: true, notifyOverlays: true }).catch(() => {});
      return;
    }

    chrome.storage.local.set({ [STORAGE_KEYS.accountSwitcher]: null });
    chrome.permissions.request({ origins: ['https://accounts.google.com/*'] }, granted => {
      hasAccountPerm = Boolean(granted);
      chrome.storage.local.set({ [STORAGE_KEYS.accountSwitcher]: Boolean(granted) });
      renderSwitch(switcherBtn, Boolean(granted));
      if (granted) {
        chrome.runtime.sendMessage({ type: 'SYNC_ACCOUNTS_SCRIPT', triggerInitialSync: true, notifyOverlays: true }).catch(() => {});
      }
    });
  });

  redirectBtn.addEventListener('click', () => {
    const turningOn = redirectBtn.getAttribute('aria-checked') !== 'true';
    if (!turningOn) {
      renderSwitch(redirectBtn, false);
      chrome.storage.local.set({ [STORAGE_KEYS.googleRedirect]: false });
      chrome.runtime.sendMessage({ type: 'SYNC_REDIRECT_SCRIPT' }).catch(() => {});
      return;
    }

    if (hasRedirectPerm) {
      renderSwitch(redirectBtn, true);
      chrome.storage.local.set({ [STORAGE_KEYS.googleRedirect]: true });
      chrome.runtime.sendMessage({ type: 'SYNC_REDIRECT_SCRIPT' }).catch(() => {});
      return;
    }

    chrome.storage.local.set({ [STORAGE_KEYS.googleRedirect]: null });
    chrome.permissions.request({ origins: ['https://www.google.com/*'] }, granted => {
      hasRedirectPerm = Boolean(granted);
      chrome.storage.local.set({ [STORAGE_KEYS.googleRedirect]: Boolean(granted) });
      renderSwitch(redirectBtn, Boolean(granted));
      if (granted) {
        chrome.runtime.sendMessage({ type: 'SYNC_REDIRECT_SCRIPT' }).catch(() => {});
      }
    });
  });

  document.getElementById('dismissFooterGuide').addEventListener('click', () => {
    setSetupHidden(true);
    chrome.storage.local.set({ [STORAGE_KEYS.footerGuideDismissed]: true });
  });

  document.getElementById('showFooterGuide').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_FOOTER_GUIDE' }).catch(() => {});
    window.close();
  });

  document.getElementById('openLauncher').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('launcher.html?focus=1'), active: true });
    window.close();
  });

  document.getElementById('toggleMenus').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_MENUS' }).catch(() => {});
    window.close();
  });

  /* ==========================================================================
     SESSIONS TAB (100% Extension-Side)
     ========================================================================== */
  const sessionsLiveDot = document.getElementById('sessionsLiveDot');
  const liveStrip = document.getElementById('liveStrip');
  const liveName = document.getElementById('liveName');
  const liveClock = document.getElementById('liveClock');
  const sortSeg = document.getElementById('sortSeg');
  const filterStarBtn = document.getElementById('filterStarBtn');
  const clearUnmarkedBtn = document.getElementById('clearUnmarkedBtn');
  const sessionSearch = document.getElementById('sessionSearch');
  const sessionList = document.getElementById('sessionList');
  const sessionsCountLabel = document.getElementById('sessionsCountLabel');
  const autoMarkBtn = document.getElementById('autoMarkBtn');

  let trackerState = {
    sessions: {},
    autoMark: true,
    activePromptId: null,
    activeStartedAt: null,
    fetchedAt: Date.now()
  };
  let sortMode = 'important';
  let starOnly = false;
  let searchQuery = '';

  try {
    const savedSort = localStorage.getItem(SORT_KEY);
    if (['important', 'time', 'recent'].includes(savedSort)) sortMode = savedSort;
  } catch {}

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return h
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function formatAgo(ts) {
    if (!ts) return '';
    const mins = Math.floor(Math.max(0, Date.now() - ts) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return `${Math.floor(days / 30)}mo ago`;
  }

  function getLiveElapsed(session) {
    if (!session) return 0;
    const base = Number(session.elapsed) || 0;
    if (session.id === trackerState.activePromptId && trackerState.activeStartedAt) {
      return base + Math.max(0, Date.now() - trackerState.fetchedAt);
    }
    return base;
  }

  function importanceScore(s, now) {
    const mins = getLiveElapsed(s) / 60000;
    const opens = Number(s.opens) || 1;
    const ageHours = Math.max(0, (now - (s.updatedAt || now)) / 3600000);
    const recency = 1 / (1 + ageHours / 48);
    return (mins * 2 + opens * 2.5) * (0.5 + 0.5 * recency);
  }

  function sortSessions(list) {
    const now = Date.now();
    return list.sort((a, b) => {
      if (sortMode === 'time') {
        return getLiveElapsed(b) - getLiveElapsed(a) || (b.updatedAt || 0) - (a.updatedAt || 0);
      }
      if (sortMode === 'recent') {
        if (a.id === trackerState.activePromptId) return -1;
        if (b.id === trackerState.activePromptId) return 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      }
      if (Boolean(a.qualified) !== Boolean(b.qualified)) return a.qualified ? -1 : 1;
      return importanceScore(b, now) - importanceScore(a, now);
    });
  }

  function renderSessionsUI() {
    const active = trackerState.activePromptId ? trackerState.sessions[trackerState.activePromptId] : null;
    const isQualified = Boolean(active?.qualified);

    sessionsLiveDot.classList.toggle('is-active', Boolean(active));
    sessionsLiveDot.classList.toggle('is-star', isQualified);

    liveStrip.classList.toggle('is-tracking', Boolean(active));
    if (active) {
      liveName.textContent = active.title || 'Untitled prompt';
      liveName.title = liveName.textContent;
      liveClock.hidden = false;
      liveClock.textContent = formatDuration(getLiveElapsed(active));
    } else {
      liveName.textContent = 'Not on a saved prompt';
      liveName.title = '';
      liveClock.hidden = true;
    }

    sortSeg.querySelectorAll('.sort-btn').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.sort === sortMode));
    });
    filterStarBtn.classList.toggle('is-gold', starOnly);
    autoMarkBtn.textContent = trackerState.autoMark ? 'Auto ★ 30m: On' : 'Auto ★ 30m: Off';
    autoMarkBtn.classList.toggle('is-on', trackerState.autoMark);

    const allSessions = sortSessions(Object.values(trackerState.sessions));
    sessionsCountLabel.textContent = allSessions.length === 1 ? '1 prompt' : `${allSessions.length} prompts`;
    sessionSearch.hidden = allSessions.length <= 4;
    clearUnmarkedBtn.disabled = !allSessions.some(s => !s.qualified && s.id !== trackerState.activePromptId);

    const q = searchQuery.trim().toLowerCase();
    const filtered = allSessions.filter(s => {
      if (starOnly && !s.qualified) return false;
      if (q && !(s.title || '').toLowerCase().includes(q) && !s.id.toLowerCase().includes(q)) return false;
      return true;
    });

    sessionList.replaceChildren();
    if (!filtered.length) {
      sessionList.appendChild(Object.assign(document.createElement('div'), {
        className: 'list-empty',
        textContent: allSessions.length ? 'No matching prompts.' : 'Open any saved prompt to start tracking.'
      }));
      return;
    }

    filtered.forEach(s => {
      const isActive = s.id === trackerState.activePromptId;
      const row = document.createElement('div');
      row.className = `session-row${isActive ? ' is-active' : ''}${s.qualified ? ' is-qualified' : ''}`;

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = `star-btn${s.qualified ? ' is-on' : ''}`;
      starBtn.textContent = s.qualified ? '★' : '☆';
      starBtn.title = s.qualified ? 'Unstar' : 'Star as important';
      starBtn.addEventListener('click', async e => {
        e.stopPropagation();
        await chrome.runtime.sendMessage({ type: 'TOGGLE_SESSION_MARK', id: s.id }).catch(() => {});
        loadSessionsState();
      });

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'row-main';
      mainBtn.title = `Open ${s.title || 'prompt'}`;
      mainBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'OPEN_SESSION_URL', id: s.id, url: s.url }).catch(() => {});
        window.close();
      });

      const titleLine = document.createElement('div');
      titleLine.className = 'row-title-line';
      titleLine.appendChild(Object.assign(document.createElement('span'), {
        className: 'row-title',
        textContent: s.title || 'Untitled prompt'
      }));

      const meta = document.createElement('div');
      meta.className = 'row-meta';
      const timeSpan = Object.assign(document.createElement('span'), {
        className: 'row-time',
        textContent: formatDuration(getLiveElapsed(s))
      });
      if (isActive) timeSpan.dataset.liveRowId = s.id;

      const opens = Number(s.opens) || 1;
      const rightMeta = Object.assign(document.createElement('span'), {
        textContent: isActive ? `${opens}x · tracking` : `${opens}x · ${formatAgo(s.updatedAt)}`
      });
      meta.append(timeSpan, rightMeta);
      mainBtn.append(titleLine, meta);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'del-btn';
      delBtn.textContent = '×';
      delBtn.title = 'Delete';
      delBtn.addEventListener('click', async e => {
        e.stopPropagation();
        await chrome.runtime.sendMessage({ type: 'DELETE_SESSION', id: s.id }).catch(() => {});
        loadSessionsState();
      });

      row.append(starBtn, mainBtn, delBtn);
      sessionList.appendChild(row);
    });
  }

  function renderLiveSessionTick() {
    const active = trackerState.activePromptId ? trackerState.sessions[trackerState.activePromptId] : null;
    if (!active) return;
    const elapsedText = formatDuration(getLiveElapsed(active));
    liveClock.textContent = elapsedText;
    const rowTime = sessionList.querySelector(`[data-live-row-id="${CSS.escape(active.id)}"]`);
    if (rowTime) rowTime.textContent = elapsedText;
  }

  async function loadSessionsState() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_SESSIONS_STATE' }).catch(() => null);
    if (!res) return;
    trackerState = {
      sessions: res.sessions || {},
      autoMark: res.autoMark !== false,
      activePromptId: res.activePromptId || null,
      activeStartedAt: res.activeStartedAt || null,
      fetchedAt: Date.now()
    };
    renderSessionsUI();
  }

  sortSeg.addEventListener('click', e => {
    const btn = e.target.closest('button[data-sort]');
    if (!btn) return;
    sortMode = btn.dataset.sort;
    try { localStorage.setItem(SORT_KEY, sortMode); } catch {}
    renderSessionsUI();
  });

  autoMarkBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'SET_SESSIONS_AUTO_MARK', enabled: !trackerState.autoMark }).catch(() => {});
    loadSessionsState();
  });

  filterStarBtn.addEventListener('click', () => {
    starOnly = !starOnly;
    renderSessionsUI();
  });

  clearUnmarkedBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_UNMARKED_SESSIONS' }).catch(() => {});
    loadSessionsState();
  });

  sessionSearch.addEventListener('input', () => {
    searchQuery = sessionSearch.value;
    renderSessionsUI();
  });

  setPopupTab(activeTab);
  if (activeTab === 'settings') loadSessionsState();
})();
