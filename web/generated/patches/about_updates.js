(function () {
  if (window.__AG_ABOUT_UPDATES_PATCH__) return;
  window.__AG_ABOUT_UPDATES_PATCH__ = true;

  // Update this WHATS_NEW block on every release push.
  var WHATS_NEW = {
    version: '3.0.8',
    title: "What's New in Antigravity Sync",
    highlights: [
      'Minimizable Download Toast: Hiding an in-progress update shrinks it into a sleek top toast pill; tap it anytime to reopen or press X to dismiss.',
      'Auto-Popup on Download Complete: The install modal automatically reappears as soon as the APK finishes downloading.',
      'Desktop Auto-Update Check: Antigravity Sync Desktop now checks GitHub Releases automatically on launch and shows an Update Available badge.',
      'Upstream Antigravity Core 2.38.0: Interface Scale slider, enhanced CPU SIGILL/sigprocmask patches, and dual LAN + Tailscale sync.'
    ]
  };

  // Inject keyframe animation for smooth progress bar shimmer
  if (!document.getElementById('agy-update-modal-styles')) {
    var style = document.createElement('style');
    style.id = 'agy-update-modal-styles';
    style.textContent =
      '@keyframes agShimmer { 0% { transform: translateX(-100%); } 100% { transform: translateX(100%); } }' +
      '@keyframes agModalPop { 0% { opacity: 0; transform: scale(0.96); } 100% { opacity: 1; transform: scale(1); } }';
    document.head.appendChild(style);
  }

  function bridge() {
    return window.Android || window.AndroidBridge || null;
  }
  function token() {
    return window.__AG_NATIVE_BRIDGE_TOKEN__ || '';
  }

  function readAppInfo() {
    var b = bridge();
    if (b && typeof b.getAppInfo === 'function') {
      try {
        return JSON.parse(b.getAppInfo(token()) || '{}');
      } catch (_) {}
    }
    return {
      appName: 'Antigravity Sync',
      versionName: WHATS_NEW.version,
      packageId: 'com.agy.sync',
      repoUrl: 'https://github.com/shuaib-07/antigravity-sync',
      upstreamUrl: 'https://github.com/salmanbappi/antigravity-android'
    };
  }

  function readUpdateState() {
    var b = bridge();
    if (b && typeof b.getUpdateState === 'function') {
      try {
        return JSON.parse(b.getUpdateState(token()) || '{}');
      } catch (_) {}
    }
    return { status: 'idle', progress: 0 };
  }

  function emitUiEvent(name) {
    window.dispatchEvent(new CustomEvent(name));
  }

  window.__agUpdateState = function (st) {
    var prev = window.__agLastUpdateState || {};
    window.__agLastUpdateState = st || {};
    emitUiEvent('agy:update-state');

    if (st && st.status === 'downloading') {
      if (prev.status !== 'downloading') {
        window.__agReadyModalShown = false;
        window.__agUpdateToastDismissed = false;
      }
      if (document.getElementById('agy-native-modal-root')) {
        renderModalContent('update');
      } else if (document.getElementById('agy-dl-toast')) {
        updateDownloadToast(st);
      } else if (!window.__agUpdateToastDismissed) {
        showDownloadToast(st);
      }
    } else if (st && st.status === 'ready') {
      removeDownloadToast();
      if (!window.__agReadyModalShown) {
        window.__agReadyModalShown = true;
        openUpdateModal(st);
      } else if (document.getElementById('agy-native-modal-root')) {
        renderModalContent('update');
      }
    } else if (st && st.status === 'available' && !window.__agUpdateSheetDismissed) {
      removeDownloadToast();
      openUpdateModal(st);
    } else if (st && st.status === 'error') {
      removeDownloadToast();
      if (document.getElementById('agy-native-modal-root')) {
        renderModalContent('update');
      }
    }
  };

  function removeDownloadToast() {
    var t = document.getElementById('agy-dl-toast');
    if (t) t.remove();
  }

  function showDownloadToast(st) {
    if (window.__agUpdateToastDismissed) return;
    var existing = document.getElementById('agy-dl-toast');
    if (existing) {
      updateDownloadToast(st);
      return;
    }
    var pct = Math.max(0, Math.min(100, Number((st && st.progress) || 0)));
    var tag = (st && st.latestTag) ? st.latestTag : 'update';
    var toast = document.createElement('div');
    toast.id = 'agy-dl-toast';
    toast.style.cssText =
      'position: fixed !important;' +
      'top: max(12px, env(safe-area-inset-top, 12px)) !important;' +
      'left: 50% !important; transform: translateX(-50%) !important;' +
      'z-index: 2147483647 !important;' +
      'display: flex !important; flex-direction: column !important;' +
      'min-width: 210px !important; max-width: calc(100vw - 32px) !important;' +
      'background: rgba(24, 24, 27, 0.94) !important; color: #f4f4f5 !important;' +
      'border: 1px solid rgba(255, 255, 255, 0.14) !important; border-radius: 9999px !important;' +
      'box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55) !important;' +
      'backdrop-filter: blur(12px) !important; -webkit-backdrop-filter: blur(12px) !important;' +
      'overflow: hidden !important; cursor: pointer !important;' +
      'animation: agModalPop 0.18s cubic-bezier(0.16, 1, 0.3, 1) !important;';

    toast.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px 7px 14px;">' +
      '<div style="display:flex;align-items:center;gap:8px;min-width:0;">' +
      '<span style="width:7px;height:7px;border-radius:9999px;background:#3b82f6;flex-shrink:0;"></span>' +
      '<span id="agy-toast-label" style="font-size:12px;font-weight:500;color:#e4e4e7;white-space:nowrap;">Downloading ' + esc(tag) + ' · ' + pct + '%</span>' +
      '</div>' +
      '<button type="button" id="agy-toast-close" style="width:20px;height:20px;display:flex;align-items:center;justify-content:center;border-radius:9999px;font-size:11px;color:#a1a1aa;background:rgba(255,255,255,0.08);border:none;cursor:pointer;flex-shrink:0;">✕</button>' +
      '</div>' +
      '<div style="width:100%;height:2.5px;background:rgba(255,255,255,0.08);">' +
      '<div id="agy-toast-bar" style="height:100%;width:' + pct + '%;background:#3b82f6;transition:width 0.2s linear;"></div>' +
      '</div>';

    toast.onclick = function (e) {
      if (e.target && e.target.id === 'agy-toast-close') return;
      removeDownloadToast();
      openUpdateModal(window.__agLastUpdateState || readUpdateState());
    };

    document.body.appendChild(toast);
    var closeBtn = document.getElementById('agy-toast-close');
    if (closeBtn) {
      closeBtn.onclick = function (e) {
        e.stopPropagation();
        window.__agUpdateToastDismissed = true;
        removeDownloadToast();
      };
    }
  }

  function updateDownloadToast(st) {
    var lbl = document.getElementById('agy-toast-label');
    var bar = document.getElementById('agy-toast-bar');
    if (!lbl || !bar) return;
    var pct = Math.max(0, Math.min(100, Number((st && st.progress) || 0)));
    var tag = (st && st.latestTag) ? st.latestTag : 'update';
    lbl.textContent = 'Downloading ' + tag + ' · ' + pct + '%';
    bar.style.width = pct + '%';
  }

  var currentModalMode = null;

  function ensureModalRoot() {
    var root = document.getElementById('agy-native-modal-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'agy-native-modal-root';
      root.style.cssText =
        'position: fixed !important;' +
        'top: 0 !important; left: 0 !important; right: 0 !important; bottom: 0 !important;' +
        'width: 100vw !important; height: 100vh !important;' +
        'z-index: 2147483647 !important;' +
        'display: flex !important; align-items: center !important; justify-content: center !important;' +
        'background: rgba(0, 0, 0, 0.75) !important;' +
        'backdrop-filter: blur(8px) !important; -webkit-backdrop-filter: blur(8px) !important;' +
        'padding: 16px !important; box-sizing: border-box !important;' +
        'pointer-events: auto !important; overflow: hidden !important;';
      root.onclick = function (e) {
        if (e.target === root) closeModal();
      };
      document.body.appendChild(root);
    } else if (!root.parentNode) {
      document.body.appendChild(root);
    }
    return root;
  }

  function closeModal() {
    var root = document.getElementById('agy-native-modal-root');
    if (root) root.remove();
    if (currentModalMode === 'update') {
      var st = window.__agLastUpdateState || readUpdateState();
      if (st && st.status === 'downloading') {
        window.__agUpdateToastDismissed = false;
        showDownloadToast(st);
      } else {
        window.__agUpdateSheetDismissed = true;
      }
    }
    if (currentModalMode === 'whatsnew') {
      try { localStorage.setItem('agy_whats_new_seen', WHATS_NEW.version); } catch (_) {}
    }
    currentModalMode = null;
  }

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function formatBytes(bytes) {
    var b = Number(bytes || 0);
    if (b <= 0) return '';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function renderModalContent(mode) {
    currentModalMode = mode;
    var st = window.__agLastUpdateState || readUpdateState();

    // Fast-path: if already showing downloading progress, update strictly in-place without touching DOM tree or animation
    if (mode === 'update' && st.status === 'downloading') {
      var pctEl = document.getElementById('agy-dl-pct');
      var barEl = document.getElementById('agy-dl-bar');
      var sizeEl = document.getElementById('agy-dl-size');
      if (pctEl && barEl) {
        var pctVal = Math.max(0, Math.min(100, Number(st.progress || 0)));
        var dlVal = formatBytes(st.downloadedBytes);
        var totVal = formatBytes(st.totalBytes);
        var sizeVal = totVal ? (dlVal + ' / ' + totVal) : (dlVal || '');
        pctEl.textContent = pctVal + '%';
        barEl.style.width = pctVal + '%';
        if (sizeEl) sizeEl.textContent = sizeVal;
        return;
      }
    }

    var root = ensureModalRoot();
    var cardBox = document.getElementById('agy-native-modal-card');
    if (!cardBox) {
      cardBox = document.createElement('div');
      cardBox.id = 'agy-native-modal-card';
      cardBox.style.cssText =
        'position: relative !important; width: 100% !important; max-width: 440px !important;' +
        'max-height: calc(100vh - 80px) !important; display: flex !important; flex-direction: column !important;' +
        'gap: 14px !important; background: #18181b !important; color: #f4f4f5 !important;' +
        'border: 1px solid rgba(255, 255, 255, 0.12) !important; border-radius: 20px !important;' +
        'box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.8) !important; padding: 20px !important;' +
        'box-sizing: border-box !important; animation: agModalPop 0.2s cubic-bezier(0.16, 1, 0.3, 1) !important;' +
        'overflow: hidden !important; z-index: 2147483647 !important;';
      root.innerHTML = '';
      root.appendChild(cardBox);
    } else {
      // Do not re-trigger animation if cardBox already existed
      cardBox.style.animation = 'none';
    }

    if (mode === 'whatsnew') {
      var listHtml = WHATS_NEW.highlights.map(function (h) {
        return '<li style="display:flex;align-items:flex-start;gap:10px;font-size:12.5px;color:#a1a1aa;line-height:1.5;">' +
          '<span style="margin-top:6px;width:6px;height:6px;border-radius:9999px;background:#3b82f6;flex-shrink:0;"></span>' +
          '<span>' + esc(h) + '</span></li>';
      }).join('');

      cardBox.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
        '<div><div style="font-size:15px;font-weight:600;color:#fafafa;">' + esc(WHATS_NEW.title) + '</div>' +
        '<div style="font-size:12px;color:#71717a;margin-top:2px;">Version ' + esc(WHATS_NEW.version) + '</div></div>' +
        '<button type="button" id="agy-modal-close" style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:8px;font-size:14px;color:#a1a1aa;background:transparent;border:none;cursor:pointer;">✕</button>' +
        '</div>' +
        '<ul style="margin:0;padding:4px 0;list-style:none;display:flex;flex-direction:column;gap:10px;max-height:min(44vh,320px);overflow-y:auto;">' + listHtml + '</ul>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px;padding-top:4px;">' +
        '<button type="button" id="agy-modal-ok" style="padding:8px 18px;border-radius:12px;font-size:13px;font-weight:600;background:#2563eb;color:#ffffff;border:none;cursor:pointer;">Got it</button>' +
        '</div>';

      var closeBtn = document.getElementById('agy-modal-close');
      if (closeBtn) closeBtn.onclick = closeModal;
      var okBtn = document.getElementById('agy-modal-ok');
      if (okBtn) okBtn.onclick = closeModal;
      return;
    }

    var bodyHtml = '';
    var footerHtml = '';

    if (st.status === 'downloading') {
      var pct = Math.max(0, Math.min(100, Number(st.progress || 0)));
      var dlText = formatBytes(st.downloadedBytes);
      var totText = formatBytes(st.totalBytes);
      var sizeLabel = totText ? (dlText + ' / ' + totText) : (dlText || '');

      bodyHtml =
        '<div style="display:flex;flex-direction:column;gap:12px;padding:4px 0;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;font-size:13px;">' +
        '<span style="color:#d4d4d8;font-weight:500;">Downloading ' + esc(st.latestTag || 'update') + '</span>' +
        '<span id="agy-dl-pct" style="color:#60a5fa;font-weight:600;font-family:monospace;">' + pct + '%</span>' +
        '</div>' +
        '<div style="width:100%;height:10px;border-radius:9999px;background:rgba(255,255,255,0.08);overflow:hidden;position:relative;border:1px solid rgba(255,255,255,0.06);">' +
        '<div id="agy-dl-bar" style="height:100%;width:' + pct + '%;background:#3b82f6;border-radius:9999px;transition:width 0.25s cubic-bezier(0.4,0,0.2,1);position:relative;">' +
        '<div style="position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,0.3),transparent);animation:agShimmer 1.5s infinite linear;"></div>' +
        '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;color:#71717a;">' +
        '<span id="agy-dl-size">' + esc(sizeLabel) + '</span>' +
        '<span>Package installer prompts next</span>' +
        '</div>' +
        '</div>';

      footerHtml = '<button type="button" id="agy-modal-close" style="padding:8px 16px;border-radius:12px;font-size:12.5px;font-weight:500;background:#27272a;color:#d4d4d8;border:none;cursor:pointer;">Hide</button>';
    } else if (st.status === 'ready') {
      bodyHtml =
        '<div style="display:flex;flex-direction:column;gap:8px;padding:6px 0;">' +
        '<div style="font-size:13.5px;color:#34d399;font-weight:600;display:flex;align-items:center;gap:6px;">' +
        '<span>✓</span> Download Complete' +
        '</div>' +
        '<div style="font-size:12px;color:#a1a1aa;line-height:1.4;">The Android package installer has opened. If you dismissed the system prompt, tap below to install now.</div>' +
        '</div>';
      footerHtml =
        '<button type="button" id="agy-modal-close" style="padding:8px 16px;border-radius:12px;font-size:12.5px;font-weight:500;background:#27272a;color:#d4d4d8;border:none;cursor:pointer;">Done</button>' +
        '<button type="button" id="agy-modal-dl" style="padding:8px 18px;border-radius:12px;font-size:12.5px;font-weight:600;background:#2563eb;color:#ffffff;border:none;cursor:pointer;">Install Now</button>';
    } else if (st.status === 'error') {
      bodyHtml =
        '<div style="padding:8px 0;display:flex;flex-direction:column;gap:6px;">' +
        '<div style="font-size:13px;color:#f87171;font-weight:600;">Update Failed</div>' +
        '<div style="font-size:12px;color:#a1a1aa;">' + esc(st.error || 'Unable to download release APK.') + '</div>' +
        '</div>';
      footerHtml = '<button type="button" id="agy-modal-close" style="padding:8px 16px;border-radius:12px;font-size:12.5px;font-weight:500;background:#27272a;color:#d4d4d8;border:none;cursor:pointer;">Close</button>';
    } else {
      bodyHtml =
        '<div style="display:flex;flex-direction:column;gap:10px;">' +
        '<div style="font-size:12.5px;color:#a1a1aa;">New version <strong style="color:#ffffff;">' + esc(st.latestTag || 'available') + '</strong> is available (current v' + esc(st.currentVersion || '') + ').</div>' +
        '<pre style="margin:0;padding:12px;border-radius:12px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.06);font-size:11.5px;color:#9ca3af;white-space:pre-wrap;max-height:min(35vh,240px);overflow-y:auto;font-family:inherit;line-height:1.45;">' + esc(st.changelog || 'Bug fixes, performance improvements, and upstream core updates.') + '</pre>' +
        '</div>';
      footerHtml =
        '<button type="button" id="agy-modal-close" style="padding:8px 16px;border-radius:12px;font-size:12.5px;font-weight:500;background:#27272a;color:#d4d4d8;border:none;cursor:pointer;">Later</button>' +
        '<button type="button" id="agy-modal-dl" style="padding:8px 18px;border-radius:12px;font-size:12.5px;font-weight:600;background:#2563eb;color:#ffffff;border:none;cursor:pointer;">Download & Install</button>';
    }

    cardBox.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
      '<div style="font-size:15px;font-weight:600;color:#fafafa;">App Update</div>' +
      '<button type="button" id="agy-modal-x" style="width:28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:8px;font-size:14px;color:#a1a1aa;background:transparent;border:none;cursor:pointer;">✕</button>' +
      '</div>' +
      bodyHtml +
      '<div style="display:flex;justify-content:flex-end;gap:8px;padding-top:6px;">' + footerHtml + '</div>';

    var xBtn = document.getElementById('agy-modal-x');
    if (xBtn) xBtn.onclick = closeModal;
    var cbtn = document.getElementById('agy-modal-close');
    if (cbtn) cbtn.onclick = closeModal;
    var dlBtn = document.getElementById('agy-modal-dl');
    if (dlBtn) {
      dlBtn.onclick = function () {
        var b = bridge();
        if (b && typeof b.downloadAndInstallUpdate === 'function' && st.apkUrl) {
          b.downloadAndInstallUpdate(token(), st.apkUrl);
        } else if (st.htmlUrl) {
          window.open(st.htmlUrl, '_blank');
        }
      };
    }
  }

  function openUpdateModal(st) {
    if (st) window.__agLastUpdateState = st;
    window.__agUpdateSheetDismissed = false;
    removeDownloadToast();
    renderModalContent('update');
  }

  function openWhatsNewModal() {
    renderModalContent('whatsnew');
  }

  function AboutScreenInner(props) {
    var React = props.React;
    var E = React;
    var LU = props.LU, PU = props.PU, NU = props.NU, OU = props.OU, BI = props.BI;

    var info = readAppInfo();
    var tickState = React.useState(0);
    var setTick = tickState[1];
    var updState = React.useState(function () { return window.__agLastUpdateState || readUpdateState(); });
    var upd = updState[0], setUpd = updState[1];

    React.useEffect(function () {
      var onUpd = function () {
        setUpd(window.__agLastUpdateState || readUpdateState());
        setTick(function (x) { return x + 1; });
      };
      window.addEventListener('agy:update-state', onUpd);
      return function () { window.removeEventListener('agy:update-state', onUpd); };
    }, []);

    var statusText = 'Check GitHub Releases for new APK builds';
    if (upd.status === 'checking') statusText = 'Checking GitHub Releases...';
    else if (upd.status === 'up_to_date') statusText = 'Up to date (v' + (upd.currentVersion || info.versionName) + ')';
    else if (upd.status === 'available') statusText = 'Update available: ' + upd.latestTag;
    else if (upd.status === 'downloading') statusText = 'Downloading update (' + (upd.progress || 0) + '%)...';
    else if (upd.status === 'ready') statusText = 'Downloaded — ready to install';
    else if (upd.status === 'error') statusText = upd.error || 'Update check failed';

    function aboutRow(title, desc, rightControl) {
      return E.createElement('div', { className: 'flex items-center justify-between gap-3 px-3 py-2.5' },
        E.createElement('div', { className: 'min-w-0 flex-1' },
          E.createElement('div', { className: 'text-sm font-medium text-foreground truncate' }, title),
          E.createElement('div', { className: 'text-xs text-muted-foreground' }, desc)
        ),
        rightControl
      );
    }

    var updateActionBtn = upd.status === 'available' || upd.status === 'ready'
      ? E.createElement(BI, {
          variant: 'primary',
          size: 'sm',
          className: 'whitespace-nowrap shrink-0',
          onClick: function () { openUpdateModal(upd); }
        }, upd.status === 'ready' ? 'Install' : 'Update (' + upd.latestTag + ')')
      : E.createElement(BI, {
          variant: 'secondary',
          size: 'sm',
          className: 'whitespace-nowrap shrink-0',
          disabled: upd.status === 'checking' || upd.status === 'downloading',
          onClick: function () {
            window.__agUpdateSheetDismissed = false;
            var b = bridge();
            if (b && typeof b.checkForUpdates === 'function') b.checkForUpdates(token());
          }
        }, upd.status === 'checking' ? 'Checking...' : 'Check Updates');

    return E.createElement(LU, {
      title: 'About Antigravity Sync',
      description: 'Version details, in-app GitHub updates, release notes, and credits.'
    },
      E.createElement(PU, { title: 'Application' },
        E.createElement(NU, null,
          aboutRow(
            info.appName || 'Antigravity Sync',
            'Version ' + (info.versionName || WHATS_NEW.version) + ' · ' + (info.packageId || 'com.agy.sync'),
            E.createElement(BI, {
              variant: 'secondary',
              size: 'sm',
              className: 'whitespace-nowrap shrink-0',
              onClick: openWhatsNewModal
            }, "What's New")
          ),
          aboutRow('Updates', statusText, updateActionBtn)
        )
      ),
      E.createElement(PU, { title: 'Repository & Credits' },
        E.createElement(NU, null,
          aboutRow(
            'Antigravity Sync on GitHub',
            'shuaib-07/antigravity-sync',
            E.createElement(BI, {
              variant: 'secondary',
              size: 'sm',
              className: 'whitespace-nowrap shrink-0',
              onClick: function () { window.open(info.repoUrl || 'https://github.com/shuaib-07/antigravity-sync', '_blank'); }
            }, 'Open')
          ),
          aboutRow(
            'Upstream Project',
            'Built on salmanbappi/antigravity-android (Apache License 2.0)',
            E.createElement(BI, {
              variant: 'secondary',
              size: 'sm',
              className: 'whitespace-nowrap shrink-0',
              onClick: function () { window.open(info.upstreamUrl || 'https://github.com/salmanbappi/antigravity-android', '_blank'); }
            }, 'Credit')
          )
        )
      )
    );
  }

  window.__agAboutUI = {
    renderScreen: function (ctx) {
      if (!ctx || !ctx.React || !ctx.LU) return null;
      return ctx.React.createElement(AboutScreenInner, ctx);
    },
    openWhatsNew: openWhatsNewModal
  };

  setTimeout(function () {
    try {
      var seen = localStorage.getItem('agy_whats_new_seen');
      if (seen !== WHATS_NEW.version) {
        openWhatsNewModal();
      }
    } catch (_) {}
  }, 1600);
})();

