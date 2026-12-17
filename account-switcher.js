// ais-newtab/account-switcher.js
(() => {
  'use strict';

  const { STORAGE_KEYS, isNewChatUrl, getAccountPrefix, normalizeBlissMode, getCachedBlissMode } = window.AI_STUDIO_EXT;
  const isLauncherPage = location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:';

  const COLORS = [
    '#1A73E8', // Google Blue
    '#EA4335', // Coral Red
    '#1E8E3E', // Emerald Green
    '#E37400', // Tangerine
    '#9334E6', // Grape
    '#0097A7', // Teal
    '#E52592', // Magenta
    '#5C6BC0', // Indigo
    '#689F38', // Olive
    '#5F6368'  // Slate
  ];
  const HOST_ID = 'tw-channel-switcher-host';
  const OVERLAY_HOST_ID = 'tm-gemini-minimal-host';
  const SWITCHER_VISIBLE_CLASS = 'tw-switcher-visible';
  const SWITCHER_COMPACT_CLASS = 'tw-switcher-compact';
  const COMPACT_LEFT_PX = 10;
  const COMPACT_TARGET_PROMPT_LEFT_PX = 52; // 10px left + 32px pill + 10px gap
  const NAV_DELAY_MS = 380;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
  const BADGE_SIZE = 22;

  let enabled = false;
  let accounts = [];
  let accountColors = {};
  let lastUsedMap = {};
  let activeAccountIndex = 0;
  let blissMode = getCachedBlissMode();

  let shadowRoot = null;
  let scrollNavTimer = null;
  let targetIndexPos = null;
  let wheelAccum = 0;
  let lastStepAt = 0;
  let mountSyncTimer = 0;
  let navRetryTimer = 0;
  let promptRetryTimer = 0;
  let themeDirty = true;
  let refreshDoneCallback = null;
  let outsideClickHandler = null;
  let rootObserver = null;
  let bodyObserver = null;
  let navObserver = null;
  let observedNav = null;
  let observedBody = null;
  let ageRefreshTimer = null;
  let measureCtx = null;
  let lastRootThemeKey = '';
  let lastRootOverlayKey = false;
  let lastCompactKey = '';
  let lastCompactState = { compact: false, shift: 0, bottom: 20 };
  const badgeMetricsCache = new Map();

  const isSpeedBlocked = () => !isLauncherPage && Boolean(window.AI_STUDIO_SPEED_MODE);
  const runWhenIdle = (fn, timeout = 250) => (
    typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout }) : setTimeout(fn, 16)
  );
  const getColor = idx => COLORS[((idx % COLORS.length) + COLORS.length) % COLORS.length];
  const safeStorageSet = data => {
    try {
      if (chrome.runtime?.id && chrome.storage?.local) chrome.storage.local.set(data);
    } catch {}
  };
  const safeSendMessage = msg => {
    try {
      if (chrome.runtime?.id) return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {}
    return Promise.resolve(null);
  };

  function formatLastUsed(ts) {
    if (!ts || typeof ts !== 'number') return '—';
    const mins = Math.floor(Math.max(0, Date.now() - ts) / 60000);
    if (mins < 5) return 'now';
    if (mins < 60) return '<1h';
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d`;
    if (days < 30) return `${Math.floor(days / 7)}w`;
    if (days < 365) return `${Math.floor(days / 30)}m`;
    return `${Math.floor(days / 365)}y`;
  }

  function getCurrentUserIndex() {
    if (isLauncherPage) return activeAccountIndex;
    const m = location.pathname.match(/^\/(?:u|b)\/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function syncActiveIndexFromUrl() {
    if (isLauncherPage) return;
    const idx = getCurrentUserIndex();
    if (idx !== activeAccountIndex) {
      activeAccountIndex = idx;
      safeStorageSet({ [STORAGE_KEYS.activeAccountIndex]: idx });
    }
  }

  function getCleanPath() {
    if (isLauncherPage) return '/prompts/new_chat';
    const stripped = location.pathname.replace(/^\/(?:u|b)\/\d+/, '') || '/';
    if (!isNewChatUrl(location.href) && /^(?:\/app)?\/prompts\//.test(stripped)) {
      return '/prompts/new_chat';
    }
    return stripped + location.search + location.hash;
  }

  function getAccountColorIndex(email, defaultIndex) {
    const key = (email || '').toLowerCase().trim();
    return key && accountColors[key] !== undefined ? accountColors[key] % COLORS.length : defaultIndex % COLORS.length;
  }

  function cycleAccountColor(email, currentIndex, dir) {
    const nextIndex = ((currentIndex + dir) % COLORS.length + COLORS.length) % COLORS.length;
    if (email) {
      accountColors = { ...accountColors, [email.toLowerCase().trim()]: nextIndex };
      safeStorageSet({ tw_account_colors: accountColors });
    }
    return nextIndex;
  }

  function getCurrentAccount() {
    const idx = getCurrentUserIndex();
    return accounts.find(a => a.index === idx) || { index: idx, prefix: getAccountPrefix(idx), email: '', name: `Account ${idx}` };
  }

  function isElementHiddenOrNarrow(el) {
    if (!el) return true;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true;
    const rect = el.getBoundingClientRect();
    return rect.width < 120 || rect.height < 40 || rect.right <= 0;
  }

  function isNativeSidebarCollapsed() {
    if (isLauncherPage) return true;
    const navbar = document.querySelector('ms-navbar-v2, ms-navbar');
    if (isElementHiddenOrNarrow(navbar)) return true;

    const navContent = navbar.querySelector('.nav-content');
    if (navContent) {
      if (isElementHiddenOrNarrow(navContent)) return true;
      if (navContent.classList.contains('collapsed')) return true;
      if (navContent.classList.contains('expanded')) return false;
      return false;
    }

    if (document.querySelector('button[aria-label="Open navigation menu"]')) return true;
    if (document.querySelector('button[aria-label="Close navigation menu"]')) return false;
    return false;
  }

  function detectDarkTheme() {
    if (isLauncherPage) return false;
    const html = document.documentElement;
    const body = document.body;
    if (html?.classList.contains('dark-theme') || html?.getAttribute('data-theme') === 'dark' || body?.classList.contains('dark-theme')) return true;
    if (body) {
      const m = getComputedStyle(body).backgroundColor.match(/\d+/g);
      if (m && m.length >= 3) {
        const lum = 0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2];
        if (lum < 128) return true;
        if (lum > 180) return false;
      }
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  }

  function syncTheme() {
    const host = document.getElementById(HOST_ID);
    if (!host) return;
    const isDark = detectDarkTheme();
    if (host.classList.contains('tw-dark') !== isDark) host.classList.toggle('tw-dark', isDark);
    const isOverlayActive = isLauncherPage || document.documentElement.classList.contains('tw-gemini-active');
    const activeBliss = isOverlayActive ? blissMode : 0;
    host.classList.toggle('tw-bliss', activeBliss > 0);
    host.classList.toggle('tw-bliss-1', activeBliss === 1);
    host.classList.toggle('tw-bliss-2', activeBliss === 2);
    themeDirty = false;
  }

  function syncRootSwitcherClasses(visible, shiftPx = 0) {
    if (isLauncherPage) return;
    const root = document.documentElement;
    if (!root) return;
    const hasShift = Boolean(visible && shiftPx > 0);
    root.classList.toggle(SWITCHER_VISIBLE_CLASS, Boolean(visible));
    root.classList.toggle(SWITCHER_COMPACT_CLASS, hasShift);
    if (hasShift) root.style.setProperty('--tw-prompt-shift', `${shiftPx}px`);
    else root.style.removeProperty('--tw-prompt-shift');
  }

  function getCompactLayout(isOverlayMode) {
    if (isLauncherPage || isOverlayMode) {
      lastCompactKey = '';
      lastCompactState = { compact: false, shift: 0, bottom: 20 };
      return lastCompactState;
    }

    const box = document.querySelector('ms-prompt-box');
    const editor = document.querySelector('ms-chunk-editor, ms-autoscroll-container');
    const refWidth = Math.round(editor?.getBoundingClientRect().width || window.innerWidth || 0);

    if (!box) {
      lastCompactKey = '';
      const compact = Boolean(editor && editor.getBoundingClientRect().left < 60 && refWidth < 980);
      lastCompactState = { compact, shift: compact ? 36 : 0, bottom: compact ? 28 : 20 };
      if (!promptRetryTimer) {
        promptRetryTimer = setTimeout(() => {
          promptRetryTimer = 0;
          if (enabled && !isSpeedBlocked()) updateVisibility();
        }, 250);
      }
      return lastCompactState;
    }

    const root = document.documentElement;
    const key = `${refWidth}:${box.offsetParent !== null ? 1 : 0}`;
    if (key === lastCompactKey) return lastCompactState;

    const wasShifted = Boolean(root?.classList.contains(SWITCHER_COMPACT_CLASS));
    if (wasShifted) root.classList.remove(SWITCHER_COMPACT_CLASS);

    const boxRect = box.getBoundingClientRect();
    let compact = false;
    let shift = 0;
    let bottom = 20;

    if (boxRect.width >= 40 && boxRect.left < 60) {
      compact = true;
      if (boxRect.left < COMPACT_TARGET_PROMPT_LEFT_PX) {
        const parent = box.parentElement;
        const pRect = parent ? parent.getBoundingClientRect() : boxRect;
        const pPadLeft = parent ? (parseFloat(getComputedStyle(parent).paddingLeft) || 0) : 0;
        const parentContentLeft = pRect.left + pPadLeft;
        shift = Math.max(0, Math.ceil(COMPACT_TARGET_PROMPT_LEFT_PX - parentContentLeft));
      }
      const boxBottom = Math.max(12, window.innerHeight - boxRect.bottom);
      const centerOffset = Math.min(18, Math.max(0, (boxRect.height - 58) / 2));
      bottom = Math.round(boxBottom + centerOffset);
    }

    if (wasShifted && shift > 0) root.classList.add(SWITCHER_COMPACT_CLASS);

    lastCompactKey = key;
    lastCompactState = { compact, shift, bottom };
    return lastCompactState;
  }

  function updateVisibility() {
    const host = document.getElementById(HOST_ID);
    if (!host) {
      syncRootSwitcherClasses(false, 0);
      return;
    }
    if (!enabled || isSpeedBlocked()) {
      host.style.setProperty('display', 'none', 'important');
      syncRootSwitcherClasses(false, 0);
      closePopup();
      return;
    }
    if (document.hidden) return;

    const isOverlayMode = !isLauncherPage && (
      document.documentElement.classList.contains('tw-gemini-active') ||
      Boolean(document.getElementById(OVERLAY_HOST_ID))
    );

    if (!isLauncherPage) {
      if (!isOverlayMode && document.querySelector('ms-chunk-editor, ms-navbar-v2, ms-navbar') && !isNativeSidebarCollapsed()) {
        host.style.setProperty('display', 'none', 'important');
        syncRootSwitcherClasses(false, 0);
        closePopup();
        return;
      }
    }

    const { compact, shift, bottom } = getCompactLayout(isOverlayMode);
    host.style.left = compact ? `${COMPACT_LEFT_PX}px` : '20px';
    host.style.bottom = `${bottom}px`;
    host.classList.toggle('tw-compact', compact);
    syncRootSwitcherClasses(true, shift);

    host.style.setProperty('display', 'block', 'important');
    if (themeDirty) syncTheme();
  }

  function navigateToAccount(acc) {
    activeAccountIndex = acc.index;
    safeStorageSet({ [STORAGE_KEYS.activeAccountIndex]: acc.index });
    if (isLauncherPage) {
      closePopup();
      renderFloatingBead();
      safeSendMessage({ type: 'SWITCH_WARM_ACCOUNT', index: acc.index });
      return;
    }
    location.href = `${acc.prefix}${getCleanPath()}`;
  }

  function getBadgePosition(label) {
    if (badgeMetricsCache.has(label)) return badgeMetricsCache.get(label);
    let pos = { x: BADGE_SIZE / 2, y: 14.9 };
    try {
      if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
      if (measureCtx) {
        measureCtx.font = `700 11px ${FONT_STACK}`;
        measureCtx.textAlign = 'center';
        measureCtx.textBaseline = 'alphabetic';
        const m = measureCtx.measureText(label);
        if (m.actualBoundingBoxAscent > 2 && m.actualBoundingBoxAscent < 20) {
          pos = {
            x: Math.round((BADGE_SIZE / 2 + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2) * 100) / 100,
            y: Math.round((BADGE_SIZE / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2) * 100) / 100
          };
        }
      }
    } catch {}
    badgeMetricsCache.set(label, pos);
    return pos;
  }

  function createBadge(extraClass = '') {
    const badge = document.createElement('div');
    badge.className = extraClass ? `tw-badge ${extraClass}` : 'tw-badge';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'tw-badge-svg');
    svg.setAttribute('viewBox', `0 0 ${BADGE_SIZE} ${BADGE_SIZE}`);
    svg.setAttribute('width', String(BADGE_SIZE));
    svg.setAttribute('height', String(BADGE_SIZE));
    svg.setAttribute('aria-hidden', 'true');
    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('class', 'tw-badge-text');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'alphabetic');
    text.setAttribute('fill', '#ffffff');
    svg.appendChild(text);
    badge.appendChild(svg);
    return badge;
  }

  function setBadge(badgeEl, index, color) {
    if (!badgeEl) return;
    badgeEl.style.backgroundColor = color;
    const text = badgeEl.querySelector('.tw-badge-text');
    if (!text) return;
    const label = String(index);
    const { x, y } = getBadgePosition(label);
    text.setAttribute('x', String(x));
    text.setAttribute('y', String(y));
    text.textContent = label;
  }

  function renderFloatingBead(overrideAcc = null, isPending = false) {
    if (!shadowRoot) return;
    const bead = shadowRoot.getElementById('tw-bead');
    const channel = shadowRoot.getElementById('tw-channel-btn');
    if (!bead || !channel) return;

    const acc = overrideAcc || getCurrentAccount();
    const color = getColor(getAccountColorIndex(acc.email, acc.index));
    setBadge(bead, acc.index, color);
    channel.style.setProperty('--accent', color);
    channel.classList.toggle('is-pending', isPending);
    updatePreviewChip(acc, color, isPending);
  }

  function updatePreviewChip(acc, color, isPending) {
    if (!shadowRoot) return;
    const chip = shadowRoot.getElementById('tw-preview');
    if (!chip) return;
    setBadge(shadowRoot.getElementById('tw-preview-dot'), acc.index, color);
    shadowRoot.getElementById('tw-preview-name').textContent = acc.name || `Account ${acc.index}`;
    shadowRoot.getElementById('tw-preview-sub').textContent = acc.email || (acc.index === 0 ? 'Default (/u/0)' : `/u/${acc.index}`);
    chip.classList.toggle('is-switching', isPending);

    const bar = shadowRoot.getElementById('tw-preview-bar');
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(0)';
    if (isPending) {
      bar.style.backgroundColor = color;
      void bar.offsetWidth;
      bar.style.transition = `transform ${NAV_DELAY_MS}ms linear`;
      bar.style.transform = 'scaleX(1)';
    }
  }

  function cancelPendingScrollNav() {
    if (scrollNavTimer) { clearTimeout(scrollNavTimer); scrollNavTimer = null; }
    targetIndexPos = null;
    wheelAccum = 0;
    renderFloatingBead(null, false);
  }

  function closePopup() {
    const popup = shadowRoot?.querySelector('.tw-popup');
    if (popup) {
      popup.remove();
      shadowRoot?.getElementById('tw-channel-btn')?.classList.remove('is-open');
    }
    if (outsideClickHandler) {
      document.removeEventListener('click', outsideClickHandler, true);
      outsideClickHandler = null;
    }
  }

  function populateAccounts(container) {
    container.textContent = '';
    const currentIndex = getCurrentUserIndex();
    const currentPath = getCleanPath();

    if (!accounts.length) {
      const empty = document.createElement('div');
      empty.className = 'tw-empty';
      empty.textContent = 'No synced accounts found. Tap Refresh below.';
      container.appendChild(empty);
      return;
    }

    accounts.forEach(acc => {
      const isActive = acc.index === currentIndex;
      let colorIdx = getAccountColorIndex(acc.email, acc.index);

      const row = document.createElement('div');
      row.className = `tw-split-row ${isActive ? 'active' : ''}`;

      const mainBtn = document.createElement('a');
      mainBtn.className = 'tw-split-main';
      mainBtn.href = `https://aistudio.google.com${acc.prefix}${currentPath}`;
      mainBtn.title = `Switch to ${acc.name} (${acc.index})`;
      mainBtn.addEventListener('click', e => {
        e.preventDefault();
        navigateToAccount(acc);
      });

      const swatch = createBadge('tw-row-bead');
      setBadge(swatch, acc.index, getColor(colorIdx));
      swatch.title = 'Scroll wheel to change color';
      swatch.addEventListener('wheel', e => {
        e.preventDefault();
        e.stopPropagation();
        colorIdx = cycleAccountColor(acc.email, colorIdx, e.deltaY > 0 ? 1 : -1);
        swatch.style.backgroundColor = getColor(colorIdx);
        if (isActive) renderFloatingBead();
      }, { passive: false });

      const details = document.createElement('div');
      details.className = 'tw-details';

      const nameLine = document.createElement('div');
      nameLine.className = 'tw-name-line';
      const name = document.createElement('span');
      name.className = 'tw-name';
      name.textContent = acc.name;
      nameLine.appendChild(name);

      if (isActive) {
        const badge = document.createElement('span');
        badge.className = 'tw-active-badge';
        badge.textContent = 'Active';
        nameLine.appendChild(badge);
      }

      const email = document.createElement('div');
      email.className = 'tw-email';
      email.textContent = acc.email || `Index ${acc.index}`;
      details.append(nameLine, email);
      mainBtn.append(swatch, details);

      const lastTs = lastUsedMap[(acc.email || '').toLowerCase().trim()] ?? lastUsedMap[`idx:${acc.index}`];
      const ageCol = document.createElement('div');
      ageCol.className = 'tw-last-used';
      ageCol.textContent = formatLastUsed(lastTs);
      ageCol.title = lastTs ? `Last prompt sent: ${new Date(lastTs).toLocaleString()}` : 'No prompt sent yet';

      const libBtn = document.createElement('a');
      libBtn.className = 'tw-split-lib';
      libBtn.href = `https://aistudio.google.com${acc.prefix}/library`;
      libBtn.title = `Open ${acc.name}'s Library`;
      libBtn.append(
        Object.assign(document.createElement('span'), { textContent: 'Library' }),
        Object.assign(document.createElement('span'), { className: 'tw-arrow', textContent: '↗' })
      );

      row.append(mainBtn, ageCol, libBtn);
      container.appendChild(row);
    });
  }

  function togglePopup(channelBtn) {
    if (!shadowRoot) return;
    if (shadowRoot.querySelector('.tw-popup')) { closePopup(); return; }

    channelBtn.classList.add('is-open');
    const popup = document.createElement('div');
    popup.className = 'tw-popup';

    const header = document.createElement('div');
    header.className = 'tw-header';
    header.append(
      Object.assign(document.createElement('span'), { textContent: 'Accounts' }),
      Object.assign(document.createElement('span'), { className: 'tw-header-hint', textContent: 'Scroll pill to switch' })
    );

    const list = document.createElement('div');
    list.className = 'tw-list';
    populateAccounts(list);

    const footer = document.createElement('div');
    footer.className = 'tw-footer';

    const continueTarget = isLauncherPage
      ? `https://aistudio.google.com${getAccountPrefix(activeAccountIndex)}/prompts/new_chat`
      : location.href;

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'tw-btn tw-btn-refresh';
    refreshBtn.type = 'button';
    refreshBtn.textContent = '⟳ Refresh';
    refreshBtn.onclick = e => {
      e.stopPropagation();
      if (refreshBtn.disabled) return;
      refreshBtn.textContent = '⟳ Syncing...';
      refreshBtn.disabled = true;

      const finish = () => {
        populateAccounts(list);
        renderFloatingBead();
        refreshBtn.textContent = '⟳ Refresh';
        refreshBtn.disabled = false;
        refreshDoneCallback = null;
      };
      refreshDoneCallback = finish;

      const syncUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueTarget)}&tw_auto_sync=1`;
      safeSendMessage({ type: 'OPEN_BACKGROUND_TAB', url: syncUrl });
      setTimeout(() => { if (refreshDoneCallback === finish) finish(); }, 4000);
    };

    const addBtn = document.createElement('a');
    addBtn.className = 'tw-btn tw-btn-add';
    addBtn.href = `https://accounts.google.com/AddSession?continue=${encodeURIComponent(continueTarget)}`;
    addBtn.target = '_blank';
    addBtn.rel = 'noopener noreferrer';
    addBtn.textContent = '+ Add account';

    footer.append(refreshBtn, addBtn);
    popup.append(header, list, footer);
    shadowRoot.querySelector('.tw-wrap').appendChild(popup);

    outsideClickHandler = e => {
      const path = e.composedPath ? e.composedPath() : [];
      if (!path.includes(popup) && !path.includes(channelBtn)) closePopup();
    };
    setTimeout(() => {
      if (outsideClickHandler && shadowRoot?.querySelector('.tw-popup') === popup) {
        document.addEventListener('click', outsideClickHandler, true);
      }
    }, 10);
  }

  function initUI() {
    if (!enabled || isSpeedBlocked() || document.getElementById(HOST_ID)) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    Object.assign(host.style, { position: 'fixed', bottom: '20px', left: '20px', zIndex: '2147483640', pointerEvents: 'none', display: 'block' });
    shadowRoot = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        font-family: ${FONT_STACK};
        --surface: #ffffff;
        --surface-2: #f5f7fb;
        --surface-hover: #f3f6fc;
        --surface-active: #eaf1fe;
        --border: #dfe1e5;
        --border-strong: #9aa0a6;
        --text: #202124;
        --text-subtle: #5f6368;
        --accent-blue: #1a73e8;
        --tick: #80868b;
        --btn-bg: var(--surface);
        --btn-fg: var(--text);
        --btn-border: var(--border);
        --btn-hover-bg: var(--surface-hover);
        --btn-primary-bg: #e8f0fe;
        --btn-primary-fg: #1a73e8;
        --btn-primary-border: #c6dafc;
        --channel-bg: rgba(255, 255, 255, 0.96);
        --channel-border: #dfe1e5;
        --channel-shadow: 0 1px 4px rgba(60, 64, 67, 0.08);
        --channel-radius: 9999px;
        --preview-bg: #ffffff;
        --preview-border: #dfe1e5;
        --preview-shadow: 0 2px 10px rgba(60, 64, 67, 0.12);
        --preview-fg: var(--text);
        --preview-sub: var(--text-subtle);
        --popup-border: #dfe1e5;
        --popup-shadow: 0 6px 22px rgba(60, 64, 67, 0.14);
        --header-bg: var(--surface-2);
        --header-fg: var(--text);
        --header-hint: var(--text-subtle);
        --footer-bg: var(--surface-2);
        --badge-ring: rgba(0, 0, 0, 0.06);
      }
      :host(.tw-dark) {
        --surface: #1e222b;
        --surface-2: #242934;
        --surface-hover: #2a303d;
        --surface-active: #26354d;
        --border: #343b4a;
        --border-strong: #669df6;
        --text: #e8eaed;
        --text-subtle: #9aa0a6;
        --accent-blue: #8ab4f8;
        --tick: #7f8794;
        --btn-primary-bg: #26354d;
        --btn-primary-fg: #8ab4f8;
        --btn-primary-border: #425a82;
        --channel-bg: rgba(30, 34, 43, 0.96);
        --channel-border: #343b4a;
        --channel-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
        --preview-bg: #1e222b;
        --preview-border: #343b4a;
        --preview-shadow: 0 3px 12px rgba(0, 0, 0, 0.34);
        --popup-border: #343b4a;
        --popup-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
        --header-fg: var(--text);
        --badge-ring: rgba(255, 255, 255, 0.12);
      }
      :host(.tw-bliss-1) {
        --surface: #ffffff;
        --surface-2: linear-gradient(180deg, #4b94f7 0%, #245edb 55%, #1640a6 100%);
        --surface-hover: #eef4fe;
        --surface-active: #dceafd;
        --border: #c6dafc;
        --border-strong: #8ac0ff;
        --text: #1c2430;
        --text-subtle: #50617a;
        --accent-blue: #1956c8;
        --tick: rgba(226, 241, 255, 0.9);
        --channel-bg: linear-gradient(180deg, #4b94f7 0%, #2b6be6 18%, #245edb 56%, #1843b0 100%);
        --channel-border: #0e328a;
        --channel-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.58), inset 0 -1px 0 rgba(8, 27, 82, 0.45), 0 4px 14px rgba(8, 32, 96, 0.34);
        --channel-radius: 13px;
        --preview-bg: linear-gradient(180deg, #4b94f7 0%, #245edb 54%, #1842ad 100%);
        --preview-border: #0e328a;
        --preview-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.52), 0 4px 14px rgba(8, 32, 96, 0.34);
        --preview-fg: #ffffff;
        --preview-sub: rgba(224, 240, 255, 0.86);
        --popup-border: #0e328a;
        --popup-shadow: 0 8px 24px rgba(8, 28, 84, 0.38);
        --header-bg: linear-gradient(180deg, #4b94f7 0%, #245edb 55%, #1945b8 100%);
        --header-fg: #ffffff;
        --header-hint: rgba(224, 240, 255, 0.88);
        --footer-bg: linear-gradient(180deg, #2b6be6 0%, #1d4ec4 55%, #153c9e 100%);
        --btn-bg: linear-gradient(180deg, #27a7f8 0%, #1285df 45%, #0b64ba 100%);
        --btn-fg: #ffffff;
        --btn-border: #094e94;
        --btn-hover-bg: linear-gradient(180deg, #3db3ff 0%, #1792ee 45%, #0e70ca 100%);
        --btn-primary-bg: linear-gradient(180deg, #74c254 0%, #449b2d 30%, #348720 75%, #236514 100%);
        --btn-primary-fg: #ffffff;
        --btn-primary-border: #19510d;
        --badge-ring: rgba(255, 255, 255, 0.48);
      }
      :host(.tw-bliss-2) {
        --surface: #252c39;
        --surface-2: linear-gradient(180deg, rgba(94, 106, 128, 0.96) 0%, rgba(55, 63, 80, 0.98) 38%, rgba(32, 38, 50, 0.98) 100%);
        --surface-hover: #303949;
        --surface-active: #384459;
        --border: #3a4456;
        --border-strong: #7ea3d4;
        --text: #eef3fb;
        --text-subtle: #a8b6cc;
        --accent-blue: #8cb8f5;
        --tick: rgba(202, 216, 238, 0.78);
        --channel-bg: linear-gradient(180deg, rgba(94, 106, 128, 0.94) 0%, rgba(61, 70, 87, 0.96) 18%, rgba(40, 47, 61, 0.96) 56%, rgba(28, 34, 46, 0.96) 100%);
        --channel-border: #141820;
        --channel-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(0, 0, 0, 0.45), 0 4px 14px rgba(8, 12, 20, 0.4);
        --channel-radius: 13px;
        --preview-bg: linear-gradient(180deg, rgba(84, 96, 118, 0.96) 0%, rgba(48, 56, 72, 0.97) 52%, rgba(28, 34, 46, 0.98) 100%);
        --preview-border: #141820;
        --preview-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 4px 14px rgba(8, 12, 20, 0.4);
        --preview-fg: #f4f7fc;
        --preview-sub: #b4c2d8;
        --popup-border: #141820;
        --popup-shadow: 0 8px 26px rgba(6, 10, 18, 0.48);
        --header-bg: linear-gradient(180deg, #566278 0%, #3a4354 42%, #242b38 100%);
        --header-fg: #f4f7fc;
        --header-hint: #b8c6dc;
        --footer-bg: linear-gradient(180deg, #3c4557 0%, #2b3240 55%, #1e2430 100%);
        --btn-bg: linear-gradient(180deg, #525e74 0%, #363f52 50%, #262d3b 100%);
        --btn-fg: #eef4ff;
        --btn-border: #141820;
        --btn-hover-bg: linear-gradient(180deg, #606e88 0%, #414c62 50%, #2e3647 100%);
        --btn-primary-bg: linear-gradient(180deg, #68ab54 0%, #437f31 35%, #2f6121 100%);
        --btn-primary-fg: #ffffff;
        --btn-primary-border: #1b3d12;
        --badge-ring: rgba(255, 255, 255, 0.34);
      }
      * { box-sizing: border-box; box-shadow: none; text-shadow: none; }
      button { font: inherit; margin: 0; color: inherit; }

      .tw-wrap { position: relative; display: flex; align-items: center; pointer-events: auto; }
      .tw-channel {
        position: relative; width: 32px; height: 56px; border-radius: var(--channel-radius);
        background: var(--channel-bg); border: 1px solid var(--channel-border); box-shadow: var(--channel-shadow);
        display: flex; flex-direction: column; align-items: center; justify-content: space-between;
        padding: 6px 4px; cursor: ns-resize; outline: none;
        transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
      }
      .tw-channel:hover, .tw-channel.is-open, .tw-channel.is-pending { border-color: var(--accent, var(--border-strong)); }
      :host(.tw-bliss) .tw-channel:hover, :host(.tw-bliss) .tw-channel.is-open, :host(.tw-bliss) .tw-channel.is-pending { border-color: var(--border-strong); }
      .tw-channel:hover .tw-bead { transform: scale(1.06); }
      .tw-channel:active { transform: scale(0.96); }
      .tw-tick { width: 3.5px; height: 3.5px; border-radius: 50%; background: var(--tick); opacity: 0.42; transition: opacity 0.15s ease, background-color 0.15s ease; flex-shrink: 0; }
      .tw-channel:hover .tw-tick, .tw-channel.is-open .tw-tick { opacity: 0.85; background: var(--accent, var(--tick)); }

      .tw-badge { width: 22px; height: 22px; border-radius: 50%; user-select: none; flex-shrink: 0; overflow: hidden; box-shadow: 0 0 0 1px var(--badge-ring); }
      .tw-badge-svg { display: block; width: 22px; height: 22px; pointer-events: none; overflow: visible; }
      .tw-badge-text { font-family: inherit; font-size: 11px; font-weight: 700; }
      .tw-bead { transition: transform 0.12s cubic-bezier(0.2, 0, 0, 1), background-color 0.15s ease; }

      .tw-preview {
        position: absolute; left: 40px; bottom: 4px; display: flex; align-items: center; gap: 9px;
        padding: 7px 11px 8px 8px; min-width: 170px; max-width: 250px;
        background: var(--preview-bg); border: 1px solid var(--preview-border); box-shadow: var(--preview-shadow); border-radius: 12px;
        pointer-events: none; opacity: 0; transform: translateX(-6px);
        transition: opacity 0.14s ease, transform 0.14s ease; overflow: hidden;
      }
      .tw-channel:hover + .tw-preview, .tw-preview.is-switching { opacity: 1; transform: translateX(0); }
      .tw-channel.is-open + .tw-preview { opacity: 0 !important; }
      .tw-preview-text { min-width: 0; display: flex; flex-direction: column; }
      .tw-preview-name { font-size: 12px; font-weight: 600; color: var(--preview-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .tw-preview-sub { font-size: 10.5px; color: var(--preview-sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .tw-preview-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; transform-origin: left center; transform: scaleX(0); }

      .tw-popup {
        position: absolute; bottom: 64px; left: 0; width: min(360px, calc(100vw - 24px));
        background: var(--surface); border: 1px solid var(--popup-border); box-shadow: var(--popup-shadow); border-radius: 14px;
        overflow: hidden; display: flex; flex-direction: column;
        animation: tw-pop 0.12s cubic-bezier(0.2, 0, 0, 1);
      }
      @keyframes tw-pop { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }

      .tw-header {
        padding: 9px 13px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
        color: var(--header-fg); background: var(--header-bg); border-bottom: 1px solid var(--border);
        display: flex; align-items: center; justify-content: space-between;
      }
      .tw-header-hint { font-size: 10px; font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--header-hint); }

      .tw-list { max-height: min(300px, 55vh); overflow-y: auto; display: flex; flex-direction: column; background: var(--surface); }
      .tw-split-row { display: flex; align-items: stretch; border-bottom: 1px solid var(--border); background: var(--surface); }
      .tw-split-row:last-child { border-bottom: none; }
      .tw-split-row.active { background: var(--surface-active); }

      .tw-split-main {
        flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px;
        padding: 9px 10px 9px 12px; text-decoration: none; color: var(--text); transition: background 0.1s ease;
      }
      .tw-split-main:hover { background: var(--surface-hover); }
      .tw-row-bead { cursor: ns-resize; transition: transform 0.12s ease; }
      .tw-row-bead:hover { transform: scale(1.14); }

      .tw-details { display: flex; flex-direction: column; min-width: 0; flex: 1; gap: 1px; }
      .tw-name-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .tw-name { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
      .tw-active-badge {
        font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em;
        padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border-strong); color: var(--accent-blue); flex-shrink: 0;
      }
      .tw-email { font-size: 11px; color: var(--text-subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

      .tw-last-used {
        display: flex; align-items: center; justify-content: center; flex: 0 0 46px; width: 46px;
        padding: 0 6px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
        color: var(--text-subtle); border-left: 1px solid var(--border); white-space: nowrap;
      }

      .tw-split-lib {
        display: flex; align-items: center; gap: 4px; padding: 0 11px; flex: 0 0 auto;
        font-size: 11px; font-weight: 600; text-decoration: none; color: var(--accent-blue);
        border-left: 1px solid var(--border); background: transparent; transition: background 0.1s ease, color 0.1s ease; white-space: nowrap;
      }
      .tw-split-lib:hover { background: var(--btn-primary-bg); color: var(--btn-primary-fg); }
      .tw-arrow { font-size: 11px; opacity: 0.8; }

      .tw-empty { padding: 18px 14px; font-size: 12px; color: var(--text-subtle); text-align: center; line-height: 1.4; }
      .tw-footer { padding: 8px 10px; background: var(--footer-bg); border-top: 1px solid var(--border); display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
      .tw-btn {
        padding: 7px 8px; font-size: 11px; font-weight: 600; border-radius: 9px; text-align: center; text-decoration: none;
        cursor: pointer; border: 1px solid var(--btn-border); background: var(--btn-bg); color: var(--btn-fg);
        transition: background 0.1s ease, border-color 0.1s ease, opacity 0.1s ease;
      }
      :host(.tw-bliss) .tw-btn { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32); }
      .tw-btn-refresh:hover:not(:disabled) { background: var(--btn-hover-bg); border-color: var(--border-strong); }
      .tw-btn-refresh:disabled { opacity: 0.6; cursor: wait; }
      .tw-btn-add { border-color: var(--btn-primary-border); background: var(--btn-primary-bg); color: var(--btn-primary-fg); }
      .tw-btn-add:hover { filter: brightness(1.04); }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'tw-wrap';

    const channelBtn = document.createElement('button');
    channelBtn.id = 'tw-channel-btn';
    channelBtn.className = 'tw-channel';
    channelBtn.type = 'button';
    channelBtn.title = 'Click to open switcher • Scroll to switch account';
    const bead = createBadge('tw-bead');
    bead.id = 'tw-bead';
    channelBtn.append(
      Object.assign(document.createElement('span'), { className: 'tw-tick' }),
      bead,
      Object.assign(document.createElement('span'), { className: 'tw-tick' })
    );

    const preview = document.createElement('div');
    preview.id = 'tw-preview';
    preview.className = 'tw-preview';
    const previewDot = createBadge();
    previewDot.id = 'tw-preview-dot';
    const previewText = document.createElement('div');
    previewText.className = 'tw-preview-text';
    previewText.append(
      Object.assign(document.createElement('div'), { id: 'tw-preview-name', className: 'tw-preview-name' }),
      Object.assign(document.createElement('div'), { id: 'tw-preview-sub', className: 'tw-preview-sub' })
    );
    preview.append(previewDot, previewText, Object.assign(document.createElement('div'), { id: 'tw-preview-bar', className: 'tw-preview-bar' }));

    channelBtn.onclick = e => {
      e.stopPropagation();
      cancelPendingScrollNav();
      togglePopup(channelBtn);
    };

    channelBtn.addEventListener('wheel', e => {
      e.preventDefault();
      e.stopPropagation();
      if (accounts.length <= 1) return;
      closePopup();

      const now = performance.now();
      wheelAccum += e.deltaY;
      if (Math.abs(wheelAccum) < 18 && now - lastStepAt < 90) return;
      if (now - lastStepAt < 75) return;

      const dir = wheelAccum > 0 ? 1 : -1;
      wheelAccum = 0;
      lastStepAt = now;

      const currentIdx = getCurrentUserIndex();
      if (targetIndexPos === null) {
        targetIndexPos = accounts.findIndex(a => a.index === currentIdx);
        if (targetIndexPos === -1) targetIndexPos = 0;
      }

      targetIndexPos = (targetIndexPos + dir + accounts.length) % accounts.length;
      const targetAcc = accounts[targetIndexPos];

      bead.style.transform = `translateY(${dir * 5}px)`;
      renderFloatingBead(targetAcc, true);
      setTimeout(() => { bead.style.transform = 'translateY(0)'; }, 95);

      clearTimeout(scrollNavTimer);
      scrollNavTimer = setTimeout(() => {
        if (targetAcc.index === currentIdx) { cancelPendingScrollNav(); return; }
        scrollNavTimer = null;
        targetIndexPos = null;
        navigateToAccount(targetAcc);
      }, NAV_DELAY_MS);
    }, { passive: false });

    wrap.append(channelBtn, preview);
    shadowRoot.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);
    themeDirty = true;
    renderFloatingBead();
    syncTheme();
  }

  function destroyUI() {
    cancelPendingScrollNav();
    closePopup();
    document.getElementById(HOST_ID)?.remove();
    shadowRoot = null;
    lastCompactKey = '';
    lastCompactState = { compact: false, shift: 0, bottom: 20 };
    syncRootSwitcherClasses(false, 0);
  }

  function refreshBadgesAndList() {
    renderFloatingBead();
    const list = shadowRoot?.querySelector('.tw-list');
    if (list) populateAccounts(list);
  }

  function syncNavAndBodyObservers() {
    if (isLauncherPage || isSpeedBlocked()) return;
    if (document.body && document.body !== observedBody) {
      bodyObserver?.disconnect();
      observedBody = document.body;
      if (!bodyObserver) bodyObserver = new MutationObserver(() => {
        themeDirty = true;
        scheduleEnsureMounted();
      });
      bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
    const nav = document.querySelector('ms-navbar-v2, ms-navbar');
    if (nav !== observedNav) {
      navObserver?.disconnect();
      observedNav = nav;
      if (nav) {
        if (!navObserver) navObserver = new MutationObserver(() => scheduleEnsureMounted());
        navObserver.observe(nav, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'hidden', 'aria-label', 'aria-expanded']
        });
      }
    }
    if (!observedNav?.isConnected && enabled && !isSpeedBlocked() && !navRetryTimer) {
      navRetryTimer = setTimeout(() => {
        navRetryTimer = 0;
        if (enabled && !isSpeedBlocked()) {
          syncNavAndBodyObservers();
          updateVisibility();
        }
      }, 300);
    }
  }

  function ensureMounted() {
    if (!enabled || isSpeedBlocked()) { destroyUI(); return; }
    initUI();
    const host = document.getElementById(HOST_ID);
    const parent = document.body || document.documentElement;
    if (host && parent && host.parentElement !== parent) parent.appendChild(host);
    syncNavAndBodyObservers();
    updateVisibility();
  }

  function scheduleEnsureMounted(delay = 80) {
    if (!enabled || isSpeedBlocked() || mountSyncTimer) return;
    mountSyncTimer = setTimeout(() => {
      mountSyncTimer = 0;
      ensureMounted();
    }, delay);
  }

  function startLifecycleNow() {
    if (!enabled || isSpeedBlocked()) return;
    syncActiveIndexFromUrl();
    ensureMounted();

    if (!rootObserver) {
      const html = document.documentElement;
      lastRootThemeKey = `${html.classList.contains('dark-theme') ? 1 : 0}:${html.getAttribute('data-theme') || ''}`;
      lastRootOverlayKey = html.classList.contains('tw-gemini-active');
      rootObserver = new MutationObserver(recs => {
        let relevant = false;
        for (const r of recs) {
          if (r.type === 'childList') { relevant = true; continue; }
          if (r.type === 'attributes') {
            const rootEl = document.documentElement;
            const themeKey = `${rootEl.classList.contains('dark-theme') ? 1 : 0}:${rootEl.getAttribute('data-theme') || ''}`;
            const overlayKey = rootEl.classList.contains('tw-gemini-active');
            if (themeKey !== lastRootThemeKey) {
              lastRootThemeKey = themeKey;
              themeDirty = true;
              relevant = true;
            }
            if (overlayKey !== lastRootOverlayKey) {
              lastRootOverlayKey = overlayKey;
              themeDirty = true;
              relevant = true;
            }
          }
        }
        if (relevant) scheduleEnsureMounted(50);
      });
      rootObserver.observe(document.documentElement, {
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'data-theme']
      });
    }
    if (!ageRefreshTimer) {
      ageRefreshTimer = setInterval(() => {
        if (!enabled || isSpeedBlocked()) return;
        const list = shadowRoot?.querySelector('.tw-list');
        if (list && !document.hidden) populateAccounts(list);
        else if (!document.getElementById(HOST_ID)?.isConnected) ensureMounted();
      }, 60000);
    }
  }

  function startLifecycle() {
    if (!enabled || isSpeedBlocked()) return;
    if (isLauncherPage) {
      startLifecycleNow();
      return;
    }
    const boot = () => runWhenIdle(() => { if (enabled && !isSpeedBlocked()) startLifecycleNow(); }, 250);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }
  }

  function stopLifecycle() {
    clearTimeout(mountSyncTimer);
    mountSyncTimer = 0;
    clearTimeout(navRetryTimer);
    navRetryTimer = 0;
    clearTimeout(promptRetryTimer);
    promptRetryTimer = 0;
    rootObserver?.disconnect();
    rootObserver = null;
    lastRootThemeKey = '';
    lastRootOverlayKey = false;
    bodyObserver?.disconnect();
    bodyObserver = null;
    navObserver?.disconnect();
    navObserver = null;
    observedNav = null;
    observedBody = null;
    clearInterval(ageRefreshTimer);
    ageRefreshTimer = null;
    destroyUI();
  }

  window.AI_STUDIO_SWITCHER_BUSY = () => Boolean(scrollNavTimer || shadowRoot?.querySelector('.tw-popup'));

  document.fonts?.ready?.then(() => { badgeMetricsCache.clear(); if (!isSpeedBlocked()) refreshBadgesAndList(); });

  window.addEventListener('keydown', e => {
    if (!enabled || isSpeedBlocked() || e.key !== 'Escape') return;
    if (scrollNavTimer) { cancelPendingScrollNav(); e.stopPropagation(); }
    else if (shadowRoot?.querySelector('.tw-popup')) { closePopup(); e.stopPropagation(); }
  }, true);

  window.addEventListener('resize', () => { if (!isSpeedBlocked()) scheduleEnsureMounted(80); });
  document.addEventListener('visibilitychange', () => {
    if (enabled && !isSpeedBlocked() && document.visibilityState === 'visible') {
      themeDirty = true;
      scheduleEnsureMounted(30);
    }
  });
  document.addEventListener('transitionend', e => {
    if (!enabled || isSpeedBlocked() || !(e.target instanceof Element)) return;
    if (e.target.closest('ms-navbar-v2, ms-navbar')) scheduleEnsureMounted(50);
  }, true);

  window.addEventListener('tm-route-change', () => {
    if (isSpeedBlocked()) return;
    cancelPendingScrollNav();
    syncActiveIndexFromUrl();
    scheduleEnsureMounted(80);
  });
  window.addEventListener('popstate', () => {
    if (isSpeedBlocked()) return;
    cancelPendingScrollNav();
    syncActiveIndexFromUrl();
    scheduleEnsureMounted(80);
  });

  if (!isLauncherPage) {
    window.addEventListener('tm-speed-mode', e => {
      if (e.detail) stopLifecycle();
      else if (enabled) startLifecycle();
    });
  }

  try {
    if (chrome.runtime?.id && chrome.storage?.local) {
      chrome.storage.local.get({
        [STORAGE_KEYS.accountSwitcher]: null,
        [STORAGE_KEYS.activeAccountIndex]: 0,
        [STORAGE_KEYS.blissMode]: 0,
        tw_accounts: [],
        tw_account_colors: {},
        [STORAGE_KEYS.accountLastUsed]: {}
      }, async res => {
        if (chrome.runtime?.lastError || !res) return;
        activeAccountIndex = Number.isInteger(res[STORAGE_KEYS.activeAccountIndex]) ? res[STORAGE_KEYS.activeAccountIndex] : 0;
        blissMode = normalizeBlissMode(res[STORAGE_KEYS.blissMode]);
        accounts = Array.isArray(res.tw_accounts) ? res.tw_accounts : [];
        accountColors = res.tw_account_colors || {};
        lastUsedMap = res[STORAGE_KEYS.accountLastUsed] || {};
        enabled = res[STORAGE_KEYS.accountSwitcher] === true;

        if (!enabled && res[STORAGE_KEYS.accountSwitcher] !== false) {
          const check = await safeSendMessage({ type: 'CHECK_SWITCHER_ENABLED' });
          if (check?.enabled) enabled = true;
        }

        if (enabled && !isSpeedBlocked()) startLifecycle();
      });

      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        let shouldRefresh = false;

        if (changes[STORAGE_KEYS.accountSwitcher]) {
          enabled = changes[STORAGE_KEYS.accountSwitcher].newValue === true;
          if (enabled && !isSpeedBlocked()) startLifecycle();
          else stopLifecycle();
        }
        if (changes[STORAGE_KEYS.activeAccountIndex]) {
          activeAccountIndex = Number.isInteger(changes[STORAGE_KEYS.activeAccountIndex].newValue) ? changes[STORAGE_KEYS.activeAccountIndex].newValue : 0;
          shouldRefresh = true;
        }
        if (changes.tw_accounts) { accounts = Array.isArray(changes.tw_accounts.newValue) ? changes.tw_accounts.newValue : []; shouldRefresh = true; }
        if (changes.tw_accounts_updated && refreshDoneCallback) refreshDoneCallback();
        if (changes.tw_account_colors) { accountColors = changes.tw_account_colors.newValue || {}; shouldRefresh = true; }
        if (changes[STORAGE_KEYS.accountLastUsed]) { lastUsedMap = changes[STORAGE_KEYS.accountLastUsed].newValue || {}; shouldRefresh = true; }
        if (changes[STORAGE_KEYS.blissMode]) {
          blissMode = normalizeBlissMode(changes[STORAGE_KEYS.blissMode].newValue);
          themeDirty = true;
          syncTheme();
        }

        if (enabled && !isSpeedBlocked() && shouldRefresh) refreshBadgesAndList();
      });
    }
  } catch {}
})();
