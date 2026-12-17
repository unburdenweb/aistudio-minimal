(() => {
  'use strict';

  const {
    STORAGE_KEYS, MAX_CODEBLOCK_CHARS, OVERLAY_CSS,
    isNewChatUrl, setNativeValue, createAutoResize, recordAccountUsed,
    showOverlayRefreshPill, consumeCodeblockPaste, initFastCodeblockPaste,
    wrapWithCodeFence, getAccountPrefix, getUserIndexFromUrl, getSavedModelForUser, saveModelForUser,
    normalizeBlissMode, getCachedBlissMode, cacheBlissMode, saveBlissMode,
    applyBlissClasses, resolveBlissCommand, getBlissPhotoUrl
  } = window.AI_STUDIO_EXT;

  const HOST_ID = 'tm-gemini-minimal-host';
  const SAVE_ALERT_HOST_ID = 'tm-unsaved-alert-host';
  const ACTIVE_CLASS = 'tw-gemini-active';
  const SHOW_MENUS_CLASS = 'tw-show-menus';
  const DECISION_CLASS = 'tw-decision-mode';
  const PEEK_CLASS = 'tw-save-peeking';
  const PEEK_SYSINST_CLASS = 'tw-sysinst-peeking';
  const PEEK_SYSINST_PANEL_CLASS = 'tw-sysinst-panel-peeking';
  const CACHE_KEYS = {
    directOverlay: 'tm_aistudio_direct_nav_overlay',
    sidebarCollapse: 'tm_aistudio_sidebar_collapse',
    autoExpandThinking: 'tm_aistudio_auto_expand_thinking',
    autoCloseCodeblocks: 'tm_aistudio_auto_close_codeblocks',
    autoSystemInstructions: 'tm_aistudio_auto_sysinst',
    systemInstructionsText: 'tm_aistudio_sysinst_text',
    easterEggs: 'tm_aistudio_easter_eggs',
    newTabFocus: 'tm_aistudio_newtab_focus'
  };
  const TOOL_WRAPPER_SEL = 'ms-run-settings-slide-toggle[toggleclass="search-as-a-tool-toggle"], ms-browse-as-a-tool';
  const SYS_INST_CARD_SEL = 'ms-right-side-panel [data-test-system-instructions-card], ms-right-side-panel .system-instructions-card, [data-test-system-instructions-card], .system-instructions-card';
  const RUN_BTN_SEL = 'button.run-button, ms-run-button button, [data-test-id="run-button"]';
  const MENU_TRIGGER_SEL = 'ms-playground-toolbar .overflow-menu-wrapper button[aria-label="View more actions"], ms-playground-toolbar button.mat-mdc-menu-trigger[aria-label="View more actions"]';
  const SAVE_MENU_BTN_SEL = '.cdk-overlay-container button[data-test-manual-save]';
  const DEFAULT_TOOLS = [
    { sel: 'ms-run-settings-slide-toggle[toggleclass="search-as-a-tool-toggle"] button[role="switch"]' },
    { sel: 'ms-browse-as-a-tool button[role="switch"]' }
  ];
  const THOUGHT_LEAF_SKIP_TAGS = new Set(['MS-CMARK-NODE', 'MS-CODE-BLOCK', 'P', 'PRE', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SVG', 'BUTTON']);

  let shadowRoot = null;
  let overlayCleanup = null;
  let isDismissed = false;
  let isSubmitting = false;
  let isFlushingDraft = false;
  let toolsTimer = 0;
  let toolsChecks = 0;
  let overlayObserver = null;
  let overlayCheckRaf = 0;
  let foldObserver = null;
  let observedFoldTarget = null;
  let foldSyncTimer = 0;
  let thoughtScrollTimer = 0;
  let lastPath = location.pathname;
  let pendingDraft = '';
  const handledPayloadIds = new Set();

  let saveState = 'saved'; // 'saved' | 'saving' | 'unsaved'
  let saveCheckTimer = 0;
  let saveFollowupTimer = 0;
  let streamPollTimer = 0;
  let wakeTickTimer = 0;
  let genKeepaliveActive = false;
  let genLockRelease = null;
  let genAudio = null;
  let wasStreaming = false;
  let isPeekingSaveMenu = false;
  let isPeekingSysInst = false;
  let isBypassingSysInstSend = false;
  let isForceSaving = false;
  let sysInstTimer = 0;
  let sysInstPromise = null;
  let userTouchedSysInst = false;
  let sysInstDismissed = false;
  let sysInstObservedLoaded = null;
  let sysInstState = { done: false, attempts: 0 };
  const EMPTY_SYSINST_SUBTITLE_RE = /^(?:optional\b|add\b|none\b|empty\b|enter\b|write\b|define\b|no system\b|custom instructions\b)/i;
  let resolveStorageLoaded = () => {};
  const storageLoadedPromise = new Promise(r => { resolveStorageLoaded = r; });
  let lastUserKeyAt = 0;
  let saveAlertShadow = null;
  let toolbarResizeObserver = null;
  let observedToolbarEl = null;
  let menuDomObserver = null;
  let observedOverlayContainer = null;
  let modelObserver = null;
  let panelModelObserver = null;
  let observedModelBody = null;
  let observedModelPanel = null;
  let modelSyncTimer = 0;
  let thoughtMutationSeen = true;

  let autoThoughtState = new WeakMap();
  let autoThoughtCollapseState = new WeakMap();
  let autoCodeblockState = new WeakMap();
  const thoughtScrollBoxesCache = new WeakMap();
  const lastAutoScrollTop = new WeakMap();
  let userPausedScrollBoxes = new WeakSet();
  const userTouchedThoughts = new WeakSet();
  let userTouchedCollapsedThoughts = new WeakSet();
  let prunedSuppressedThoughts = new WeakSet();
  const userTouchedCodeblocks = new WeakSet();

  const prefs = {
    directOverlay: true,
    sidebarCollapse: true,
    autoExpandThinking: true,
    autoCloseCodeblocks: true,
    autoSystemInstructions: false,
    systemInstructionsText: '',
    easterEggs: false,
    newTabFocus: 'prompt',
    blissMode: getCachedBlissMode()
  };
  try {
    for (const k of ['directOverlay', 'sidebarCollapse', 'autoExpandThinking', 'autoCloseCodeblocks', 'autoSystemInstructions', 'easterEggs']) {
      const v = localStorage.getItem(CACHE_KEYS[k]);
      if (v === '0' || v === '1') prefs[k] = v === '1';
    }
    const cachedSysInst = localStorage.getItem(CACHE_KEYS.systemInstructionsText);
    if (typeof cachedSysInst === 'string') prefs.systemInstructionsText = cachedSysInst;
    if (localStorage.getItem(CACHE_KEYS.newTabFocus) === 'url') prefs.newTabFocus = 'url';
  } catch {}
  const syncEasterEggsClass = () => document.documentElement?.classList.toggle('tw-easter-eggs', Boolean(prefs.easterEggs));
  syncEasterEggsClass();

  let toolState = DEFAULT_TOOLS.map(() => ({ done: false, attempts: 0, lastClick: 0 }));

  const isSpeedMode = () => Boolean(window.AI_STUDIO_SPEED_MODE);
  const $ = (s, root = document) => root?.querySelector(s) ?? null;
  const clean = v => (v || '').replace(/\s+/g, ' ').trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const nextTick = fn => (document.hidden ? setTimeout(fn, 16) : requestAnimationFrame(fn));
  const queryFirst = (sels, match = Boolean) => { for (const s of sels) { const n = $(s); if (n && match(n)) return n; } return null; };
  const el = (tag, props = {}, ...children) => {
    const n = Object.assign(document.createElement(tag), props);
    if (children.length) n.append(...children);
    return n;
  };

  const isDecisionMode = () => {
    if (location.search.includes('gemini-decision')) {
      const param = new URLSearchParams(location.search).get('model') || '';
      if (param.startsWith('gemini-decision')) return true;
    }
    const title = clean($('ms-right-side-panel button.model-selector-card > .title, ms-right-side-panel button.model-selector-card .title')?.textContent);
    return /^Gemini Decision/i.test(title);
  };
  const isNewChat = () => isNewChatUrl(location.href);
  const hasTurns = () => Boolean($('[data-turn-role="Model" i], [data-turn-role="User" i], .chat-turn-container.model, .chat-turn-container.user, ms-chat-turn .turn-content, ms-chat-turn ms-text-chunk, ms-chat-turn ms-prompt-chunk'));
  const getNativeTextarea = () => queryFirst(['textarea[formcontrolname="promptText"]', 'ms-prompt-box textarea', 'textarea[aria-label*="prompt" i]'], n => !n.closest(`#${HOST_ID}`));

  function isModelStreaming() {
    for (const node of document.querySelectorAll('ms-run-button, ms-run-button button, button.run-button, [data-test-id="run-button"], button.stop-button')) {
      if (node.classList.contains('stoppable') || node.classList.contains('stop-button')) return true;
      const aria = `${node.getAttribute('aria-label') || ''} ${node.getAttribute('mattooltip') || ''}`;
      if (/\b(?:stop|cancel|interrupt)\b/i.test(aria)) return true;
      const txt = clean(node.textContent);
      if (/\b(?:stop|stop_circle|cancel)\b/i.test(txt)) return true;
    }
    return false;
  }

  function acquireGenLock() {
    if (genLockRelease || !navigator.locks?.request) return;
    try {
      navigator.locks.request('tm_ai_studio_generating', () => new Promise(resolve => {
        genLockRelease = resolve;
      })).catch(() => {});
    } catch {}
  }

  function releaseGenLock() {
    if (!genLockRelease) return;
    try { genLockRelease(); } catch {}
    genLockRelease = null;
  }

  function startAudioKeepalive() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!genAudio) {
        if (!navigator.userActivation?.isActive) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 15;
        gain.gain.setValueAtTime(0, ctx.currentTime);
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        genAudio = { ctx, gain, osc };
      }
      if (genAudio.ctx.state === 'suspended') {
        genAudio.ctx.resume().catch(() => {});
      }
      const t = genAudio.ctx.currentTime;
      genAudio.gain.gain.cancelScheduledValues(t);
      genAudio.gain.gain.setValueAtTime(genAudio.gain.gain.value, t);
      genAudio.gain.gain.linearRampToValueAtTime(0.001, t + 0.03);
    } catch {}
  }

  function stopAudioKeepalive() {
    if (!genAudio) return;
    const { ctx, osc, gain } = genAudio;
    genAudio = null;
    try {
      const t = ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0, t + 0.02);
    } catch {}
    setTimeout(() => {
      try { osc.stop(); } catch {}
      try { ctx.close(); } catch {}
    }, 40);
  }

  function startGenerationKeepalive() {
    acquireGenLock();
    startAudioKeepalive();
    if (!genKeepaliveActive) {
      genKeepaliveActive = true;
      window.dispatchEvent(new CustomEvent('tm-generating-state', { detail: true }));
      try {
        if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'GENERATION_STARTED' }).catch(() => {});
      } catch {}
    }
    if (!wakeTickTimer) {
      wakeTickTimer = setInterval(() => {
        if (!isModelStreaming()) {
          stopGenerationKeepalive();
          return;
        }
        if (document.hidden || !document.hasFocus()) {
          window.dispatchEvent(new CustomEvent('tm-wake-tick'));
        }
      }, 500);
    }
  }

  function stopGenerationKeepalive() {
    clearInterval(wakeTickTimer);
    wakeTickTimer = 0;
    releaseGenLock();
    stopAudioKeepalive();
    if (genKeepaliveActive) {
      genKeepaliveActive = false;
      window.dispatchEvent(new CustomEvent('tm-generating-state', { detail: false }));
      try {
        if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'GENERATION_STOPPED' }).catch(() => {});
      } catch {}
    }
  }

  function injectTextToNative(text, cursorPos = null) {
    const native = getNativeTextarea();
    if (!native) return;
    native.focus();
    setNativeValue(native, text);
    const pos = cursorPos == null ? native.value.length : Math.min(cursorPos, native.value.length);
    native.selectionStart = native.selectionEnd = pos;
  }

  function flushPendingDraft() {
    if (!pendingDraft || !isDismissed) return;
    const native = getNativeTextarea();
    if (!native) return;
    if (!native.value) injectTextToNative(pendingDraft);
    pendingDraft = '';
    native.focus();
  }

  function schedulePendingDraftFlush() {
    if (!pendingDraft || isFlushingDraft) return;
    isFlushingDraft = true;
    (async () => {
      try {
        for (let t = Date.now(); Date.now() - t < 8000 && pendingDraft && isDismissed && isNewChat() && !getNativeTextarea();) {
          await sleep(50);
        }
        if (pendingDraft && isDismissed && isNewChat()) flushPendingDraft();
      } finally {
        isFlushingDraft = false;
      }
    })();
  }

  function dismissToNative(draftText = '', cursorPos = null, shouldFocus = true) {
    const nativeNow = getNativeTextarea();
    if (nativeNow) {
      dismissOverlay();
      if (shouldFocus) nativeNow.focus();
      if (draftText) {
        if (shouldFocus) injectTextToNative(draftText, cursorPos);
        else setNativeValue(nativeNow, draftText);
      }
      return;
    }
    pendingDraft = draftText;
    dismissOverlay();
    (async () => {
      for (let t = Date.now(); Date.now() - t < 8000 && isDismissed && isNewChat() && !getNativeTextarea();) {
        await sleep(50);
      }
      const native = getNativeTextarea();
      if (!native || !isDismissed || !isNewChat()) return;
      if (pendingDraft && !native.value) {
        if (shouldFocus) injectTextToNative(pendingDraft, cursorPos);
        else setNativeValue(native, pendingDraft);
      }
      pendingDraft = '';
      if (shouldFocus) native.focus();
    })();
  }

  function handleOverlayPaste(e) {
    if (isSpeedMode() || isDismissed || !document.getElementById(HOST_ID)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (isSubmitting) return;

    const cd = e.clipboardData;
    const ta = $('textarea', shadowRoot);
    const hasFiles = Boolean(cd?.files?.length || [...(cd?.items || [])].some(i => i.kind === 'file' || i.type.startsWith('image/')));

    if (hasFiles) {
      dismissToNative(ta?.value || '');
      return;
    }

    const codeblockShortcut = consumeCodeblockPaste();
    const pasted = cd?.getData('text/plain') || cd?.getData('text') || '';
    const before = ta?.value ? ta.value.slice(0, ta.selectionStart ?? ta.value.length) : '';
    const after = ta?.value ? ta.value.slice(ta.selectionEnd ?? ta.value.length) : '';
    let chunk = pasted;
    if (codeblockShortcut && pasted && pasted.length <= MAX_CODEBLOCK_CHARS) {
      chunk = wrapWithCodeFence(pasted, before, after);
    }

    const combined = before + chunk + after;
    const cursorPos = before.length + chunk.length;
    dismissToNative(combined, cursorPos);
  }

  function updateOverlayModelPill(name) {
    if (!shadowRoot) return;
    const pill = $('.model-pill', shadowRoot);
    const label = $('.model-pill-name', shadowRoot);
    if (!pill || !label) return;
    const cleanName = clean(name);
    pill.hidden = !cleanName;
    if (cleanName && label.textContent !== cleanName) label.textContent = cleanName;
  }

  function updateOverlaySysInstPill() {
    if (!shadowRoot) return;
    const pill = $('.sysinst-pill', shadowRoot);
    if (!pill) return;
    const active = !isSpeedMode() && !isDecisionMode() && isNewChat() && !hasTurns() && (
      (prefs.autoSystemInstructions && Boolean(prefs.systemInstructionsText.trim()) && !sysInstDismissed && !userTouchedSysInst) ||
      sysInstObservedLoaded === true
    );
    pill.hidden = !active;
  }

  function syncOverlayTheme() {
    const host = document.getElementById(HOST_ID);
    if (!host) return;
    const isDark = detectDarkTheme();
    host.classList.toggle('tw-dark', isDark);
    host.classList.toggle('tw-light', !isDark);
    applyBlissClasses(host, prefs.blissMode);
  }

  function removeOverlay() {
    if (overlayCheckRaf) {
      cancelAnimationFrame(overlayCheckRaf);
      overlayCheckRaf = 0;
    }
    overlayCleanup?.();
    overlayCleanup = null;
    document.documentElement.classList.remove(ACTIVE_CLASS);
    document.getElementById(HOST_ID)?.remove();
    document.getElementById('tm-overlay-refresh-pill')?.remove();
    shadowRoot = null;
    overlayObserver?.disconnect();
    overlayObserver = null;
  }

  function dismissOverlay() {
    isDismissed = true;
    removeOverlay();
    positionSaveAlert();
  }

  function lockOverlay() {
    isSubmitting = true;
    const ta = $('textarea', shadowRoot);
    if (ta) ta.readOnly = true;
  }

  function ensureDefaultTools() {
    if (isSpeedMode()) return true;
    if (toolState.every(s => s.done || s.attempts >= 3)) return true;
    if (isDecisionMode() || !isNewChat() || hasTurns()) return true;
    const now = Date.now();
    DEFAULT_TOOLS.forEach(({ sel }, idx) => {
      const state = toolState[idx];
      if (state.done || state.attempts >= 3) return;
      const btn = $(sel);
      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
      if (btn.getAttribute('aria-checked') === 'true') state.done = true;
      else if (now - state.lastClick > 250) {
        state.attempts++;
        state.lastClick = now;
        btn.click();
      }
    });
    return toolState.every(s => s.done || s.attempts >= 3);
  }

  const needsAutoSysInst = () => (
    !isSpeedMode() &&
    !isDecisionMode() &&
    isNewChat() &&
    !hasTurns() &&
    prefs.autoSystemInstructions &&
    Boolean(prefs.systemInstructionsText.trim()) &&
    !sysInstState.done &&
    !userTouchedSysInst &&
    !sysInstDismissed
  );

  function findInlineSysInstTextarea() {
    return queryFirst([
      'ms-system-instructions textarea',
      'textarea[aria-label*="system instruction" i]',
      'textarea[placeholder*="system instruction" i]'
    ], n => !n.closest(`#${HOST_ID}`) && !n.closest('.cdk-overlay-container'));
  }

  function findDialogSysInstTextarea() {
    return queryFirst([
      '.cdk-overlay-container mat-dialog-container textarea',
      '.cdk-overlay-container [role="dialog"] textarea',
      '.cdk-overlay-container ms-system-instructions textarea',
      'ms-system-instructions textarea',
      'textarea[aria-label*="system instruction" i]',
      'textarea[placeholder*="system instruction" i]'
    ], n => !n.closest(`#${HOST_ID}`));
  }

  async function ensureSystemInstructions({ beforeSend = false } = {}) {
    if (sysInstPromise) return sysInstPromise;
    if (!beforeSend && !needsAutoSysInst()) return sysInstState.done;

    sysInstPromise = (async () => {
      if (beforeSend) await Promise.race([storageLoadedPromise, sleep(400)]);
      if (!needsAutoSysInst()) return sysInstState.done;

      const text = prefs.systemInstructionsText;
      const inlineTa = findInlineSysInstTextarea();
      if (inlineTa) {
        if (!inlineTa.value.trim()) setNativeValue(inlineTa, text);
        sysInstObservedLoaded = Boolean(inlineTa.value.trim());
        sysInstState.done = true;
        syncSysInstCardState();
        return true;
      }

      if (!beforeSend && $('.cdk-overlay-container .cdk-overlay-pane')) {
        return false;
      }

      let card = $(SYS_INST_CARD_SEL);
      let openedPanel = false;

      if (!card && beforeSend && !isRightSidebarOpen()) {
        const openBtn = findRightOpenBtn();
        if (openBtn) {
          document.documentElement.classList.add(PEEK_SYSINST_PANEL_CLASS);
          openedPanel = true;
          openBtn.click();
          for (let i = 0; i < 40; i++) {
            card = $(SYS_INST_CARD_SEL);
            if (card) break;
            await sleep(30);
          }
        }
      }

      if (!card) {
        document.documentElement.classList.remove(PEEK_SYSINST_PANEL_CLASS);
        return false;
      }

      const focusSnap = captureFocusState();
      isPeekingSysInst = true;
      document.documentElement.classList.add(PEEK_SYSINST_CLASS);

      try {
        card.click();
        let ta = null;
        for (let i = 0; i < 40; i++) {
          ta = findDialogSysInstTextarea();
          if (ta) break;
          await sleep(25);
        }

        if (ta) {
          if (!ta.value.trim()) {
            setNativeValue(ta, text);
            ta.dispatchEvent(new Event('blur', { bubbles: true }));
            await sleep(90);

            const dialog = ta.closest('mat-dialog-container, [role="dialog"], .cdk-overlay-pane, ms-system-instructions');
            const saveBtn = dialog ? [...dialog.querySelectorAll('button:not(:disabled)')].find(b =>
              /^(?:save|apply|done|ok)$/i.test(clean(b.textContent)) ||
              /^(?:save|apply)\b/i.test(clean(b.getAttribute('aria-label')))
            ) : null;
            if (saveBtn) {
              saveBtn.click();
              await sleep(40);
            }
          }
          sysInstObservedLoaded = Boolean(ta.value.trim());
          sysInstState.done = true;
        }

        const openDialog = $('.cdk-overlay-container mat-dialog-container, .cdk-overlay-container [role="dialog"], .cdk-overlay-container ms-system-instructions');
        if (openDialog) {
          const closeBtn = queryFirst([
            '.cdk-overlay-container button[aria-label*="close" i]',
            '.cdk-overlay-container button[mat-dialog-close]',
            '.cdk-overlay-container button.close-button'
          ], b => !b.disabled);
          if (closeBtn) {
            closeBtn.click();
          } else {
            const backdrop = $('.cdk-overlay-container .cdk-overlay-backdrop');
            if (backdrop) backdrop.click();
            else openDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
          }
          for (let i = 0; i < 16; i++) {
            if (!$('.cdk-overlay-container mat-dialog-container, .cdk-overlay-container [role="dialog"], .cdk-overlay-container ms-system-instructions')) break;
            await sleep(20);
          }
        }

        if (openedPanel && isRightSidebarOpen()) {
          queryFirst([
            'ms-right-side-panel button[aria-label="Close panel"]',
            'ms-right-side-panel .overlay-header button[aria-label*="close" i]',
            'ms-playground-toolbar button[aria-label*="run settings" i]',
            'button[aria-label*="close run settings" i]'
          ], b => !b.disabled)?.click();
        }
      } finally {
        document.documentElement.classList.remove(PEEK_SYSINST_CLASS, PEEK_SYSINST_PANEL_CLASS);
        isPeekingSysInst = false;
        if (document.getElementById(HOST_ID) && !isDismissed && !isSubmitting) {
          focusOverlayIfActive();
        } else {
          restoreFocusState(focusSnap);
        }
      }

      syncSysInstCardState();
      updateOverlaySysInstPill();
      return sysInstState.done;
    })();

    try {
      return await sysInstPromise;
    } finally {
      sysInstPromise = null;
    }
  }

  async function clearSystemInstructions() {
    userTouchedSysInst = true;
    sysInstDismissed = true;
    sysInstState.done = false;
    updateOverlaySysInstPill();
    if (sysInstPromise) await sysInstPromise;
    if (isSpeedMode() || !isNewChat() || hasTurns()) return;

    const inlineTa = findInlineSysInstTextarea();
    if (inlineTa) {
      if (inlineTa.value.trim()) setNativeValue(inlineTa, '');
      sysInstObservedLoaded = false;
      syncSysInstCardState();
      updateOverlaySysInstPill();
      return;
    }

    if (sysInstObservedLoaded === false) return;

    let card = $(SYS_INST_CARD_SEL);
    let openedPanel = false;
    if (!card && !isRightSidebarOpen()) {
      const openBtn = findRightOpenBtn();
      if (openBtn) {
        document.documentElement.classList.add(PEEK_SYSINST_PANEL_CLASS);
        openedPanel = true;
        openBtn.click();
        for (let i = 0; i < 30; i++) {
          card = $(SYS_INST_CARD_SEL);
          if (card) break;
          await sleep(30);
        }
      }
    }
    if (!card) {
      document.documentElement.classList.remove(PEEK_SYSINST_PANEL_CLASS);
      return;
    }

    const focusSnap = captureFocusState();
    isPeekingSysInst = true;
    document.documentElement.classList.add(PEEK_SYSINST_CLASS);
    try {
      card.click();
      let ta = null;
      for (let i = 0; i < 40; i++) {
        ta = findDialogSysInstTextarea();
        if (ta) break;
        await sleep(25);
      }
      if (ta && ta.value.trim()) {
        setNativeValue(ta, '');
        ta.dispatchEvent(new Event('blur', { bubbles: true }));
        await sleep(90);

        const dialog = ta.closest('mat-dialog-container, [role="dialog"], .cdk-overlay-pane, ms-system-instructions');
        const saveBtn = dialog ? [...dialog.querySelectorAll('button:not(:disabled)')].find(b =>
          /^(?:save|apply|done|ok)$/i.test(clean(b.textContent)) ||
          /^(?:save|apply)\b/i.test(clean(b.getAttribute('aria-label')))
        ) : null;
        if (saveBtn) {
          saveBtn.click();
          await sleep(40);
        }
      }
      sysInstObservedLoaded = false;

      const openDialog = $('.cdk-overlay-container mat-dialog-container, .cdk-overlay-container [role="dialog"], .cdk-overlay-container ms-system-instructions');
      if (openDialog) {
        const closeBtn = queryFirst([
          '.cdk-overlay-container button[aria-label*="close" i]',
          '.cdk-overlay-container button[mat-dialog-close]',
          '.cdk-overlay-container button.close-button'
        ], b => !b.disabled);
        if (closeBtn) {
          closeBtn.click();
        } else {
          const backdrop = $('.cdk-overlay-container .cdk-overlay-backdrop');
          if (backdrop) backdrop.click();
          else openDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        }
        for (let i = 0; i < 16; i++) {
          if (!$('.cdk-overlay-container mat-dialog-container, .cdk-overlay-container [role="dialog"], .cdk-overlay-container ms-system-instructions')) break;
          await sleep(20);
        }
      }

      if (openedPanel && isRightSidebarOpen()) {
        findRightCollapseBtn()?.click();
      }
    } finally {
      document.documentElement.classList.remove(PEEK_SYSINST_CLASS, PEEK_SYSINST_PANEL_CLASS);
      isPeekingSysInst = false;
      if (document.getElementById(HOST_ID) && !isDismissed && !isSubmitting) {
        focusOverlayIfActive();
      } else {
        restoreFocusState(focusSnap);
      }
      syncSysInstCardState();
      updateOverlaySysInstPill();
    }
  }

  function scheduleSysInstSetup() {
    clearTimeout(sysInstTimer);
    sysInstTimer = 0;
    if (isSpeedMode()) return;
    sysInstState.attempts = 0;
    const step = async () => {
      sysInstTimer = 0;
      if (isSpeedMode() || !isNewChat() || hasTurns() || sysInstState.done || userTouchedSysInst) return;
      await Promise.race([storageLoadedPromise, sleep(250)]);
      if (!needsAutoSysInst()) return;
      if ($(SYS_INST_CARD_SEL) || findInlineSysInstTextarea()) {
        await ensureSystemInstructions({ beforeSend: false });
        if (sysInstState.done) return;
      }
      if (++sysInstState.attempts < 24) {
        sysInstTimer = setTimeout(step, 250);
      }
    };
    sysInstTimer = setTimeout(step, 180);
  }

  function scheduleToolsSetup() {
    clearTimeout(toolsTimer);
    if (isSpeedMode()) return;
    toolsChecks = 0;
    const step = () => {
      toolsTimer = 0;
      if (isSpeedMode() || ensureDefaultTools() || ++toolsChecks >= 24) return;
      toolsTimer = setTimeout(step, 250);
    };
    toolsTimer = setTimeout(step, 150);
    scheduleSysInstSetup();
  }

  const areToolsSettled = () => isDecisionMode() || !isNewChat() || hasTurns() || DEFAULT_TOOLS.every(({ sel }, idx) =>
    toolState[idx].done || toolState[idx].attempts >= 3 || $(sel)?.getAttribute('aria-checked') === 'true'
  );

  function checkToolsState(timers) {
    const now = Date.now();
    if (!timers.tools) timers.tools = now;
    if (!timers.settings && $('ms-right-side-panel ms-run-settings .settings-items-wrapper')) timers.settings = now;
    ensureDefaultTools();
    const timedOut = timers.settings ? now - timers.settings >= 1200 : now - timers.tools >= 2000;
    return areToolsSettled() || timedOut;
  }

  async function waitForPageReady() {
    const start = Date.now();
    const timers = { tools: 0, settings: 0 };
    while (Date.now() - start < 15000) {
      if (isDecisionMode() || !isNewChat()) return false;
      if (getNativeTextarea() && $(RUN_BTN_SEL) && checkToolsState(timers)) return true;
      await sleep(50);
    }
    return Boolean(getNativeTextarea());
  }

  async function clickRunWhenReady() {
    let btn = $(RUN_BTN_SEL);
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
      for (let i = 0; i < 40; i++) {
        await sleep(35);
        btn = $(RUN_BTN_SEL);
        if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') break;
      }
    }
    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
      recordAccountUsed();
      startAudioKeepalive();
      btn.click();
      trackStreamCompletion();
    } else {
      const native = getNativeTextarea();
      if (native) {
        recordAccountUsed();
        startAudioKeepalive();
        native.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }));
        trackStreamCompletion();
      }
    }
  }

  async function submitPrompt(text) {
    if (!text?.trim() || isSubmitting) return;
    startAudioKeepalive();
    lockOverlay();
    try {
      if (!(await waitForPageReady()) || !getNativeTextarea()) return;
      await ensureSystemInstructions({ beforeSend: true });
      injectTextToNative(text);
      dismissOverlay();
      await clickRunWhenReady();
    } finally {
      isSubmitting = false;
      const ta = $('textarea', shadowRoot);
      if (ta) ta.readOnly = false;
    }
  }

  /* ==========================================================================
     UNSAVED CHANGES HEURISTIC & ALERT UNDER MENU BUTTON
     ========================================================================== */
  function detectDarkTheme() {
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

  function readSaveMenuButtonState(btn) {
    if (!btn) return 'unknown';
    const text = clean(btn.textContent);
    const indicator = clean($('ms-drive-save-indicator .indicator, ms-drive-save-indicator', btn)?.textContent);
    const isDisabled = btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.classList.contains('mat-mdc-menu-item-disabled');

    if (/\bsaving\b/i.test(text) || /^(?:sync|autorenew|hourglass|pending)/i.test(indicator)) {
      return 'saving';
    }
    if (/\b(?:error|failed|unable|offline)\b/i.test(text) || /^(?:error|warning|cloud_off|sync_problem)/i.test(indicator)) {
      return 'unsaved';
    }
    if (isDisabled || /\bsaved\b/i.test(text) || /^check/i.test(indicator)) {
      return 'saved';
    }
    return 'unsaved';
  }

  function captureFocusState() {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) return null;
    const snap = { el: active };
    if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
      try {
        snap.start = active.selectionStart;
        snap.end = active.selectionEnd;
        snap.dir = active.selectionDirection;
      } catch {}
    }
    return snap;
  }

  function restoreFocusState(snap) {
    if (!snap) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement) {
        active.blur();
      }
      return;
    }
    if (!snap.el?.isConnected) return;
    try {
      snap.el.focus({ preventScroll: true });
      if (typeof snap.start === 'number' && (snap.el instanceof HTMLTextAreaElement || snap.el instanceof HTMLInputElement)) {
        snap.el.setSelectionRange(snap.start, snap.end ?? snap.start, snap.dir);
      }
    } catch {}
  }

  async function closeOverflowMenu(menuBtn) {
    const backdrop = $('.cdk-overlay-container .cdk-overlay-backdrop');
    if (backdrop) {
      backdrop.click();
    } else if (menuBtn?.getAttribute('aria-expanded') === 'true') {
      const panel = $('.cdk-overlay-container .mat-mdc-menu-panel');
      (panel || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      if (menuBtn.getAttribute('aria-expanded') === 'true') menuBtn.click();
    }
    for (let i = 0; i < 8; i++) {
      if (!$('.cdk-overlay-container .mat-mdc-menu-panel') && menuBtn?.getAttribute('aria-expanded') !== 'true') break;
      await sleep(16);
    }
  }

  function ensureSaveAlertEl() {
    let host = document.getElementById(SAVE_ALERT_HOST_ID);
    if (host) return host;
    host = document.createElement('div');
    host.id = SAVE_ALERT_HOST_ID;
    Object.assign(host.style, {
      position: 'fixed',
      zIndex: '2147483635',
      display: 'none',
      pointerEvents: 'auto'
    });
    saveAlertShadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
      .alert {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 3px 8px; border-radius: 9999px;
        border: 1px solid #f6d57a; background: #fef7e0; color: #9a5b00;
        font-size: 11px; font-weight: 600; line-height: 14px;
        cursor: pointer; white-space: nowrap; user-select: none;
        box-shadow: 0 1px 4px rgba(60, 64, 67, 0.14);
        transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
      }
      .alert:hover:not(:disabled) { background: #fdecc8; border-color: #eab308; }
      .alert:disabled { opacity: 0.78; cursor: wait; }
      .dot { width: 6px; height: 6px; border-radius: 50%; background: #d97706; flex-shrink: 0; }
      .alert.is-saving .dot { background: #1a73e8; }
      :host(.tw-dark) .alert { background: #332914; border-color: #7c5816; color: #fcd34d; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35); }
      :host(.tw-dark) .alert:hover:not(:disabled) { background: #42351a; border-color: #b45309; }
    `;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'alert';
    btn.title = 'Changes not saved to Drive. Click to force Save prompt.';
    btn.append(
      Object.assign(document.createElement('span'), { className: 'dot' }),
      Object.assign(document.createElement('span'), { className: 'label', textContent: 'Unsaved • Save' })
    );
    btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      forceSavePrompt();
    });
    saveAlertShadow.append(style, btn);
    document.documentElement.appendChild(host);
    return host;
  }

  function syncToolbarResizeObserver(toolbar) {
    if (observedToolbarEl === toolbar) return;
    toolbarResizeObserver?.disconnect();
    observedToolbarEl = toolbar;
    if (toolbar && typeof ResizeObserver === 'function') {
      if (!toolbarResizeObserver) toolbarResizeObserver = new ResizeObserver(() => positionSaveAlert());
      toolbarResizeObserver.observe(toolbar);
    }
  }

  function positionSaveAlert() {
    const host = document.getElementById(SAVE_ALERT_HOST_ID);
    const shouldShow = !isSpeedMode() && !document.getElementById(HOST_ID) && (saveState === 'unsaved' || (saveState === 'saving' && isForceSaving));
    if (!shouldShow) {
      if (host) host.style.display = 'none';
      toolbarResizeObserver?.disconnect();
      observedToolbarEl = null;
      return;
    }

    const menuBtn = $(MENU_TRIGGER_SEL);
    if (!menuBtn) {
      if (host) host.style.display = 'none';
      return;
    }
    const rect = menuBtn.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8 || rect.bottom < 0 || rect.right < 0) {
      if (host) host.style.display = 'none';
      return;
    }

    const activeHost = ensureSaveAlertEl();
    syncToolbarResizeObserver(menuBtn.closest('ms-playground-toolbar'));
    activeHost.classList.toggle('tw-dark', detectDarkTheme());

    const btn = $('.alert', saveAlertShadow);
    const label = $('.label', saveAlertShadow);
    if (btn && label) {
      const savingNow = saveState === 'saving' || isForceSaving;
      btn.classList.toggle('is-saving', savingNow);
      btn.disabled = savingNow;
      label.textContent = savingNow ? 'Saving…' : 'Unsaved • Save';
    }

    activeHost.style.top = `${Math.round(rect.bottom + 4)}px`;
    activeHost.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
    activeHost.style.left = 'auto';
    activeHost.style.display = 'block';
  }

  function applySaveState(nextState) {
    if (!nextState || nextState === 'unknown') return;
    saveState = nextState;
    clearTimeout(saveFollowupTimer);
    saveFollowupTimer = 0;

    positionSaveAlert();

    // Only continue polling/checking when it is not saved
    if (saveState === 'unsaved') {
      saveFollowupTimer = setTimeout(() => {
        saveFollowupTimer = 0;
        if (!isSpeedMode() && saveState === 'unsaved') checkSaveStatus();
      }, 6000);
    } else if (saveState === 'saving') {
      saveFollowupTimer = setTimeout(() => {
        saveFollowupTimer = 0;
        if (!isSpeedMode() && saveState === 'saving') checkSaveStatus();
      }, 2000);
    }
  }

  async function peekSaveButtonState() {
    if (isSpeedMode() || document.hidden || isPeekingSaveMenu || isForceSaving || document.getElementById(HOST_ID)) return 'unknown';

    const existingBtn = $(SAVE_MENU_BTN_SEL);
    if (existingBtn) return readSaveMenuButtonState(existingBtn);

    if ($('.cdk-overlay-container .cdk-overlay-pane')) return 'unknown';

    const menuBtn = $(MENU_TRIGGER_SEL);
    if (!menuBtn || menuBtn.disabled || menuBtn.getAttribute('aria-expanded') === 'true') return 'unknown';

    const focusSnap = captureFocusState();
    isPeekingSaveMenu = true;
    document.documentElement.classList.add(PEEK_CLASS);
    let state = 'unknown';

    try {
      menuBtn.click();
      for (let i = 0; i < 8; i++) {
        const btn = $(SAVE_MENU_BTN_SEL);
        if (btn) {
          state = readSaveMenuButtonState(btn);
          break;
        }
        await sleep(16);
      }
      await closeOverflowMenu(menuBtn);
    } finally {
      document.documentElement.classList.remove(PEEK_CLASS);
      restoreFocusState(focusSnap);
      isPeekingSaveMenu = false;
    }

    return state;
  }

  async function checkSaveStatus() {
    clearTimeout(saveCheckTimer);
    saveCheckTimer = 0;
    if (isSpeedMode() || document.getElementById(HOST_ID) || isForceSaving) return;
    if (!hasTurns() && isNewChat()) return;

    const existingBtn = $(SAVE_MENU_BTN_SEL);
    if (existingBtn) {
      applySaveState(readSaveMenuButtonState(existingBtn));
      return;
    }

    const idleWait = Date.now() - lastUserKeyAt;
    if (idleWait < 2500) {
      scheduleSaveCheck(2600 - idleWait);
      return;
    }
    if (isModelStreaming() || $('.cdk-overlay-container .cdk-overlay-pane')) {
      scheduleSaveCheck(2500);
      return;
    }

    const state = await peekSaveButtonState();
    if (state !== 'unknown') applySaveState(state);
  }

  function scheduleSaveCheck(delay = 3500) {
    if (isSpeedMode() || isForceSaving) return;
    if (!hasTurns() && isNewChat()) return;
    clearTimeout(saveCheckTimer);
    saveCheckTimer = setTimeout(() => {
      saveCheckTimer = 0;
      checkSaveStatus();
    }, delay);
  }

  async function forceSavePrompt() {
    if (isSpeedMode() || isForceSaving) return;
    clearTimeout(saveCheckTimer);
    clearTimeout(saveFollowupTimer);
    saveCheckTimer = 0;
    saveFollowupTimer = 0;

    isForceSaving = true;
    saveState = 'saving';
    positionSaveAlert();

    const focusSnap = captureFocusState();
    let openedMenu = false;
    const menuBtn = $(MENU_TRIGGER_SEL);

    try {
      let saveBtn = $(SAVE_MENU_BTN_SEL);
      if (!saveBtn && menuBtn && !menuBtn.disabled) {
        document.documentElement.classList.add(PEEK_CLASS);
        openedMenu = true;
        menuBtn.click();
        for (let i = 0; i < 20; i++) {
          saveBtn = $(SAVE_MENU_BTN_SEL);
          if (saveBtn) break;
          await sleep(20);
        }
      }

      if (!saveBtn) {
        if (openedMenu) await closeOverflowMenu(menuBtn);
        saveState = 'unsaved';
        return;
      }

      const curState = readSaveMenuButtonState(saveBtn);
      if (curState === 'saved') {
        if (openedMenu) await closeOverflowMenu(menuBtn);
        applySaveState('saved');
        return;
      }

      if (curState === 'saving') {
        if (openedMenu) await closeOverflowMenu(menuBtn);
        applySaveState('saving');
        return;
      }

      saveBtn.click();
      document.documentElement.classList.remove(PEEK_CLASS);
      await sleep(60);
      if (openedMenu && $('.cdk-overlay-container .mat-mdc-menu-panel')) {
        await closeOverflowMenu(menuBtn);
      }
      applySaveState('saving');
    } finally {
      document.documentElement.classList.remove(PEEK_CLASS);
      if (!$('.cdk-overlay-container [role="dialog"], .cdk-overlay-container mat-dialog-container')) {
        restoreFocusState(focusSnap);
      }
      isForceSaving = false;
      positionSaveAlert();
    }
  }

  function trackStreamCompletion() {
    clearTimeout(streamPollTimer);
    const streamingNow = isModelStreaming();
    wasStreaming = streamingNow || wasStreaming;
    if (streamingNow) startGenerationKeepalive();

    streamPollTimer = setTimeout(() => {
      streamPollTimer = 0;
      const streaming = isModelStreaming();
      if (streaming) {
        wasStreaming = true;
        startGenerationKeepalive();
        trackStreamCompletion();
      } else {
        stopGenerationKeepalive();
        if (wasStreaming) {
          wasStreaming = false;
          if (!isSpeedMode()) scheduleSaveCheck(3500);
        }
      }
    }, 900);
  }

  function syncMenuOverlayObserver() {
    if (isSpeedMode()) {
      menuDomObserver?.disconnect();
      observedOverlayContainer = null;
      return;
    }
    const oc = $('.cdk-overlay-container');
    if (!oc) return;
    if (!menuDomObserver) {
      menuDomObserver = new MutationObserver(() => {
        if (isPeekingSaveMenu || isForceSaving || isSpeedMode()) return;
        const btn = $(SAVE_MENU_BTN_SEL);
        if (btn) applySaveState(readSaveMenuButtonState(btn));
      });
    }
    if (observedOverlayContainer !== oc || !observedOverlayContainer.isConnected) {
      menuDomObserver.disconnect();
      observedOverlayContainer = oc;
      menuDomObserver.observe(oc, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'class'] });
    }
  }

  /* ==========================================================================
     AUTO-EXPAND THINKING, SCROLL THINKING BOXES & AUTO-CLOSE CODEBLOCKS
     ========================================================================== */
  function findPanelToggle(container, wantExpanded) {
    const candidates = container.querySelectorAll(
      'mat-expansion-panel-header[aria-expanded], button[aria-expanded]:not([aria-haspopup]), [role="button"][aria-expanded]:not([aria-haspopup])'
    );
    let best = null;
    for (const node of candidates) {
      if (node.disabled || node.getAttribute('aria-disabled') === 'true') continue;
      if (node.closest('ms-thought-chunk, ms-code-block, ms-agent-activity-steps') !== container) continue;
      const label = `${node.getAttribute('aria-label') || ''} ${node.getAttribute('mattooltip') || ''} ${node.textContent || ''}`;
      if (/\b(?:copy|download|more|menu|options|settings|share|delete|edit|preview|run|wrap|format)\b/i.test(label) && !/\b(?:thought|thinking|expand|collapse|code)\b/i.test(label)) {
        continue;
      }
      if (node.tagName === 'MAT-EXPANSION-PANEL-HEADER' || /\b(?:thought|thinking|expand|collapse|chevron|arrow|unfold|code)\b/i.test(label)) {
        return node;
      }
      if (!best) best = node;
    }
    if (best) return best;

    const fallbackSel = wantExpanded
      ? 'button[aria-label*="expand" i]:not([aria-haspopup]):not(:disabled)'
      : 'button[aria-label*="collapse" i]:not([aria-haspopup]):not(:disabled)';
    for (const node of container.querySelectorAll(fallbackSel)) {
      if (node.getAttribute('aria-disabled') === 'true') continue;
      if (node.closest('ms-thought-chunk, ms-code-block, ms-agent-activity-steps') !== container) continue;
      const label = node.getAttribute('aria-label') || '';
      if (wantExpanded && /\bcollapse\b/i.test(label)) continue;
      if (!wantExpanded && /\bexpand\b/i.test(label)) continue;
      return node;
    }
    return null;
  }

  const isPrunedThinkingCollapsed = () => (
    document.documentElement.classList.contains('tw-history-2') ||
    document.documentElement.classList.contains('tw-history-3')
  );

  function tryAutoExpandThoughtToggle(toggle, now) {
    if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;
    if (userTouchedThoughts.has(toggle) || prunedSuppressedThoughts.has(toggle)) return false;
    const expanded = toggle.getAttribute('aria-expanded');
    if (expanded === 'true') return false;
    const maxAttempts = expanded === null ? 1 : 2;
    const st = autoThoughtState.get(toggle) || { attempts: 0, lastClick: 0 };
    if (st.attempts >= maxAttempts || now - st.lastClick < 250) return false;
    st.attempts++;
    st.lastClick = now;
    autoThoughtState.set(toggle, st);
    toggle.click();
    return true;
  }

  function tryAutoCollapseThoughtToggle(toggle, now) {
    if (!toggle || toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') return false;
    prunedSuppressedThoughts.add(toggle);
    if (userTouchedCollapsedThoughts.has(toggle)) return false;
    if (toggle.getAttribute('aria-expanded') !== 'true') return false;
    const st = autoThoughtCollapseState.get(toggle) || { attempts: 0, lastClick: 0 };
    if (st.attempts >= 2) return false;
    if (now - st.lastClick < 250) {
      scheduleFoldSync(260 - (now - st.lastClick));
      return false;
    }
    st.attempts++;
    st.lastClick = now;
    autoThoughtCollapseState.set(toggle, st);
    toggle.click();
    return true;
  }

  function scrollBoxToBottom(box) {
    if (userPausedScrollBoxes.has(box)) return;
    const maxTop = box.scrollHeight - box.clientHeight;
    if (maxTop <= 4 || maxTop - box.scrollTop <= 2) return;
    box.scrollTop = box.scrollHeight;
    lastAutoScrollTop.set(box, { top: box.scrollTop, at: Date.now() });
  }

  function findThoughtScrollBoxes(host) {
    const cached = thoughtScrollBoxesCache.get(host);
    if (cached?.length && cached.every(n => n.isConnected)) return cached;
    const found = [];
    const stack = [host];
    while (stack.length) {
      const node = stack.pop();
      const oy = getComputedStyle(node).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') found.push(node);
      for (let c = node.firstElementChild; c; c = c.nextElementSibling) {
        if (!THOUGHT_LEAF_SKIP_TAGS.has(c.tagName)) stack.push(c);
      }
    }
    if (found.length) thoughtScrollBoxesCache.set(host, found);
    return found;
  }

  function scrollThinkingContainers(root) {
    for (const host of root.querySelectorAll('ms-thought-chunk, ms-agent-activity-steps')) {
      for (const box of findThoughtScrollBoxes(host)) {
        if (box.scrollHeight > box.clientHeight + 4 && box.clientHeight > 20) {
          scrollBoxToBottom(box);
        }
      }
    }
  }

  function syncTurnCopyButtons(container) {
    if (!container || isSpeedMode()) return;
    for (const strip of container.querySelectorAll('.turn-action-strip')) {
      if (!$('button.copy-turn-button', strip)) continue;
      if ($('button.tw-big-copy-btn', strip)) continue;
      const icon = el('span', { className: 'material-symbols-outlined tw-big-copy-icon', textContent: 'content_copy', ariaHidden: 'true' });
      const label = el('span', { className: 'tw-big-copy-label', textContent: 'Copy' });
      const bigCopy = el('button', {
        type: 'button',
        className: 'tw-big-copy-btn',
        title: 'Copy response',
        ariaLabel: 'Copy response'
      }, icon, label);
      bigCopy.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        const liveStock = $('button.copy-turn-button', strip);
        if (!liveStock || liveStock.disabled) return;
        liveStock.click();
        icon.textContent = 'check';
        label.textContent = 'Copied';
        clearTimeout(bigCopy._resetTimer);
        bigCopy._resetTimer = setTimeout(() => {
          icon.textContent = 'content_copy';
          label.textContent = 'Copy';
        }, 1500);
      });
      strip.appendChild(bigCopy);
    }
  }

  function syncChatFoldStates() {
    foldSyncTimer = 0;
    if (isSpeedMode()) return;
    const container = $('div.chat-session-content');
    if (!container) return;
    syncTurnCopyButtons(container);

    const now = Date.now();
    const shouldScrollThoughts = thoughtMutationSeen;
    thoughtMutationSeen = false;

    if (isPrunedThinkingCollapsed()) {
      for (const steps of container.querySelectorAll('ms-agent-activity-steps')) {
        if (userTouchedCollapsedThoughts.has(steps) || steps.closest('.tw-prev-response-only')) continue;
        const headerBtn = $('button.steps-header[aria-expanded]', steps) || $('.steps-header-row button[aria-expanded]', steps);
        if (headerBtn) tryAutoCollapseThoughtToggle(headerBtn, now);
      }

      for (const chunk of container.querySelectorAll('ms-thought-chunk')) {
        if (userTouchedCollapsedThoughts.has(chunk) || chunk.closest('.tw-prev-response-only')) continue;
        const parentSteps = chunk.closest('ms-agent-activity-steps');
        if (parentSteps) {
          const parentHeader = $('button.steps-header[aria-expanded], .steps-header-row button[aria-expanded]', parentSteps);
          if (parentHeader?.getAttribute('aria-expanded') === 'false') continue;
        }
        tryAutoCollapseThoughtToggle(findPanelToggle(chunk, false), now);
      }
    } else if (prefs.autoExpandThinking) {
      let didExpandThought = false;

      for (const steps of container.querySelectorAll('ms-agent-activity-steps')) {
        if (userTouchedThoughts.has(steps)) continue;
        const headerBtn = $('button.steps-header[aria-expanded]', steps) || $('.steps-header-row button[aria-expanded]', steps);
        if (headerBtn) {
          if (tryAutoExpandThoughtToggle(headerBtn, now)) didExpandThought = true;
          if (headerBtn.getAttribute('aria-expanded') === 'false') continue;
        }
        for (const stepBtn of steps.querySelectorAll('button.tool-summary-row[aria-expanded]')) {
          if (tryAutoExpandThoughtToggle(stepBtn, now)) didExpandThought = true;
        }
      }

      for (const chunk of container.querySelectorAll('ms-thought-chunk')) {
        if (userTouchedThoughts.has(chunk)) continue;
        const parentSteps = chunk.closest('ms-agent-activity-steps');
        if (parentSteps) {
          const parentHeader = $('button.steps-header[aria-expanded], .steps-header-row button[aria-expanded]', parentSteps);
          if (userTouchedThoughts.has(parentSteps) || (parentHeader && userTouchedThoughts.has(parentHeader)) || parentHeader?.getAttribute('aria-expanded') === 'false') {
            continue;
          }
        }
        if (tryAutoExpandThoughtToggle(findPanelToggle(chunk, true), now)) didExpandThought = true;
      }

      if (didExpandThought || shouldScrollThoughts) {
        scrollThinkingContainers(container);
      }
      if (didExpandThought) {
        clearTimeout(thoughtScrollTimer);
        thoughtScrollTimer = setTimeout(() => {
          thoughtScrollTimer = 0;
          if (!isSpeedMode() && prefs.autoExpandThinking && !isPrunedThinkingCollapsed()) {
            const c = $('div.chat-session-content');
            if (c) scrollThinkingContainers(c);
          }
        }, 260);
      }
    }

    if (prefs.autoCloseCodeblocks) {
      for (const block of container.querySelectorAll('ms-code-block')) {
        if (userTouchedCodeblocks.has(block)) continue;
        const toggle = findPanelToggle(block, false);
        if (!toggle) continue;
        const expanded = toggle.getAttribute('aria-expanded');
        if (expanded === 'false') continue;
        const maxAttempts = expanded === null ? 1 : 2;
        const st = autoCodeblockState.get(block) || { attempts: 0, lastClick: 0 };
        if (st.attempts >= maxAttempts || now - st.lastClick < 250) continue;
        st.attempts++;
        st.lastClick = now;
        autoCodeblockState.set(block, st);
        toggle.click();
      }
    }
  }

  function scheduleFoldSync(delay = 100) {
    if (isSpeedMode() || foldSyncTimer) return;
    foldSyncTimer = setTimeout(syncChatFoldStates, delay);
  }

  function stopFoldObserver() {
    clearTimeout(foldSyncTimer);
    clearTimeout(thoughtScrollTimer);
    foldSyncTimer = 0;
    thoughtScrollTimer = 0;
    foldObserver?.disconnect();
    observedFoldTarget = null;
  }

  function syncFoldObserver() {
    if (isSpeedMode()) {
      stopFoldObserver();
      return;
    }
    syncMenuOverlayObserver();
    const target = $('div.chat-session-content') || document.body;
    if (!target) return;
    if (!foldObserver) {
      foldObserver = new MutationObserver(recs => {
        if (isSpeedMode()) return;
        syncMenuOverlayObserver();
        if (observedFoldTarget === document.body) {
          if ($('div.chat-session-content')) {
            syncFoldObserver();
            thoughtMutationSeen = true;
            scheduleFoldSync(80);
          }
          return;
        }
        let relevant = false;
        for (const r of recs) {
          if (r.addedNodes.length > 0) {
            if (r.addedNodes.length === 1 && r.addedNodes[0] instanceof Element && r.addedNodes[0].classList.contains('tw-big-copy-btn')) {
              continue;
            }
            relevant = true;
            if (r.target instanceof Element && r.target.closest('ms-thought-chunk, ms-agent-activity-steps')) {
              thoughtMutationSeen = true;
            } else {
              for (const n of r.addedNodes) {
                if (n instanceof Element && (n.matches('ms-thought-chunk, ms-agent-activity-steps') || n.querySelector('ms-thought-chunk, ms-agent-activity-steps'))) {
                  thoughtMutationSeen = true;
                  break;
                }
              }
            }
          } else if (r.type === 'characterData' && prefs.autoExpandThinking && r.target.parentElement?.closest('ms-thought-chunk, ms-agent-activity-steps')) {
            relevant = true;
            thoughtMutationSeen = true;
          } else if (r.type === 'attributes' && r.attributeName === 'aria-expanded') {
            relevant = true;
            if (r.target instanceof Element && r.target.closest('ms-thought-chunk, ms-agent-activity-steps')) {
              thoughtMutationSeen = true;
            }
          }
        }
        if (relevant) {
          scheduleFoldSync(isPrunedThinkingCollapsed() && thoughtMutationSeen ? 0 : 100);
          if (isModelStreaming()) trackStreamCompletion();
        }
      });
    }
    if (observedFoldTarget !== target || !observedFoldTarget.isConnected) {
      foldObserver.disconnect();
      observedFoldTarget = target;
      if (target === document.body) {
        foldObserver.observe(target, { childList: true, subtree: true });
      } else {
        foldObserver.observe(target, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-expanded'] });
        thoughtMutationSeen = true;
        scheduleFoldSync(80);
      }
    }
  }

  /* ==========================================================================
     PASSIVE SIDEBAR EDGE-OPEN & WHITESPACE-COLLAPSE
     ========================================================================== */
  const SIDEBAR_INTERACTIVE_SEL = [
    'a', 'button', 'input', 'textarea', 'select', 'label', '[role="button"]', '[role="switch"]', '[role="slider"]',
    '[role="checkbox"]', '[role="menuitem"]', '[role="option"]', '[contenteditable]', 'mat-slide-toggle', 'mat-slider',
    'mat-select', '.mat-mdc-form-field', '.settings-group-header', '.model-selector-card', '.system-instructions-card',
    '[data-test-system-instructions-card]', '.tm-pruner-seg'
  ].join(', ');
  const SIDEBAR_IGNORE_SEL = [
    '#tw-channel-switcher-host', '#tm-overlay-refresh-pill', '#tm-unsaved-alert-host',
    '.cdk-overlay-container', '.items-scrollbar-item', 'ms-prompt-scrollbar', 'ms-scroll-rail',
    'ms-grounding-sources', 'ms-search-entry-point'
  ].join(', ');
  let lastSidebarClickAt = 0;

  function isClickableBtn(b) {
    if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
    const cs = getComputedStyle(b);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && b.getClientRects().length > 0;
  }

  function isLeftSidebarOpen() {
    const closeBtn = $('button[aria-label="Close navigation menu"], button[aria-label="Collapse navigation menu"], ms-navbar-v2 button[aria-label*="close" i]');
    if (closeBtn && isClickableBtn(closeBtn)) return true;

    const nav = $('ms-navbar-v2, ms-navbar');
    if (!nav) return false;
    const navContent = $('.nav-content', nav) || nav;
    const cs = getComputedStyle(navContent);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    if (navContent.classList.contains('collapsed')) return false;
    if (navContent.classList.contains('expanded')) return true;
    return navContent.getBoundingClientRect().width >= 140;
  }

  function isRightSidebarOpen() {
    const panel = $('ms-right-side-panel');
    if (!panel) return false;
    const cs = getComputedStyle(panel);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const rect = panel.getBoundingClientRect();
    return rect.width >= 40 && rect.height >= 40;
  }

  function findLeftCollapseBtn() {
    const direct = queryFirst([
      'button[aria-label="Close navigation menu"]',
      'ms-navbar-v2 button[aria-label*="collapse" i]',
      'ms-navbar-v2 button[aria-label*="navigation" i]',
      'ms-navbar-v2 button[aria-label*="menu" i]',
      'ms-navbar-v2 button[aria-label*="sidebar" i]',
      'ms-navbar-v2 button[aria-label*="close" i]',
      'ms-navbar-v2 button[mattooltip*="collapse" i]',
      'ms-navbar-v2 button[mattooltip*="close" i]'
    ], isClickableBtn);
    if (direct) return direct;
    return [...document.querySelectorAll('ms-navbar-v2 button, ms-navbar button')].find(b =>
      isClickableBtn(b) &&
      /^(?:left_panel_close|menu_open|menu|chevron_left|dock_to_left)$/i.test(clean(b.querySelector('mat-icon, .material-symbols-outlined, .material-icons')?.textContent))
    ) || null;
  }

  function findLeftOpenBtn() {
    const direct = queryFirst([
      'button[aria-label="Open navigation menu"]',
      'ms-navbar-v2 button[aria-label*="open" i][aria-label*="navigation" i]',
      'ms-navbar-v2 button[aria-label*="expand" i]',
      'ms-navbar-v2 button[aria-label*="navigation" i]',
      'button[aria-label*="open navigation" i]',
      'button[aria-label*="open menu" i]',
      'button[mattooltip*="open navigation" i]',
      'button[mattooltip*="open menu" i]'
    ], isClickableBtn);
    if (direct) return direct;
    return [...document.querySelectorAll('ms-navbar-v2 button, ms-navbar button, ms-omnibar button, ms-playground-toolbar button, header button')].find(b =>
      isClickableBtn(b) &&
      /^(?:menu|left_panel_open|dock_to_right|chevron_right|view_sidebar)$/i.test(clean(b.querySelector('mat-icon, .material-symbols-outlined, .material-icons')?.textContent))
    ) || null;
  }

  function findRightOpenBtn() {
    const direct = queryFirst([
      'ms-playground-toolbar button[aria-label*="run settings" i]',
      'button[aria-label*="open run settings" i]',
      'button[aria-label*="toggle run settings" i]',
      'button[aria-label="Run settings" i]',
      'ms-playground-toolbar button[mattooltip*="run settings" i]',
      'ms-chunk-editor button[aria-label*="run settings" i]:not([aria-label*="close" i])',
      'ms-chunk-editor button[mattooltip*="run settings" i]:not([mattooltip*="close" i])'
    ], isClickableBtn);
    if (direct) return direct;
    return [...document.querySelectorAll('ms-playground-toolbar button, ms-omnibar button, ms-chunk-editor button, header button')].find(b =>
      isClickableBtn(b) &&
      /^(?:tune|settings|right_panel_open|sliders|display_settings)$/i.test(clean(b.querySelector('mat-icon, .material-symbols-outlined, .material-icons')?.textContent))
    ) || null;
  }

  function findRightCollapseBtn() {
    const direct = queryFirst([
      'ms-right-side-panel button[aria-label="Close panel"]',
      'ms-right-side-panel .overlay-header button[aria-label*="close" i]',
      'ms-right-side-panel button[mattooltip*="close" i]',
      'ms-playground-toolbar button[aria-label*="run settings" i]',
      'button[aria-label*="close run settings" i]',
      'button[aria-label*="toggle run settings" i]'
    ], isClickableBtn);
    if (direct) return direct;
    return [...document.querySelectorAll('ms-right-side-panel button')].find(b =>
      isClickableBtn(b) &&
      /^(?:close|right_panel_close|chevron_right)$/i.test(clean(b.querySelector('mat-icon, .material-symbols-outlined, .material-icons')?.textContent))
    ) || null;
  }

  function handleSidebarClick(e) {
    if (isSpeedMode() || !prefs.sidebarCollapse || !e.isTrusted || !(e.target instanceof Element)) return;
    if (document.getElementById(HOST_ID) || window.getSelection?.()?.toString().trim()) return;
    if (e.target.closest(SIDEBAR_INTERACTIVE_SEL) || e.target.closest(SIDEBAR_IGNORE_SEL)) return;

    const leftHost = e.target.closest('ms-navbar-v2, ms-navbar');
    if (leftHost && isLeftSidebarOpen()) {
      const navContent = $('.nav-content', leftHost) || leftHost;
      const rect = navContent.getBoundingClientRect();
      if (e.clientX <= rect.left + rect.width + 4) {
        lastSidebarClickAt = Date.now();
        findLeftCollapseBtn()?.click();
      }
      return;
    }
    if (e.target.closest('ms-right-side-panel')) {
      const scroller = e.target.closest('.scrollable-area');
      if (scroller && e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth) return;
      lastSidebarClickAt = Date.now();
      findRightCollapseBtn()?.click();
      return;
    }

    const vw = window.innerWidth || document.documentElement.clientWidth;
    if (!vw) return;

    if (e.clientX <= vw * 0.07) {
      if (!isLeftSidebarOpen()) {
        lastSidebarClickAt = Date.now();
        findLeftOpenBtn()?.click();
      }
      return;
    }
    if (e.clientX >= vw * 0.93) {
      const scroller = e.target.closest('ms-autoscroll-container, .scrollable-area');
      if (scroller && scroller.offsetWidth > scroller.clientWidth && e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth) {
        return;
      }
      if (!isRightSidebarOpen()) {
        lastSidebarClickAt = Date.now();
        findRightOpenBtn()?.click();
      }
    }
  }

  function handleSidebarDblClick(e) {
    if (isSpeedMode() || !prefs.sidebarCollapse || !e.isTrusted || !(e.target instanceof Element)) return;
    if (Date.now() - lastSidebarClickAt < 450) return;
    if (document.getElementById(HOST_ID) || window.getSelection?.()?.toString().trim()) return;
    if (e.target.closest(SIDEBAR_INTERACTIVE_SEL) || e.target.closest(SIDEBAR_IGNORE_SEL)) return;
    if (e.target.closest('pre, code, ms-code-block, .turn-action-strip')) return;

    const scroller = e.target.closest('ms-autoscroll-container, .scrollable-area');
    if (scroller && scroller.offsetWidth > scroller.clientWidth && e.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth) {
      return;
    }

    const leftOpen = isLeftSidebarOpen();
    const rightOpen = isRightSidebarOpen();
    if (leftOpen || rightOpen) {
      if (leftOpen) findLeftCollapseBtn()?.click();
      if (rightOpen) findRightCollapseBtn()?.click();
    } else {
      findLeftOpenBtn()?.click();
      findRightOpenBtn()?.click();
    }
  }

  document.addEventListener('dblclick', handleSidebarDblClick, true);

  /* ==========================================================================
     CENTER EMPTY-STATE MODEL TITLE & PER-USER MODEL MEMORY
     ========================================================================== */
  async function openModelPicker() {
    const findCard = () => $('ms-right-side-panel button.model-selector-card, button.model-selector-card');
    let card = findCard();
    let clickedOpen = false;
    for (let i = 0; i < 60; i++) {
      if (card && (isRightSidebarOpen() || card.getClientRects().length > 0)) break;
      if (!clickedOpen && !isRightSidebarOpen()) {
        const openBtn = findRightOpenBtn();
        if (openBtn) {
          openBtn.click();
          clickedOpen = true;
        }
      }
      await sleep(50);
      card = findCard();
    }
    card?.click();
  }

  function extractEmptyStateModelName(emptyStateEl) {
    const heading = clean($('#empty-state-heading', emptyStateEl)?.textContent);
    if (!heading) return '';
    return clean(heading.replace(/^(?:start\s+building\s+with|build\s+with|chat\s+with|create\s+with|try)\s+/i, ''));
  }

  function syncSysInstCardState() {
    if (isSpeedMode()) return;
    for (const card of document.querySelectorAll(SYS_INST_CARD_SEL)) {
      let loaded = sysInstObservedLoaded;
      if (loaded === null) {
        const sub = clean($('.subtitle, .description', card)?.textContent);
        loaded = Boolean(sub && !EMPTY_SYSINST_SUBTITLE_RE.test(sub));
      }
      card.classList.toggle('tw-sysinst-loaded', Boolean(loaded));
    }
  }

  function syncModelAndEmptyState() {
    modelSyncTimer = 0;
    if (isSpeedMode()) return;

    const panel = $('ms-right-side-panel');
    if (panel !== observedModelPanel) syncPanelModelObserver(panel);
    syncSysInstCardState();

    const selectorTitle = clean($('ms-right-side-panel button.model-selector-card > .title, ms-right-side-panel button.model-selector-card .title')?.textContent);
    const validSelectorTitle = selectorTitle && !/^select\b/i.test(selectorTitle) ? selectorTitle : '';

    const hasDecisionParam = location.search.includes('gemini-decision') &&
      (new URLSearchParams(location.search).get('model') || '').startsWith('gemini-decision');
    if (hasDecisionParam) {
      document.documentElement.classList.add(DECISION_CLASS);
    } else if (validSelectorTitle) {
      document.documentElement.classList.toggle(DECISION_CLASS, /^Gemini Decision/i.test(validSelectorTitle));
    }

    if (validSelectorTitle) {
      saveModelForUser(validSelectorTitle);
      updateOverlayModelPill(validSelectorTitle);
    }

    for (const emptyState of document.querySelectorAll('ms-model-empty-state')) {
      const modelName = validSelectorTitle || extractEmptyStateModelName(emptyState);
      if (!modelName) continue;
      if (!validSelectorTitle) {
        saveModelForUser(modelName);
        updateOverlayModelPill(modelName);
      }
      const headingWrap = $('.empty-state__heading', emptyState) || emptyState;
      let cleanNode = $('button.tw-center-model-name', headingWrap);
      if (!cleanNode) {
        cleanNode = el('button', {
          type: 'button',
          className: 'tw-center-model-name',
          title: 'Choose model'
        });
        cleanNode.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          openModelPicker();
        });
        headingWrap.appendChild(cleanNode);
      }
      if (cleanNode.textContent !== modelName) cleanNode.textContent = modelName;
      emptyState.classList.add('tw-has-clean-model');
    }
  }

  function scheduleModelSync(delay = 50) {
    if (isSpeedMode() || modelSyncTimer) return;
    modelSyncTimer = setTimeout(syncModelAndEmptyState, delay);
  }

  function syncPanelModelObserver(panel = $('ms-right-side-panel')) {
    if (isSpeedMode() || !panel) {
      panelModelObserver?.disconnect();
      observedModelPanel = null;
      return;
    }
    if (!panelModelObserver) {
      panelModelObserver = new MutationObserver(() => {
        if (!isSpeedMode()) scheduleModelSync(40);
      });
    }
    if (observedModelPanel !== panel || !observedModelPanel.isConnected) {
      panelModelObserver.disconnect();
      observedModelPanel = panel;
      panelModelObserver.observe(panel, { childList: true, subtree: true, characterData: true });
    }
  }

  function stopModelObserver() {
    clearTimeout(modelSyncTimer);
    modelSyncTimer = 0;
    modelObserver?.disconnect();
    panelModelObserver?.disconnect();
    observedModelBody = null;
    observedModelPanel = null;
  }

  function syncModelObserver() {
    if (isSpeedMode()) {
      stopModelObserver();
      return;
    }
    if (!document.body) return;
    syncPanelModelObserver();
    if (!modelObserver) {
      modelObserver = new MutationObserver(recs => {
        if (isSpeedMode()) return;
        let sawEmptyOrPanel = false;
        let sawGeneralAdd = false;
        for (const r of recs) {
          if (r.addedNodes.length === 0) continue;
          const t = r.target instanceof Element ? r.target : r.target?.parentElement;
          if (!t) continue;
          if (t.closest(`div.chat-session-content, ms-chat-turn, ms-thought-chunk, ms-prompt-box, #${HOST_ID}, #${SAVE_ALERT_HOST_ID}, .cdk-overlay-container`)) {
            continue;
          }
          if (t.closest('ms-right-side-panel, ms-model-empty-state, ms-zero-state')) {
            sawEmptyOrPanel = true;
            break;
          }
          for (const n of r.addedNodes) {
            if (n instanceof Element && (n.matches('ms-right-side-panel, ms-model-empty-state, ms-zero-state') || n.querySelector('ms-right-side-panel, ms-model-empty-state, ms-zero-state'))) {
              sawEmptyOrPanel = true;
              break;
            }
          }
          if (sawEmptyOrPanel) break;
          sawGeneralAdd = true;
        }
        if (sawEmptyOrPanel || (sawGeneralAdd && !hasTurns())) scheduleModelSync(60);
      });
    }
    if (observedModelBody !== document.body || !observedModelBody.isConnected) {
      modelObserver.disconnect();
      observedModelBody = document.body;
      modelObserver.observe(document.body, { childList: true, subtree: true });
    }
    scheduleModelSync(0);
  }

  /* ==========================================================================
     LAUNCHER HANDOFF & OVERLAY UI
     ========================================================================== */
  function markClaimed(payload) {
    if (!payload || (payload.id && handledPayloadIds.has(payload.id))) return false;
    if (payload.id) handledPayloadIds.add(payload.id);
    return true;
  }

  async function runLaunchPayload(payload) {
    if (!payload) return;
    if (Number.isInteger(payload.expectedAccountIndex) && payload.expectedAccountIndex !== getUserIndexFromUrl()) return;
    if (!markClaimed(payload)) return;
    try {
      if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'CLEAR_PENDING_PAYLOAD' }).catch(() => {});
    } catch {}

    if (payload.skipSystemInstructions) {
      userTouchedSysInst = true;
      sysInstDismissed = true;
      updateOverlaySysInstPill();
    }

    const hasPrompt = Boolean(payload.prompt?.trim());
    const hasFiles = Boolean(payload.files?.length);
    if (payload.autoSubmit === false && !payload.prompt && !hasFiles) {
      dismissOverlay();
      if (payload.skipSystemInstructions) await clearSystemInstructions();
      else if (isNewChat()) scheduleToolsSetup();
      if (payload.openModelPicker) openModelPicker();
      else getNativeTextarea()?.focus();
      return;
    }

    isSubmitting = true;
    if (!isSpeedMode() && prefs.directOverlay) document.documentElement.classList.add(ACTIVE_CLASS);
    lockOverlay();

    try {
      if (!(await waitForPageReady()) || !getNativeTextarea()) return;
      if (payload.skipSystemInstructions) await clearSystemInstructions();
      else await ensureSystemInstructions({ beforeSend: true });
      if (payload.prompt) injectTextToNative(payload.prompt);
      dismissOverlay();
      if (payload.autoSubmit !== false && hasPrompt) await clickRunWhenReady();
      else if (payload.openModelPicker) openModelPicker();
      else getNativeTextarea()?.focus();
    } finally {
      isSubmitting = false;
    }
  }

  function checkOverlayDismissal() {
    overlayCheckRaf = 0;
    if (pendingDraft) flushPendingDraft();
    if (isSpeedMode() || isDecisionMode() || !isNewChat() || hasTurns()) {
      if (hasTurns()) isDismissed = true;
      removeOverlay();
    }
  }

  function watchOverlayDismissal() {
    if (isSpeedMode() || overlayObserver || !document.body) return;
    overlayObserver = new MutationObserver(() => {
      if (overlayCheckRaf) return;
      overlayCheckRaf = requestAnimationFrame(checkOverlayDismissal);
    });
    overlayObserver.observe(document.body, { childList: true, subtree: true });
  }

  function createOverlay(force = false) {
    if (isSpeedMode()) return;
    if ((!force && !prefs.directOverlay) || isDismissed || isDecisionMode() || !isNewChat() || hasTurns() || document.getElementById(HOST_ID) || !document.documentElement) return;

    const host = el('div', { id: HOST_ID });
    shadowRoot = host.attachShadow({ mode: 'open' });

    const clickTwiceMode = prefs.newTabFocus === 'url';
    const textarea = el('textarea', { placeholder: 'Ask Gemini...', rows: 1 });
    const autoResize = createAutoResize(textarea);
    let armedToDismiss = !clickTwiceMode;
    let needsFocusClick = false;
    let focusResetTimer = 0;

    const resetDismissArm = () => {
      if (clickTwiceMode) armedToDismiss = false;
    };
    const onWindowBlur = () => {
      clearTimeout(focusResetTimer);
      if (clickTwiceMode) armedToDismiss = false;
      else needsFocusClick = true;
    };
    const onWindowFocus = () => {
      clearTimeout(focusResetTimer);
      if (!clickTwiceMode && needsFocusClick) {
        focusResetTimer = setTimeout(() => { needsFocusClick = false; }, 220);
      }
    };

    textarea.addEventListener('input', e => {
      if (!e.isComposing && e.inputType !== 'insertFromPaste') {
        const nextMode = resolveBlissCommand(textarea.value, prefs.blissMode);
        if (nextMode !== null) {
          prefs.blissMode = saveBlissMode(nextMode);
          syncOverlayTheme();
          textarea.value = '';
          autoResize();
          resetDismissArm();
          return;
        }
      }
      resetDismissArm();
    });
    textarea.addEventListener('paste', handleOverlayPaste);
    textarea.addEventListener('keydown', e => {
      if (isSubmitting) { e.preventDefault(); e.stopPropagation(); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitPrompt(textarea.value); }
    });

    const capsule = el('div', { className: 'capsule' }, textarea);
    capsule.addEventListener('click', () => {
      needsFocusClick = false;
      resetDismissArm();
    });

    const savedModel = getSavedModelForUser(getUserIndexFromUrl());
    const modelPill = el('button', {
      type: 'button',
      className: 'model-pill',
      tabIndex: -1,
      title: 'Choose model',
      hidden: !savedModel
    },
      el('span', { className: 'model-pill-dot' }),
      el('span', { className: 'model-pill-name', textContent: savedModel })
    );
    modelPill.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (isSubmitting) return;
      const val = textarea.value;
      if (val) {
        if (getNativeTextarea()) injectTextToNative(val);
        else pendingDraft = val;
      }
      dismissOverlay();
      if (pendingDraft) schedulePendingDraftFlush();
      openModelPicker();
    });

    const sysInstPill = el('button', {
      type: 'button',
      className: 'sysinst-pill',
      tabIndex: -1,
      title: 'Remove system instructions for this chat',
      hidden: true
    },
      el('span', { className: 'sysinst-pill-label', textContent: 'System instructions' }),
      el('span', { className: 'sysinst-pill-x', textContent: '×' })
    );
    sysInstPill.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (isSubmitting) return;
      needsFocusClick = false;
      resetDismissArm();
      clearSystemInstructions();
      textarea.focus({ preventScroll: true });
    });

    const pillsWrap = el('div', { className: 'overlay-pills' }, sysInstPill, modelPill);

    const bg = el('div', { className: 'bg' });
    const blissUrl = getBlissPhotoUrl();
    if (blissUrl) bg.style.setProperty('--bliss-photo', `url("${blissUrl}")`);

    bg.addEventListener('click', e => {
      if (isSubmitting || capsule.contains(e.target)) return;
      if (needsFocusClick || !armedToDismiss) {
        needsFocusClick = false;
        armedToDismiss = true;
        textarea.focus({ preventScroll: true });
        return;
      }
      const val = textarea.value;
      if (val) {
        if (getNativeTextarea()) injectTextToNative(val);
        else pendingDraft = val;
      }
      dismissOverlay();
      if (pendingDraft) schedulePendingDraftFlush();
      getNativeTextarea()?.focus();
    });

    const hasDragFiles = e => {
      const dt = e.dataTransfer;
      if (!dt) return false;
      if (dt.files?.length) return true;
      if ([...(dt.types || [])].includes('Files')) return true;
      return [...(dt.items || [])].some(i => i.kind === 'file' || i.type.startsWith('image/'));
    };
    const onDragEnter = e => {
      if (isSpeedMode() || isSubmitting || isDismissed || !document.getElementById(HOST_ID)) return;
      if (hasDragFiles(e)) {
        dismissToNative(textarea.value, null, false);
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      capsule.classList.add('is-dragover');
    };
    const onDragOver = e => {
      if (isSpeedMode() || isSubmitting || isDismissed || !document.getElementById(HOST_ID)) return;
      if (hasDragFiles(e)) {
        dismissToNative(textarea.value, null, false);
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      capsule.classList.add('is-dragover');
    };
    const onDragLeave = e => {
      if (isSpeedMode() || isSubmitting || isDismissed || !document.getElementById(HOST_ID)) return;
      e.stopImmediatePropagation();
      if (!e.relatedTarget && (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight)) {
        capsule.classList.remove('is-dragover');
      }
    };
    const onDrop = e => {
      if (isSpeedMode() || isSubmitting || isDismissed || !document.getElementById(HOST_ID)) return;
      capsule.classList.remove('is-dragover');
      if (hasDragFiles(e)) {
        dismissToNative(textarea.value, null, false);
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      const droppedText = e.dataTransfer?.getData('text/plain');
      if (droppedText) {
        const before = textarea.value.slice(0, textarea.selectionStart ?? textarea.value.length);
        const after = textarea.value.slice(textarea.selectionEnd ?? textarea.value.length);
        textarea.value = before + droppedText + after;
        const pos = before.length + droppedText.length;
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(pos, pos);
        autoResize();
      }
    };

    window.addEventListener('dragenter', onDragEnter, true);
    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('dragleave', onDragLeave, true);
    window.addEventListener('drop', onDrop, true);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    overlayCleanup = () => {
      clearTimeout(focusResetTimer);
      window.removeEventListener('dragenter', onDragEnter, true);
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('dragleave', onDragLeave, true);
      window.removeEventListener('drop', onDrop, true);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
    };

    shadowRoot.append(
      el('style', { textContent: OVERLAY_CSS }),
      bg,
      el('div', { className: 'center' }, el('h1', { textContent: 'What should we focus on?' }), capsule, pillsWrap)
    );
    document.documentElement.appendChild(host);
    document.documentElement.classList.add(ACTIVE_CLASS);
    syncOverlayTheme();
    updateOverlaySysInstPill();
    positionSaveAlert();
    watchOverlayDismissal();

    textarea.focus({ preventScroll: true });
    autoResize();
    nextTick(() => {
      if (!isDismissed && !isSubmitting && shadowRoot) {
        if (document.activeElement !== host) textarea.focus({ preventScroll: true });
        autoResize();
      }
    });
  }

  function syncOverlayState() {
    if (isSpeedMode()) {
      removeOverlay();
      document.documentElement.classList.remove(DECISION_CLASS, SHOW_MENUS_CLASS);
      positionSaveAlert();
      return;
    }
    const decisionMode = isDecisionMode();
    document.documentElement.classList.toggle(DECISION_CLASS, decisionMode);
    if (!prefs.directOverlay || decisionMode || !isNewChat() || (!isSubmitting && (isDismissed || hasTurns()))) {
      if (hasTurns()) isDismissed = true;
      removeOverlay();
    } else if (!isSubmitting) {
      createOverlay();
      syncOverlayTheme();
    }
    positionSaveAlert();
  }

  const focusOverlayIfActive = () => {
    if (!isSpeedMode() && !isDismissed && !isSubmitting && shadowRoot && document.getElementById(HOST_ID)) {
      $('textarea', shadowRoot)?.focus({ preventScroll: true });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (isSpeedMode()) return;
      focusOverlayIfActive();
      if (!isDismissed && document.getElementById(HOST_ID)) {
        syncOverlayTheme();
        watchOverlayDismissal();
      }
      if (isNewChat()) scheduleToolsSetup();
      syncFoldObserver();
      syncModelObserver();
    }, { once: true });
  } else if (!isSpeedMode()) {
    if (!isDismissed && document.getElementById(HOST_ID)) {
      syncOverlayTheme();
      watchOverlayDismissal();
    }
    if (isNewChat()) scheduleToolsSetup();
    syncFoldObserver();
    syncModelObserver();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (isModelStreaming()) trackStreamCompletion();
      return;
    }
    if (!isSpeedMode()) {
      focusOverlayIfActive();
      syncOverlayTheme();
      syncFoldObserver();
      if (saveState === 'unsaved' || saveState === 'saving') checkSaveStatus();
    }
  });
  window.addEventListener('focus', focusOverlayIfActive);
  window.addEventListener('resize', positionSaveAlert);
  document.addEventListener('focusin', e => {
    if (isSpeedMode() || isPeekingSaveMenu || isPeekingSysInst) return;
    const host = document.getElementById(HOST_ID);
    if (!host || e.target === host || host.contains(e.target)) return;
    if (e.target instanceof Element && e.target.closest('#tw-channel-switcher-host, #tm-overlay-refresh-pill, #tm-unsaved-alert-host')) return;
    focusOverlayIfActive();
    nextTick(focusOverlayIfActive);
  }, true);

  document.addEventListener('scroll', e => {
    if (isSpeedMode() || !prefs.autoExpandThinking) return;
    const box = e.target;
    if (!(box instanceof Element) || !box.closest('ms-thought-chunk, ms-agent-activity-steps')) return;
    if (box.closest('ms-code-block')) return;
    const lastAuto = lastAutoScrollTop.get(box);
    if (lastAuto && Date.now() - lastAuto.at < 150 && Math.abs(box.scrollTop - lastAuto.top) <= 6) {
      return;
    }
    const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (dist > 32) userPausedScrollBoxes.add(box);
    else userPausedScrollBoxes.delete(box);
  }, true);

  for (const type of ['mouseenter', 'pointerenter', 'mouseover', 'pointerover']) {
    document.addEventListener(type, e => {
      if (isSpeedMode()) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      if ((type === 'mouseenter' || type === 'pointerenter') && (t.classList.contains('mat-mdc-tooltip-trigger') || t.hasAttribute('mattooltipposition')) && t.closest(TOOL_WRAPPER_SEL)) {
        e.stopImmediatePropagation();
        return;
      }
      if (!document.documentElement.classList.contains(SHOW_MENUS_CLASS) && t.closest('ms-navbar-v2 [cdkoverlayorigin], ms-navbar [cdkoverlayorigin]')) {
        e.stopImmediatePropagation();
      }
    }, true);
  }

  for (const type of ['input', 'change', 'paste']) {
    document.addEventListener(type, e => {
      if (isSpeedMode() || !e.isTrusted || !(e.target instanceof Element)) return;
      if (document.getElementById(HOST_ID) || e.target.closest(`#${HOST_ID}`)) return;
      if (e.target instanceof HTMLTextAreaElement && e.target.closest('ms-system-instructions, .cdk-overlay-container [role="dialog"], .cdk-overlay-container mat-dialog-container')) {
        const label = `${e.target.getAttribute('aria-label') || ''} ${e.target.getAttribute('placeholder') || ''}`;
        if (/system instruction/i.test(label) || e.target.closest('ms-system-instructions')) {
          setTimeout(() => {
            if (!e.target.isConnected) return;
            sysInstObservedLoaded = Boolean(e.target.value.trim());
            syncSysInstCardState();
          }, 0);
        }
      }
      if (e.target.closest('ms-prompt-box, ms-right-side-panel, ms-playground-toolbar, ms-chat-turn')) {
        if (hasTurns() || !isNewChat()) scheduleSaveCheck(3500);
      }
    }, true);
  }

  window.addEventListener('tm-save-network', e => {
    if (isSpeedMode()) return;
    const d = e.detail;
    if (!d || (!hasTurns() && isNewChat())) return;
    if (!d.ok) {
      scheduleSaveCheck(900);
    } else if (saveState === 'unsaved' || saveState === 'saving') {
      scheduleSaveCheck(1200);
    }
  });

  async function sendNativeWithSysInst(runBtn, nativeTa) {
    if (isBypassingSysInstSend) return;
    isBypassingSysInstSend = true;
    try {
      await ensureSystemInstructions({ beforeSend: true });
      const btn = runBtn?.isConnected ? runBtn : $(RUN_BTN_SEL);
      if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        recordAccountUsed();
        startAudioKeepalive();
        btn.click();
        trackStreamCompletion();
      } else {
        const ta = nativeTa?.isConnected ? nativeTa : getNativeTextarea();
        if (ta) {
          recordAccountUsed();
          startAudioKeepalive();
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }));
          trackStreamCompletion();
        }
      }
    } finally {
      isBypassingSysInstSend = false;
    }
  }

  const PLAYGROUND_BTN_SEL = 'ms-navbar-v2 button.playground-modality-item[data-modality="chat"], ms-navbar button.playground-modality-item[data-modality="chat"]';
  function openPlaygroundNewTab() {
    const url = `${location.origin}${getAccountPrefix(getUserIndexFromUrl())}/prompts/new_chat`;
    try {
      if (chrome.runtime?.id) {
        chrome.runtime.sendMessage({ type: 'OPEN_BACKGROUND_TAB', url }).catch(() => {
          window.open(url, '_blank', 'noopener');
        });
        return;
      }
    } catch {}
    window.open(url, '_blank', 'noopener');
  }

  document.addEventListener('mousedown', e => {
    if (e.isTrusted && e.button === 1 && e.target instanceof Element && e.target.closest(PLAYGROUND_BTN_SEL)) {
      e.preventDefault();
    }
  }, true);

  document.addEventListener('auxclick', e => {
    if (e.isTrusted && e.button === 1 && e.target instanceof Element && e.target.closest(PLAYGROUND_BTN_SEL)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openPlaygroundNewTab();
    }
  }, true);

  document.addEventListener('click', e => {
    if (isBypassingSysInstSend) return;
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    if ((e.ctrlKey || e.metaKey) && e.button === 0 && e.target.closest(PLAYGROUND_BTN_SEL)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openPlaygroundNewTab();
      return;
    }
    if (!isPeekingSysInst && e.target.closest(SYS_INST_CARD_SEL)) {
      userTouchedSysInst = true;
    }
    const runBtn = e.target.closest(RUN_BTN_SEL);
    if (
      runBtn && !runBtn.disabled && runBtn.getAttribute('aria-disabled') !== 'true' &&
      !runBtn.classList.contains('stoppable') && !/stop/i.test(runBtn.textContent || '') &&
      !/stop/i.test(runBtn.getAttribute('aria-label') || '')
    ) {
      if (needsAutoSysInst()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        sendNativeWithSysInst(runBtn, null);
        return;
      }
      recordAccountUsed();
      startAudioKeepalive();
      trackStreamCompletion();
    }
    if (isSpeedMode() || isPeekingSaveMenu || isPeekingSysInst) return;

    const groundingRow = e.target.closest('ms-grounding-sources :is(.inline-row, .carousel-row), ms-search-entry-point :is(.inline-row, .carousel-row)');
    if (groundingRow && !e.target.closest('a, button, .inline-info, .inline-info-item, ms-horizontal-scroll, .inline-chips')) {
      const host = groundingRow.closest('ms-grounding-sources, ms-search-entry-point');
      if (host) {
        const opening = host.getAttribute('data-tw-open') !== '1';
        if (opening) {
          host.setAttribute('data-tw-open', '1');
          requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        } else {
          host.removeAttribute('data-tw-open');
        }
        e.preventDefault();
        return;
      }
    }

    const thoughtTouchSet = isPrunedThinkingCollapsed() ? userTouchedCollapsedThoughts : userTouchedThoughts;
    const activitySteps = e.target.closest('ms-agent-activity-steps');
    if (activitySteps) {
      const btn = e.target.closest('button.steps-header, button.tool-summary-row, mat-expansion-panel-header, button[aria-expanded], [role="button"][aria-expanded]');
      if (btn) thoughtTouchSet.add(btn);
    }
    const thought = e.target.closest('ms-thought-chunk');
    if (thought && !e.target.closest('ms-code-block') && e.target.closest('mat-expansion-panel-header, button, [role="button"]')) {
      thoughtTouchSet.add(thought);
      const btn = e.target.closest('mat-expansion-panel-header, button, [role="button"]');
      if (btn) thoughtTouchSet.add(btn);
    }
    const codeblock = e.target.closest('ms-code-block');
    if (codeblock) {
      const btn = e.target.closest('mat-expansion-panel-header, button, [role="button"]');
      const lbl = btn ? `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('mattooltip') || ''} ${btn.textContent || ''}` : '';
      if (btn && !/\b(?:copy|download|more|menu|options|share)\b/i.test(lbl)) {
        userTouchedCodeblocks.add(codeblock);
      }
    }
    DEFAULT_TOOLS.forEach(({ sel }, idx) => { if (e.target.closest(sel)) toolState[idx].done = true; });
    if (e.target.closest('button[data-test-manual-save]')) {
      scheduleSaveCheck(1500);
    } else if (e.target.closest('ms-right-side-panel button[role="switch"], ms-chat-turn button') && (hasTurns() || !isNewChat())) {
      scheduleSaveCheck(3500);
    }
    handleSidebarClick(e);
    if (!observedFoldTarget?.isConnected) syncFoldObserver();
  }, true);

  window.addEventListener('keydown', e => {
    if (isBypassingSysInstSend) return;
    if (e.isTrusted && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target instanceof Element && e.target.closest('ms-prompt-box')) {
      const native = getNativeTextarea();
      if (native?.value?.trim() || $('ms-prompt-box ms-attachment, ms-prompt-box [data-attachment]')) {
        if (needsAutoSysInst()) {
          e.preventDefault();
          e.stopImmediatePropagation();
          sendNativeWithSysInst(null, native);
          return;
        }
        recordAccountUsed();
        startAudioKeepalive();
        trackStreamCompletion();
      }
    }
    if (isSpeedMode()) return;
    if (e.isTrusted) lastUserKeyAt = Date.now();
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyM' || e.key.toLowerCase() === 'm')) {
      e.preventDefault(); e.stopPropagation();
      document.documentElement.classList.toggle(SHOW_MENUS_CLASS);
      return;
    }
    if (e.key === 'Escape' && !isSubmitting && !isDecisionMode() && isNewChat() && document.getElementById(HOST_ID) && !isDismissed) {
      const val = $('textarea', shadowRoot)?.value;
      if (val) { if (getNativeTextarea()) injectTextToNative(val); else pendingDraft = val; }
      dismissOverlay();
      if (pendingDraft) schedulePendingDraftFlush();
      getNativeTextarea()?.focus();
      return;
    }
    if (e.isTrusted && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      if (hasTurns() || !isNewChat()) scheduleSaveCheck(1500);
    }
  }, true);

  window.addEventListener('paste', handleOverlayPaste, true);
  initFastCodeblockPaste({ getShadowRoot: () => shadowRoot, shouldIgnore: () => isSpeedMode() || isSubmitting });

  const onRouteChange = (method = '') => {
    const prevPath = lastPath;
    const pathChanged = location.pathname !== lastPath;
    lastPath = location.pathname;
    if (pathChanged) {
      clearTimeout(saveCheckTimer);
      clearTimeout(saveFollowupTimer);
      clearTimeout(streamPollTimer);
      saveCheckTimer = 0;
      saveFollowupTimer = 0;
      streamPollTimer = 0;
      wasStreaming = false;
      stopGenerationKeepalive();
      saveState = 'saved';
      positionSaveAlert();
    }
    if (isSpeedMode()) return;
    const sameNewChatPath = !pathChanged && isNewChat();
    const canonicalNewChatReplace = method === 'replaceState' && isNewChatUrl(`https://aistudio.google.com${prevPath}`) && isNewChat();
    if (!isSubmitting && !sameNewChatPath && !canonicalNewChatReplace && isNewChat() && !hasTurns()) {
      isDismissed = false;
    }
    if (pathChanged) {
      sysInstObservedLoaded = null;
    }
    if (pathChanged && isNewChat()) {
      pendingDraft = '';
      toolState = DEFAULT_TOOLS.map(() => ({ done: false, attempts: 0, lastClick: 0 }));
      sysInstState = { done: false, attempts: 0 };
      userTouchedSysInst = false;
      sysInstDismissed = false;
      scheduleToolsSetup();
    }
    updateOverlaySysInstPill();
    syncOverlayState();
    syncFoldObserver();
    syncModelObserver();
  };
  window.addEventListener('tm-route-change', e => onRouteChange(e.detail));
  window.addEventListener('popstate', () => onRouteChange('popstate'));

  window.addEventListener('tm-history-mode', e => {
    if (isSpeedMode()) return;
    const d = e.detail || {};
    if (!d.enabled) {
      prunedSuppressedThoughts = new WeakSet();
      autoThoughtState = new WeakMap();
      syncFoldObserver();
      scheduleFoldSync(0);
      return;
    }
    if (d.keepN === 2 || d.keepN === 3) {
      if (d.reset) {
        autoThoughtCollapseState = new WeakMap();
        userTouchedCollapsedThoughts = new WeakSet();
      }
      syncFoldObserver();
      if (d.reset) syncChatFoldStates();
      else scheduleFoldSync(0);
    }
  });

  window.addEventListener('tm-pruned-sync', () => {
    if (isSpeedMode() || !isPrunedThinkingCollapsed()) return;
    syncFoldObserver();
    syncChatFoldStates();
  });

  window.addEventListener('tm-speed-mode', e => {
    if (e.detail) {
      clearTimeout(toolsTimer);
      clearTimeout(sysInstTimer);
      clearTimeout(saveCheckTimer);
      clearTimeout(saveFollowupTimer);
      toolsTimer = 0;
      sysInstTimer = 0;
      saveCheckTimer = 0;
      saveFollowupTimer = 0;
      stopFoldObserver();
      stopModelObserver();
      menuDomObserver?.disconnect();
      observedOverlayContainer = null;
      removeOverlay();
      document.documentElement.classList.remove(ACTIVE_CLASS, SHOW_MENUS_CLASS, DECISION_CLASS, PEEK_CLASS);
      positionSaveAlert();
    } else {
      syncOverlayState();
      if (isNewChat()) scheduleToolsSetup();
      syncFoldObserver();
      syncModelObserver();
    }
  });

  function syncPref(prop, raw, def) {
    prefs[prop] = def ? raw !== false : raw === true;
    try { localStorage.setItem(CACHE_KEYS[prop], prefs[prop] ? '1' : '0'); } catch {}
  }

  try {
    if (chrome.runtime?.id) {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg?.type === 'RUN_LAUNCH_PAYLOAD') { runLaunchPayload(msg.payload).catch(() => {}); sendResponse({ ok: true }); return; }
        if (msg?.type === 'CLEAR_AUTO_SYSINST') { clearSystemInstructions().catch(() => {}); sendResponse({ ok: true }); return; }
        if (msg?.type === 'GENERATION_WAKE_TICK') {
          if (isModelStreaming()) {
            acquireGenLock();
            window.dispatchEvent(new CustomEvent('tm-wake-tick'));
          } else {
            stopGenerationKeepalive();
          }
          sendResponse({ streaming: isModelStreaming() });
          return;
        }
        if (isSpeedMode()) return;
        if (msg?.type === 'SHOW_SWITCHER_REFRESH') {
          if (!isDismissed && document.getElementById(HOST_ID)) showOverlayRefreshPill();
          sendResponse({ ok: true });
          return;
        }
        if (msg?.type === 'TOGGLE_MENUS') { document.documentElement.classList.toggle(SHOW_MENUS_CLASS); sendResponse({ ok: true }); }
      });

      chrome.storage.local.get({
        [STORAGE_KEYS.directOverlay]: true,
        [STORAGE_KEYS.sidebarCollapse]: true,
        [STORAGE_KEYS.autoExpandThinking]: true,
        [STORAGE_KEYS.autoCloseCodeblocks]: true,
        [STORAGE_KEYS.autoSystemInstructions]: false,
        [STORAGE_KEYS.systemInstructionsText]: '',
        [STORAGE_KEYS.easterEggs]: false,
        [STORAGE_KEYS.newTabFocus]: 'prompt',
        [STORAGE_KEYS.blissMode]: 0
      }, res => {
        try {
          if (chrome.runtime?.lastError || !res) return;
          syncPref('directOverlay', res[STORAGE_KEYS.directOverlay], true);
          syncPref('sidebarCollapse', res[STORAGE_KEYS.sidebarCollapse], true);
          syncPref('autoExpandThinking', res[STORAGE_KEYS.autoExpandThinking], true);
          syncPref('autoCloseCodeblocks', res[STORAGE_KEYS.autoCloseCodeblocks], true);
          syncPref('autoSystemInstructions', res[STORAGE_KEYS.autoSystemInstructions], false);
          syncPref('easterEggs', res[STORAGE_KEYS.easterEggs], false);
          syncEasterEggsClass();
          prefs.systemInstructionsText = typeof res[STORAGE_KEYS.systemInstructionsText] === 'string'
            ? res[STORAGE_KEYS.systemInstructionsText]
            : '';
          try { localStorage.setItem(CACHE_KEYS.systemInstructionsText, prefs.systemInstructionsText); } catch {}
          prefs.newTabFocus = res[STORAGE_KEYS.newTabFocus] === 'url' ? 'url' : 'prompt';
          try { localStorage.setItem(CACHE_KEYS.newTabFocus, prefs.newTabFocus); } catch {}
          prefs.blissMode = cacheBlissMode(normalizeBlissMode(res[STORAGE_KEYS.blissMode]));
          if (!isSpeedMode()) {
            syncOverlayState();
            syncFoldObserver();
            syncModelObserver();
            updateOverlaySysInstPill();
            if (needsAutoSysInst()) scheduleSysInstSetup();
          }
        } finally {
          resolveStorageLoaded();
        }
      });

      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes[STORAGE_KEYS.directOverlay]) { syncPref('directOverlay', changes[STORAGE_KEYS.directOverlay].newValue, true); syncOverlayState(); }
        if (changes[STORAGE_KEYS.sidebarCollapse]) syncPref('sidebarCollapse', changes[STORAGE_KEYS.sidebarCollapse].newValue, true);
        if (changes[STORAGE_KEYS.easterEggs]) { syncPref('easterEggs', changes[STORAGE_KEYS.easterEggs].newValue, false); syncEasterEggsClass(); }
        if (changes[STORAGE_KEYS.autoSystemInstructions]) {
          syncPref('autoSystemInstructions', changes[STORAGE_KEYS.autoSystemInstructions].newValue, false);
          if (!prefs.autoSystemInstructions) sysInstDismissed = false;
          updateOverlaySysInstPill();
          if (needsAutoSysInst()) scheduleSysInstSetup();
        }
        if (changes[STORAGE_KEYS.systemInstructionsText]) {
          const nextText = typeof changes[STORAGE_KEYS.systemInstructionsText].newValue === 'string'
            ? changes[STORAGE_KEYS.systemInstructionsText].newValue
            : '';
          prefs.systemInstructionsText = nextText;
          try { localStorage.setItem(CACHE_KEYS.systemInstructionsText, nextText); } catch {}
          updateOverlaySysInstPill();
          if (needsAutoSysInst()) scheduleSysInstSetup();
        }
        if (changes[STORAGE_KEYS.newTabFocus]) {
          prefs.newTabFocus = changes[STORAGE_KEYS.newTabFocus].newValue === 'url' ? 'url' : 'prompt';
          try { localStorage.setItem(CACHE_KEYS.newTabFocus, prefs.newTabFocus); } catch {}
        }
        if (changes[STORAGE_KEYS.blissMode]) {
          prefs.blissMode = cacheBlissMode(normalizeBlissMode(changes[STORAGE_KEYS.blissMode].newValue));
          syncOverlayTheme();
        }
        if (changes[STORAGE_KEYS.autoExpandThinking]) {
          syncPref('autoExpandThinking', changes[STORAGE_KEYS.autoExpandThinking].newValue, true);
          if (prefs.autoExpandThinking) {
            autoThoughtState = new WeakMap();
            userPausedScrollBoxes = new WeakSet();
          }
          syncFoldObserver();
          scheduleFoldSync(0);
        }
        if (changes[STORAGE_KEYS.autoCloseCodeblocks]) {
          syncPref('autoCloseCodeblocks', changes[STORAGE_KEYS.autoCloseCodeblocks].newValue, true);
          if (prefs.autoCloseCodeblocks) autoCodeblockState = new WeakMap();
          syncFoldObserver();
          scheduleFoldSync(0);
        }
      });

      chrome.runtime.sendMessage({ type: 'GET_PENDING_PAYLOAD' }).then(res => { if (res?.payload) runLaunchPayload(res.payload); }).catch(() => {});
    }
  } catch {}

  if (!isSpeedMode()) {
    if (isDecisionMode()) document.documentElement.classList.add(DECISION_CLASS);
    else if (prefs.directOverlay && isNewChat()) createOverlay();
  }
})();
