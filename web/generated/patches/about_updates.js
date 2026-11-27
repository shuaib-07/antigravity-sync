(function () {
  if (window.__AG_ABOUT_UPDATES_PATCH__) return;
  window.__AG_ABOUT_UPDATES_PATCH__ = true;

  // Update this WHATS_NEW block on every release push.
  var WHATS_NEW = {
    version: '2.34.15-sync.1',
    title: "What's New in Antigravity Sync",
    highlights: [
      'Rebranded as Antigravity Sync (com.agy.sync) — installs cleanly alongside upstream Antigravity.',
      'Tailscale permanent remote access (100% free) + Local LAN Wi-Fi pairing with built-in Setup Guide.',
      'In-app GitHub Release auto-downloader & installer inside Settings -> About.',
      'Android Studio (ACP Plugin) live chat mirror with Markdown rendering & project drawer.',
      'Animated Remote PC reload button, floating Paste Image pill, and duplicate-device cleanup.'
    ]
  };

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
    window.__agLastUpdateState = st || {};
    emitUiEvent('agy:update-state');
    if (st && st.status === 'available' && !window.__agUpdateSheetDismissed) {
      openUpdateModal(st);
    } else if (st && (st.status === 'downloading' || st.status === 'ready' || st.status === 'error')) {
      if (document.getElementById('agy-native-modal-root')) {
        renderModalContent(st.status === 'available' || st.status === 'downloading' || st.status === 'ready' || st.status === 'error' ? 'update' : 'whatsnew');
      }
    }
  };

  var currentModalMode = null;

  function ensureModalRoot() {
    var root = document.getElementById('agy-native-modal-root');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'agy-native-modal-root';
    root.className = 'fixed inset-0 z-[99995] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-3';
    root.onclick = function (e) {
      if (e.target === root) closeModal();
    };
    document.body.appendChild(root);
    return root;
  }

  function closeModal() {
    var root = document.getElementById('agy-native-modal-root');
    if (root) root.remove();
    if (currentModalMode === 'update') {
      window.__agUpdateSheetDismissed = true;
    }
    if (currentModalMode === 'whatsnew') {
      try { localStorage.setItem('agy_whats_new_seen', WHATS_NEW.version); } catch (_) {}
    }
    currentModalMode = null;
  }

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderModalContent(mode) {
    currentModalMode = mode;
    var root = ensureModalRoot();
    if (mode === 'whatsnew') {
      var listHtml = WHATS_NEW.highlights.map(function (h) {
        return '<li class="flex items-start gap-2 text-xs text-muted-foreground leading-relaxed">' +
          '<span class="mt-1 w-1.5 h-1.5 rounded-full bg-primary shrink-0"></span><span>' + esc(h) + '</span></li>';
      }).join('');
      root.innerHTML =
        '<div class="w-full max-w-md rounded-2xl border border-border bg-card text-foreground shadow-2xl p-4 flex flex-col gap-3">' +
        '<div class="flex items-center justify-between gap-2">' +
        '<div><div class="text-sm font-semibold">' + esc(WHATS_NEW.title) + '</div>' +
        '<div class="text-xs text-muted-foreground">Version ' + esc(WHATS_NEW.version) + '</div></div>' +
        '<button type="button" id="agy-modal-close" class="px-2 py-1 rounded-lg text-xs text-muted-foreground hover:bg-secondary border-none bg-transparent cursor-pointer">✕</button>' +
        '</div>' +
        '<ul class="m-0 p-0 list-none flex flex-col gap-2 max-h-64 overflow-y-auto">' + listHtml + '</ul>' +
        '<div class="flex justify-end gap-2 pt-1">' +
        '<button type="button" id="agy-modal-ok" class="px-3.5 py-2 rounded-xl text-xs font-medium bg-primary text-primary-foreground border-none cursor-pointer">Got it</button>' +
        '</div>' +
        '</div>';
      document.getElementById('agy-modal-close').onclick = closeModal;
      document.getElementById('agy-modal-ok').onclick = closeModal;
      return;
    }

    var st = window.__agLastUpdateState || readUpdateState();
    var bodyHtml = '';
    var footerHtml = '';
    if (st.status === 'downloading') {
      var pct = Math.max(0, Math.min(100, Number(st.progress || 0)));
      bodyHtml =
        '<div class="text-xs text-muted-foreground">Downloading ' + esc(st.latestTag || 'update') + ' (' + pct + '%)...</div>' +
        '<div class="w-full h-2 rounded-full bg-secondary overflow-hidden">' +
        '<div class="h-full bg-primary transition-all" style="width:' + pct + '%"></div></div>';
      footerHtml = '<button type="button" id="agy-modal-close" class="px-3 py-1.5 rounded-xl text-xs bg-secondary text-foreground border-none cursor-pointer">Hide</button>';
    } else if (st.status === 'ready') {
      bodyHtml = '<div class="text-xs text-muted-foreground">APK downloaded. Opening Android package installer...</div>';
      footerHtml =
        '<button type="button" id="agy-modal-close" class="px-3 py-1.5 rounded-xl text-xs bg-secondary text-foreground border-none cursor-pointer">Close</button>' +
        '<button type="button" id="agy-modal-dl" class="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-primary text-primary-foreground border-none cursor-pointer">Install Again</button>';
    } else if (st.status === 'error') {
      bodyHtml = '<div class="text-xs text-red-400">' + esc(st.error || 'Update failed') + '</div>';
      footerHtml = '<button type="button" id="agy-modal-close" class="px-3 py-1.5 rounded-xl text-xs bg-secondary text-foreground border-none cursor-pointer">Close</button>';
    } else {
      bodyHtml =
        '<div class="text-xs text-muted-foreground">New version <strong class="text-foreground">' + esc(st.latestTag) + '</strong> is available (current v' + esc(st.currentVersion || '') + ').</div>' +
        '<pre class="m-0 p-2.5 rounded-xl bg-secondary/60 text-[11px] text-muted-foreground whitespace-pre-wrap max-h-48 overflow-y-auto">' + esc(st.changelog || 'Bug fixes and improvements.') + '</pre>';
      footerHtml =
        '<button type="button" id="agy-modal-close" class="px-3 py-1.5 rounded-xl text-xs bg-secondary text-foreground border-none cursor-pointer">Later</button>' +
        '<button type="button" id="agy-modal-dl" class="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-primary text-primary-foreground border-none cursor-pointer">Download & Install</button>';
    }

    root.innerHTML =
      '<div class="w-full max-w-md rounded-2xl border border-border bg-card text-foreground shadow-2xl p-4 flex flex-col gap-3">' +
      '<div class="flex items-center justify-between gap-2">' +
      '<div class="text-sm font-semibold">App Update</div>' +
      '<button type="button" id="agy-modal-x" class="px-2 py-1 rounded-lg text-xs text-muted-foreground hover:bg-secondary border-none bg-transparent cursor-pointer">✕</button>' +
      '</div>' +
      bodyHtml +
      '<div class="flex justify-end gap-2 pt-1">' + footerHtml + '</div>' +
      '</div>';

    document.getElementById('agy-modal-x').onclick = closeModal;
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

