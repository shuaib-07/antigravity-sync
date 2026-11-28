(function(){
(function () {
  var POLL_MS = 1800;
  var state = {
    hosts: [],
    activeFrameUrl: '',
    activeFrameLabel: '',
    lastSidebarKey: '',
    lastSettingsKey: '',
    debugLogs: [],
    logsOpen: false
  };

  function addDebugLog(level, msg) {
    var ts = new Date().toISOString().slice(11, 23);
    state.debugLogs.push('[' + ts + '] ' + level + ': ' + msg);
    if (state.debugLogs.length > 250) state.debugLogs.shift();
    var pre = document.getElementById('agy-debug-pre');
    if (pre && state.logsOpen) {
      pre.textContent = state.debugLogs.join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  }

  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (d && d.__agyDebugLog) {
      addDebugLog(d.level || 'LOG', d.msg || '');
    }
  });

  function bridge() {
    return window.Android || window.AndroidBridge || null;
  }

  function token() {
    return window.__AG_NATIVE_BRIDGE_TOKEN__ || '';
  }

  function readSyncState() {
    var b = bridge();
    if (!b || typeof b.getRemoteSyncState !== 'function') return { hosts: [] };
    try {
      return JSON.parse(b.getRemoteSyncState(token()) || '{"hosts":[]}');
    } catch (_) {
      return { hosts: [] };
    }
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function formatIde(ide) {
    if (ide === 'vscode') return 'VS Code';
    if (ide === 'android-studio') return 'Android Studio';
    if (ide === 'cli') return 'CLI';
    return 'Desktop';
  }

  function currentTheme() {
    return document.documentElement.classList.contains('light') ? 'light' : 'dark';
  }

  function ensureStyles() {
    if (document.getElementById('agy-remote-sync-css')) return;
    var style = document.createElement('style');
    style.id = 'agy-remote-sync-css';
    style.textContent =
      ':root{--agy-bg:#09090b;--agy-surface:rgba(255,255,255,.06);--agy-surface-hover:rgba(255,255,255,.1);--agy-border:rgba(255,255,255,.1);--agy-fg:rgba(255,255,255,.92);--agy-muted:rgba(255,255,255,.5);--agy-btn-bg:#fafafa;--agy-btn-fg:#09090b}' +
      'html.light{--agy-bg:#ffffff;--agy-surface:rgba(0,0,0,.04);--agy-surface-hover:rgba(0,0,0,.08);--agy-border:rgba(0,0,0,.1);--agy-fg:#09090b;--agy-muted:#71717a;--agy-btn-bg:#18181b;--agy-btn-fg:#ffffff}' +
      '#agy-remote-sidebar-section,#agy-remote-settings-section,#agy-remote-frame-wrap{font-family:"Google Sans",system-ui,-apple-system,sans-serif}' +
      '#agy-remote-sidebar-section{margin:12px 0 8px;padding-top:10px;border-top:1px solid var(--agy-border);color:var(--agy-fg);font-size:13px}' +
      '.agy-rs-hdr{display:flex;align-items:center;justify-content:space-between;padding:4px 12px 6px;color:var(--agy-muted);font-size:12px;font-weight:500}' +
      '.agy-rs-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;margin:2px 6px;border-radius:10px;cursor:pointer;color:var(--agy-fg);font-size:13px}' +
      '.agy-rs-row:hover{background:var(--agy-surface-hover)}' +
      '.agy-rs-row-left{display:flex;align-items:center;gap:8px;min-width:0}' +
      '.agy-rs-dot{width:7px;height:7px;border-radius:50%;background:#22c55e;flex-shrink:0;box-shadow:0 0 6px #22c55e}' +
      '.agy-rs-dot.off{background:#64748b;box-shadow:none}' +
      '#agy-remote-settings-section{margin-top:16px;padding-top:14px;border-top:1px solid var(--agy-border);color:var(--agy-fg);font-size:13px}' +
      '.agy-set-title{font-size:13px;font-weight:600;margin-bottom:8px;color:var(--agy-fg)}' +
      '.agy-rs-pair{padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--agy-surface);border:1px solid var(--agy-border);border-radius:12px;margin-bottom:10px}' +
      '.agy-rs-input{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid var(--agy-border);background:transparent;color:var(--agy-fg);font-family:inherit;font-size:13px;outline:none}' +
      '.agy-rs-btn{padding:7px 12px;border-radius:8px;border:none;background:var(--agy-btn-bg);color:var(--agy-btn-fg);font-family:inherit;font-weight:600;font-size:12px;cursor:pointer}' +
      '.agy-rs-btn.sec{background:var(--agy-surface);color:var(--agy-fg);border:1px solid var(--agy-border)}' +
      '.agy-rs-iconbtn{background:transparent;border:none;color:var(--agy-muted);cursor:pointer;padding:2px 7px;border-radius:6px;font-size:15px;line-height:1}' +
      '#agy-remote-frame-wrap{position:fixed;inset:0;z-index:99990;background:var(--agy-bg);display:none;flex-direction:column}' +
      '#agy-remote-frame-wrap.open{display:flex}' +
      '#agy-remote-frame-bar{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid var(--agy-border);background:var(--agy-bg);color:var(--agy-fg);font-size:12px}' +
      '@keyframes agy-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}' +
      '#agy-frame-reload.spinning svg{animation:agy-spin .65s linear infinite;transform-origin:center}' +
      '#agy-remote-iframe{flex:1;width:100%;border:none;background:var(--agy-bg)}';
    document.head.appendChild(style);
  }

  function hasComposer(el) {
    return !!(el && el.querySelector && el.querySelector('textarea, [contenteditable="true"]'));
  }

  function findProjectsScrollContainer() {
    var all = document.querySelectorAll('div, span, button');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest && el.closest('#agy-remote-sidebar-section, #agy-remote-settings-section, #agy-remote-frame-wrap')) continue;
      if (el.childNodes.length === 1 && el.textContent.trim() === 'Projects') {
        var cur = el.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          if (hasComposer(cur)) break;
          var cs = window.getComputedStyle(cur);
          if (cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) {
            return cur;
          }
          cur = cur.parentElement;
        }
        var fallback = el.parentElement ? el.parentElement.parentElement : null;
        if (fallback && !hasComposer(fallback)) return fallback;
      }
    }
    return null;
  }

  function findNativeSettingsContainer() {
    var all = document.querySelectorAll('div, span, h2, h3');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest && el.closest('#agy-remote-sidebar-section, #agy-remote-settings-section, #agy-remote-frame-wrap')) continue;
      var txt = el.textContent.trim();
      if (el.childNodes.length === 1 && (txt === 'Desktop Mode' || txt === 'Appearance')) {
        var cur = el.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          var cs = window.getComputedStyle(cur);
          if (cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) {
            return cur;
          }
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  function formatAppFallback(ide) {
    if (ide === 'vscode') return 'Visual Studio Code';
    if (ide === 'android-studio') return 'Android Studio';
    if (ide === 'cli') return 'CLI';
    return 'Antigravity';
  }

  function formatHubLabel(hostname, hub) {
    var app = (hub && hub.appName) ? hub.appName : formatAppFallback(hub && hub.ide);
    return hostname + ' · Desktop - ' + app;
  }

  function openRemoteHubFrame(host, hubPort) {
    var effectiveBase = (host && (host.activeUrl || host.baseUrl || host.remoteUrl)) || '';
    if (!host || !effectiveBase || !host.token) return;
    var base = String(effectiveBase).replace(/\/$/, '');
    var portSeg = (hubPort !== undefined && hubPort !== null && hubPort !== '') ? ('/' + hubPort) : '';
    var url = base + '/ls-proxy' + portSeg + '/t/' + encodeURIComponent(host.token) + '/?hostTheme=' + currentTheme();
    state.activeFrameUrl = url;
    var matchedHub = findHub(host, hubPort);
    state.activeFrameLabel = matchedHub ? formatHubLabel(host.hostname, matchedHub) : host.hostname;
    addDebugLog('OPEN', state.activeFrameLabel + ' -> ' + url.replace(/\/t\/[^/]+/, '/t/***'));
    renderFrame();
  }

  function findHub(host, hubPort) {
    var hubs = host.hubs || [];
    for (var i = 0; i < hubs.length; i++) {
      if (hubs[i].httpPort === hubPort) return hubs[i];
    }
    return hubs[0] || null;
  }

  function renderFrame() {
    ensureStyles();
    var wrap = document.getElementById('agy-remote-frame-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'agy-remote-frame-wrap';
      var svgArrow = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>';
      var svgTerm = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
      var svgRefresh = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
      wrap.innerHTML =
        '<div id="agy-remote-frame-bar">' +
        '<button type="button" id="agy-frame-back" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-sm font-medium bg-transparent border-none text-foreground hover:bg-secondary cursor-pointer shrink-0">' +
        svgArrow + '<span>Phone</span></button>' +
        '<span id="agy-frame-label" class="text-xs font-medium text-muted-foreground truncate mx-2"></span>' +
        '<div style="display:flex;align-items:center;gap:4px;flex-shrink:0">' +
        '<button type="button" id="agy-frame-logs" class="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs bg-transparent border-none text-muted-foreground hover:bg-secondary cursor-pointer shrink-0">' +
        svgTerm + '<span>Logs</span></button>' +
        '<button type="button" id="agy-frame-reload" title="Reload" class="inline-flex items-center justify-center p-1.5 rounded-lg bg-transparent border-none text-muted-foreground hover:bg-secondary cursor-pointer shrink-0">' +
        svgRefresh + '</button>' +
        '</div>' +
        '</div>' +
        '<div id="agy-debug-drawer" style="display:none;flex-direction:column;max-height:42vh;background:#09090b;border-bottom:1px solid var(--agy-border);padding:8px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
        '<span style="font-size:11px;color:var(--agy-muted)">Live Remote Debug Logs</span>' +
        '<div style="display:flex;gap:6px">' +
        '<button type="button" class="agy-rs-btn sec" id="agy-logs-copy">Copy</button>' +
        '<button type="button" class="agy-rs-btn sec" id="agy-logs-clear">Clear</button>' +
        '</div>' +
        '</div>' +
        '<pre id="agy-debug-pre" style="margin:0;overflow:auto;font-family:monospace;font-size:10px;line-height:1.35;color:#e4e4e7;white-space:pre-wrap;word-break:break-all"></pre>' +
        '</div>' +
        '<iframe id="agy-remote-iframe" allow="microphone; clipboard-read; clipboard-write"></iframe>';
      document.body.appendChild(wrap);

      document.getElementById('agy-frame-back').onclick = function () {
        state.activeFrameUrl = '';
        state.activeFrameLabel = '';
        wrap.className = '';
      };
      document.getElementById('agy-frame-logs').onclick = function () {
        state.logsOpen = !state.logsOpen;
        var dr = document.getElementById('agy-debug-drawer');
        var pre = document.getElementById('agy-debug-pre');
        if (dr) dr.style.display = state.logsOpen ? 'flex' : 'none';
        if (pre && state.logsOpen) {
          pre.textContent = state.debugLogs.join('\n') || '(no logs yet)';
          pre.scrollTop = pre.scrollHeight;
        }
      };
      document.getElementById('agy-logs-copy').onclick = function () {
        var txt = state.debugLogs.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).catch(function () {});
        }
        this.textContent = 'Copied!';
        var btn = this;
        setTimeout(function () { btn.textContent = 'Copy'; }, 1200);
      };
      document.getElementById('agy-logs-clear').onclick = function () {
        state.debugLogs = [];
        var pre = document.getElementById('agy-debug-pre');
        if (pre) pre.textContent = '(cleared)';
      };
      document.getElementById('agy-frame-reload').onclick = function () {
        var btn = this;
        var f = document.getElementById('agy-remote-iframe');
        if (f && state.activeFrameUrl) {
          btn.classList.remove('spinning');
          void btn.offsetWidth;
          btn.classList.add('spinning');
          var minDone = false;
          var loadDone = false;
          var stopSpin = function () {
            if (minDone && loadDone) btn.classList.remove('spinning');
          };
          setTimeout(function () { minDone = true; stopSpin(); }, 600);
          var prevOnLoad = f.onload;
          f.onload = function () {
            loadDone = true;
            stopSpin();
            if (typeof prevOnLoad === 'function') prevOnLoad.apply(this, arguments);
          };
          setTimeout(function () { btn.classList.remove('spinning'); }, 4500);

          var clean = state.activeFrameUrl.replace(/([?&])_r=\d+/, '');
          var nextUrl = clean + (clean.indexOf('?') >= 0 ? '&' : '?') + '_r=' + Date.now();
          addDebugLog('RELOAD', nextUrl.replace(/\/t\/[^/]+/, '/t/***'));
          f.src = nextUrl;
        }
      };
    }

    if (!state.activeFrameUrl) {
      wrap.className = '';
      return;
    }
    wrap.className = 'open';
    document.getElementById('agy-frame-label').textContent = state.activeFrameLabel;
    var iframe = document.getElementById('agy-remote-iframe');
    if (iframe.getAttribute('data-url') !== state.activeFrameUrl) {
      iframe.setAttribute('data-url', state.activeFrameUrl);
      iframe.src = state.activeFrameUrl;
    }
  }

  function openQrScanner(onDetected, statusCb) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (statusCb) statusCb('Use your phone Camera app to scan the QR code.');
      return;
    }
    ensureStyles();
    var modal = document.getElementById('agy-qr-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'agy-qr-modal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.92);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;font-family:"Google Sans",sans-serif';
      modal.innerHTML =
        '<div style="color:#fff;font-size:15px;font-weight:600;margin-bottom:10px">Scan Antigravity Sync QR</div>' +
        '<video id="agy-qr-video" autoplay playsinline style="width:280px;height:280px;object-fit:cover;border-radius:16px;border:2px solid rgba(255,255,255,0.25)"></video>' +
        '<div id="agy-qr-hint" style="color:#a1a1aa;font-size:12px;margin-top:10px">Point camera at the QR code on your PC</div>' +
        '<button type="button" class="agy-rs-btn sec" id="agy-qr-close" style="margin-top:14px">Cancel</button>';
      document.body.appendChild(modal);
    }
    modal.style.display = 'flex';
    var stopped = false;
    var streamRef = null;
    function closeQr() {
      stopped = true;
      if (streamRef) streamRef.getTracks().forEach(function (t) { t.stop(); });
      modal.style.display = 'none';
    }
    document.getElementById('agy-qr-close').onclick = closeQr;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
      streamRef = stream;
      var video = document.getElementById('agy-qr-video');
      video.srcObject = stream;
      if (typeof window.BarcodeDetector !== 'function') {
        document.getElementById('agy-qr-hint').textContent = 'In-app scanner unsupported on this WebView; use your phone Camera app.';
        return;
      }
      var detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      function tick() {
        if (stopped) return;
        detector.detect(video).then(function (codes) {
          if (stopped) return;
          for (var i = 0; i < codes.length; i++) {
            var val = codes[i].rawValue || '';
            if (val.indexOf('antigravity-sync://') === 0) {
              closeQr();
              onDetected(val);
              return;
            }
          }
          requestAnimationFrame(tick);
        }).catch(function () {
          if (!stopped) setTimeout(tick, 250);
        });
      }
      requestAnimationFrame(tick);
    }).catch(function () {
      document.getElementById('agy-qr-hint').textContent = 'Camera permission denied. Use your phone Camera app to scan.';
    });
  }

  function pairWithBestUrl(lanUrl, remoteUrl, code, statusCb) {
    var b = bridge();
    if (!b || (typeof b.pairRemoteHostWithFallback !== 'function' && typeof b.pairRemoteHost !== 'function')) {
      if (statusCb) statusCb('Sync bridge unavailable.');
      return;
    }
    var lan = String(lanUrl || '').trim();
    var rem = String(remoteUrl || '').trim();
    if (!lan && !rem) {
      if (statusCb) statusCb('Enter a LAN or Remote URL.');
      return;
    }
    if (lan.indexOf('0.0.0.0') >= 0 || rem.indexOf('0.0.0.0') >= 0) {
      if (statusCb) statusCb('Use PC LAN IP or Remote URL.');
      return;
    }
    if (statusCb) statusCb('Pairing...');
    var rawRes = typeof b.pairRemoteHostWithFallback === 'function'
      ? b.pairRemoteHostWithFallback(token(), lan, rem, code)
      : b.pairRemoteHost(token(), rem || lan, code);
    var res = JSON.parse(rawRes);
    if (statusCb) statusCb(res.ok ? ('Paired with ' + res.hostname) : ('Error: ' + (res.error || 'Failed')));
    if (res.ok) {
      state.activeFrameUrl = '';
      state.lastSidebarKey = '';
      refresh();
      window.dispatchEvent(new CustomEvent('agy:remote-sync-updated'));
    }
  }

  function RemotePCScreenInner(props) {
    var E = props.React;
    var LU = props.LU;
    var PU = props.PU;
    var NU = props.NU;
    var OU = props.OU;
    var BI = props.BI;
    var Ew = props.Ew;

    var _hosts = E.useState(function () { return readSyncState().hosts || []; });
    var hosts = _hosts[0];
    var setHosts = _hosts[1];
    var _mode = E.useState('pair');
    var mode = _mode[0];
    var setMode = _mode[1];
    var _url = E.useState('');
    var urlVal = _url[0];
    var setUrlVal = _url[1];
    var _code = E.useState('');
    var codeVal = _code[0];
    var setCodeVal = _code[1];
    var _rurl = E.useState('');
    var rurlVal = _rurl[0];
    var setRurlVal = _rurl[1];
    var _rtok = E.useState('');
    var rtokVal = _rtok[0];
    var setRtokVal = _rtok[1];
    var _status = E.useState('');
    var statusText = _status[0];
    var setStatusText = _status[1];

    E.useEffect(function () {
      var onUpd = function () { setHosts(readSyncState().hosts || []); };
      window.addEventListener('agy:remote-sync-updated', onUpd);
      var iv = setInterval(onUpd, 2000);
      return function () {
        window.removeEventListener('agy:remote-sync-updated', onUpd);
        clearInterval(iv);
      };
    }, []);

    var inputCls = 'w-full min-w-0 px-3 py-2 rounded-lg border border-border bg-transparent text-foreground text-sm outline-none';

    var qrSvg = E.createElement('svg', {
      width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
      className: 'shrink-0'
    },
      E.createElement('rect', { width: 5, height: 5, x: 3, y: 3, rx: 1 }),
      E.createElement('rect', { width: 5, height: 5, x: 16, y: 3, rx: 1 }),
      E.createElement('rect', { width: 5, height: 5, x: 3, y: 16, rx: 1 }),
      E.createElement('path', { d: 'M21 16h-3a2 2 0 0 0-2 2v3' }),
      E.createElement('path', { d: 'M21 21v.01' }),
      E.createElement('path', { d: 'M12 7v3a2 2 0 0 1-2 2H7' }),
      E.createElement('path', { d: 'M3 12h.01' }),
      E.createElement('path', { d: 'M12 3h.01' }),
      E.createElement('path', { d: 'M12 16v.01' }),
      E.createElement('path', { d: 'M16 12h1' }),
      E.createElement('path', { d: 'M21 12v.01' }),
      E.createElement('path', { d: 'M12 21v-1' })
    );

    var subViewState = React.useState('main'); // 'main' | 'guide_tailscale'
    var subView = subViewState[0], setSubView = subViewState[1];

    if (subView === 'guide_tailscale') {
      return E.createElement(LU, {
        title: 'Tailscale Setup Guide',
        description: '100% Free permanent remote access over 5G and external Wi-Fi.'
      },
        E.createElement('div', { className: 'mb-2' },
          E.createElement(BI, {
            variant: 'secondary',
            size: 'sm',
            onClick: function () { setSubView('main'); }
          }, '← Back to Remote PC')
        ),
        E.createElement(PU, { title: 'Why Tailscale?' },
          E.createElement(NU, null,
            E.createElement(OU, {
              label: '100% Free Personal Plan ($0/month)',
              description: 'No domain, no credit card, and no cloud relay server to host. Your PC gets a permanent 100.x.y.z IP that works anywhere.'
            })
          )
        ),
        E.createElement(PU, { title: 'Step-by-Step Setup' },
          E.createElement(NU, null,
            E.createElement(OU, { label: '1. Install Tailscale on your PC', description: 'Download and install Tailscale for Windows from the link below.' }),
            E.createElement(OU, { label: '2. Install Tailscale on Android', description: 'Install the official Tailscale app from Google Play on this phone.' }),
            E.createElement(OU, { label: '3. Sign In with the EXACT SAME Account', description: 'IMPORTANT: You must log into BOTH your PC and your phone using the exact same account (e.g. the same Google account) so they join the same private network.' }),
            E.createElement(OU, { label: '4. Turn Tailscale ON on Both Devices', description: 'Toggle Tailscale active on your PC and phone. Antigravity Sync on your PC will automatically detect your 100.x.y.z IP and include it in the QR code.' }),
            E.createElement(OU, { label: '5. Pair Once & Auto-Switch Anywhere', description: 'Scan the QR code once — it saves BOTH your LAN URL (for home Wi-Fi with Tailscale OFF) and Tailscale URL (for 5G/external Wi-Fi with Tailscale ON) and switches automatically.' })
          )
        ),
        E.createElement(PU, { title: 'IMPORTANT: Safeguards to Prevent Connection Issues' },
          E.createElement(NU, null,
            E.createElement('div', { className: 'px-3 py-2.5 flex flex-col gap-2' },
              E.createElement('div', { className: 'text-sm font-semibold text-amber-400' }, 'Mobile (Android) Settings:'),
              E.createElement('div', { className: 'text-xs font-semibold text-foreground' }, '1. In the Tailscale Android app -> tap the top-right Settings/Account icon -> turn "Use Tailscale DNS" OFF — OR ELSE THE INTERNET MIGHT NOT WORK IN MOBILE.'),
              E.createElement('div', { className: 'text-xs font-semibold text-foreground' }, '2. Android Settings -> Network & internet -> Private DNS -> set to "Automatic" or "Off".'),
              E.createElement('div', { className: 'text-sm font-semibold text-amber-400 mt-2' }, 'To ensure no extra desktop features interfere:'),
              E.createElement('div', { className: 'text-xs font-semibold text-foreground' }, '• Check Exit Node: Right-click the Tailscale icon in the Windows Taskbar System Tray (near the clock). Hover over Exit Nodes → ensure None is selected (or no exit node active) so your regular internet doesn\'t route through another machine.'),
              E.createElement('div', { className: 'text-xs font-semibold text-foreground' }, '• DNS Setting: If you open Tailscale Settings / Preferences, ensure "Use Tailscale DNS settings" is toggled OFF (or run `tailscale set --accept-dns=false` in cmd).')
            )
          )
        ),
        E.createElement(PU, { title: 'Links' },
          E.createElement(NU, null,
            E.createElement('div', { className: 'flex items-center justify-between gap-2 px-3 py-2.5' },
              E.createElement('div', { className: 'min-w-0 flex-1' },
                E.createElement('div', { className: 'text-sm font-medium text-foreground' }, 'Tailscale for Windows (PC)'),
                E.createElement('div', { className: 'text-xs text-muted-foreground' }, 'tailscale.com/download/windows')
              ),
              E.createElement(BI, { variant: 'secondary', size: 'sm', onClick: function () { window.open('https://tailscale.com/download/windows', '_blank'); } }, 'Open')
            ),
            E.createElement('div', { className: 'flex items-center justify-between gap-2 px-3 py-2.5' },
              E.createElement('div', { className: 'min-w-0 flex-1' },
                E.createElement('div', { className: 'text-sm font-medium text-foreground' }, 'Tailscale for Android (Play Store)'),
                E.createElement('div', { className: 'text-xs text-muted-foreground' }, 'play.google.com/store/apps/details?id=com.tailscale.ipn')
              ),
              E.createElement(BI, { variant: 'secondary', size: 'sm', onClick: function () { window.open('https://play.google.com/store/apps/details?id=com.tailscale.ipn', '_blank'); } }, 'Open')
            ),
            E.createElement('div', { className: 'flex items-center justify-between gap-2 px-3 py-2.5' },
              E.createElement('div', { className: 'min-w-0 flex-1' },
                E.createElement('div', { className: 'text-sm font-medium text-foreground' }, 'Tailscale Admin Console'),
                E.createElement('div', { className: 'text-xs text-muted-foreground' }, 'login.tailscale.com/admin/machines')
              ),
              E.createElement(BI, { variant: 'secondary', size: 'sm', onClick: function () { window.open('https://login.tailscale.com/admin/machines', '_blank'); } }, 'Open')
            )
          )
        )
      );
    }

    var connChildren = [
      E.createElement('div', { key: 'pair-form', className: 'p-3 flex flex-col gap-2' },
        E.createElement('div', { className: 'text-xs text-muted-foreground' }, 'Connect via Local LAN IP (same Wi-Fi), Tailscale IP (permanent, 100% free), or a Temporary Cloudflare Quick Tunnel (trycloudflare.com).'),
        E.createElement('input', {
          className: inputCls,
          type: 'url',
          placeholder: 'LAN, Tailscale, or trycloudflare.com URL',
          value: urlVal,
          onChange: function (e) { setUrlVal(e.target.value); }
        }),
        E.createElement('div', { className: 'flex items-center gap-2' },
          E.createElement('input', {
            className: inputCls + ' flex-1',
            type: 'text',
            maxLength: 6,
            placeholder: '6-digit code',
            value: codeVal,
            onChange: function (e) { setCodeVal(e.target.value); }
          }),
          E.createElement(BI, {
            variant: 'secondary',
            size: 'sm',
            className: 'inline-flex items-center gap-1.5 whitespace-nowrap shrink-0',
            onClick: function () {
              openQrScanner(function (raw) {
                try {
                  var p = new URL(raw.replace('antigravity-sync://', 'http://'));
                  var lan = p.searchParams.get('url') || '';
                  var rem = p.searchParams.get('remote') || '';
                  var c = p.searchParams.get('code') || '';
                  setUrlVal(rem || lan);
                  setCodeVal(c);
                  pairWithBestUrl(lan, rem, c, setStatusText);
                } catch (_) {}
              }, setStatusText);
            }
          }, qrSvg, 'Scan QR'),
          E.createElement(BI, {
            variant: 'primary',
            size: 'sm',
            className: 'whitespace-nowrap shrink-0',
            onClick: function () {
              var u = urlVal.trim();
              if (u.indexOf('antigravity-sync://') === 0) {
                try {
                  var p = new URL(u.replace('antigravity-sync://', 'http://'));
                  pairWithBestUrl(p.searchParams.get('url') || '', p.searchParams.get('remote') || '', p.searchParams.get('code') || codeVal.trim(), setStatusText);
                  return;
                } catch (_) {}
              }
              pairWithBestUrl(u, '', codeVal.trim(), setStatusText);
            }
          }, 'Pair')
        ),
        statusText ? E.createElement('div', { className: 'text-xs text-muted-foreground' }, statusText) : null,
        E.createElement('div', { className: 'text-xs text-amber-400/90 mt-1' }, 'Note on Temporary Quick Tunnel: trycloudflare.com links are temporary — the link changes and you must pair again if Antigravity Sync closes/reopens or your PC/laptop restarts. Use Tailscale below for a permanent link.')
      )
    ];

    var hostRows = hosts.length === 0
      ? [E.createElement(OU, { key: 'empty', label: 'No PCs paired yet', description: 'Use Scan QR or enter your LAN / Tailscale / Quick Tunnel URL above.' })]
      : hosts.map(function (h) {
          var u = String(h.activeUrl || h.baseUrl || h.remoteUrl || '');
          var isTailscale = u.indexOf('http://100.') === 0;
          var isQuickTunnel = u.indexOf('.trycloudflare.com') !== -1;
          var hasDual = !!(h.baseUrl && h.remoteUrl && h.baseUrl !== h.remoteUrl);
          var modeLabel = h.connected
            ? (isTailscale ? 'Online · Tailscale' : (isQuickTunnel ? 'Online · Temporary Tunnel (re-pair after PC restart)' : 'Online · LAN')) + (hasDual ? ' (Auto LAN/Tailscale)' : '')
            : 'Offline';
          return E.createElement('div', { key: h.hostId, className: 'flex items-center justify-between gap-2 px-3 py-2.5' },
            E.createElement('div', { className: 'min-w-0 flex-1' },
              E.createElement('div', { className: 'text-sm font-medium text-foreground truncate' }, h.hostname),
              E.createElement('div', { className: 'text-xs text-muted-foreground truncate' }, modeLabel)
            ),
            E.createElement(BI, {
              variant: 'secondary',
              size: 'sm',
              className: 'whitespace-nowrap shrink-0',
              onClick: function () {
                var b = bridge();
                if (b && typeof b.removeRemoteHost === 'function') {
                  b.removeRemoteHost(token(), h.hostId);
                  state.activeFrameUrl = '';
                  window.dispatchEvent(new CustomEvent('agy:remote-sync-updated'));
                }
              }
            }, 'Remove')
          );
        });

    return E.createElement(LU, {
      title: 'Remote PC',
      description: 'Connect your phone to Antigravity on your PC over Local LAN Wi-Fi, Tailscale (permanent), or Temporary Quick Tunnel.'
    },
      E.createElement(PU, { title: 'Connection' }, E.createElement(NU, null, connChildren)),
      E.createElement(PU, { title: 'Paired PCs', count: hosts.length }, E.createElement(NU, null, hostRows)),
      E.createElement(PU, { title: 'Permanent Remote Access (100% Free)' },
        E.createElement(NU, null,
          E.createElement('div', { className: 'flex items-center justify-between gap-2 px-3 py-2.5' },
            E.createElement('div', { className: 'min-w-0 flex-1' },
              E.createElement('div', { className: 'text-sm font-medium text-foreground' }, 'Tailscale Setup Guide'),
              E.createElement('div', { className: 'text-xs text-muted-foreground' }, 'Free permanent remote access over 5G/Wi-Fi using the same account on PC & phone')
            ),
            E.createElement(BI, { variant: 'secondary', size: 'sm', onClick: function () { setSubView('guide_tailscale'); } }, 'Guide')
          )
        )
      )
    );
  }

  window.__agRemoteSyncUI = {
    renderScreen: function (ctx) {
      if (!ctx || !ctx.React || !ctx.LU) return null;
      return ctx.React.createElement(RemotePCScreenInner, ctx);
    }
  };

  function renderSettingsSection() {
    // Handled natively via window.__agRemoteSyncUI inside main.js Settings
  }

  function renderSidebarSection() {
    ensureStyles();
    var targetParent = findProjectsScrollContainer();
    if (!targetParent) return;

    var sec = document.getElementById('agy-remote-sidebar-section');
    if (!sec) {
      state.lastSidebarKey = '';
      sec = document.createElement('div');
      sec.id = 'agy-remote-sidebar-section';
      sec.innerHTML =
        '<div class="agy-rs-hdr"><span>Remote PC</span></div>' +
        '<div id="agy-rs-tree"></div>';
      targetParent.appendChild(sec);
    } else if (sec.parentElement !== targetParent) {
      targetParent.appendChild(sec);
    }

    var tree = document.getElementById('agy-rs-tree');
    if (!tree) return;

    var key = JSON.stringify(state.hosts.map(function (h) {
      return { id: h.hostId, n: h.hostname, c: h.connected, hubs: h.hubs || [] };
    }));
    if (tree.hasChildNodes() && key === state.lastSidebarKey) return;
    state.lastSidebarKey = key;

    if (!state.hosts.length) {
      tree.innerHTML =
        '<div style="padding:4px 12px;font-size:12px;color:var(--agy-muted)">Add a PC in Settings (⚙)</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < state.hosts.length; i++) {
      var h = state.hosts[i];
      var hubs = h.hubs || [];
      if (hubs.length > 0) {
        for (var k = 0; k < hubs.length; k++) {
          var hub = hubs[k];
          var label = formatHubLabel(h.hostname, hub);
          html +=
            '<div class="agy-rs-row" data-open-host="' + esc(h.hostId) + '" data-open-port="' + esc(hub.httpPort) + '">' +
            '<div class="agy-rs-row-left">' +
            '<span class="agy-rs-dot' + (h.connected ? '' : ' off') + '"></span>' +
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(label) + '</span>' +
            '</div>' +
            '<span style="font-size:11px;color:var(--agy-muted);flex-shrink:0">Open</span>' +
            '</div>';
        }
      } else {
        html +=
          '<div class="agy-rs-row" data-open-host="' + esc(h.hostId) + '" data-open-port="">' +
          '<div class="agy-rs-row-left">' +
          '<span class="agy-rs-dot' + (h.connected ? '' : ' off') + '"></span>' +
          '<span>' + esc(h.hostname) + '</span>' +
          '</div>' +
          '<span style="font-size:11px;color:var(--agy-muted)">' + (h.connected ? 'Open' : 'Offline') + '</span>' +
          '</div>';
      }
    }
    tree.innerHTML = html;

    var rows = tree.querySelectorAll('[data-open-host]');
    for (var r = 0; r < rows.length; r++) {
      rows[r].onclick = function () {
        var hid = this.getAttribute('data-open-host');
        var portStr = this.getAttribute('data-open-port');
        var portNum = portStr ? Number(portStr) : 0;
        for (var j = 0; j < state.hosts.length; j++) {
          if (state.hosts[j].hostId === hid) {
            openRemoteHubFrame(state.hosts[j], portNum);
            return;
          }
        }
      };
    }
  }

  function checkPendingTarget() {
    var b = bridge();
    if (!b || typeof b.consumePendingSyncTarget !== 'function') return;
    try {
      var raw = b.consumePendingSyncTarget(token());
      if (!raw) return;
      var target = JSON.parse(raw);
      if (target.hostId) {
        for (var i = 0; i < state.hosts.length; i++) {
          if (state.hosts[i].hostId === target.hostId) {
            openRemoteHubFrame(state.hosts[i], 0);
            return;
          }
        }
      }
    } catch (_) {
    }
  }

  function refresh() {
    var next = readSyncState();
    state.hosts = next.hosts || [];
    checkPendingTarget();
    renderSidebarSection();
    renderSettingsSection();
  }

  if (typeof MutationObserver !== 'undefined') {
    var obs = new MutationObserver(function () {
      if (!document.getElementById('agy-remote-sidebar-section')) {
        renderSidebarSection();
      }
      if (!document.getElementById('agy-remote-settings-section')) {
        renderSettingsSection();
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', refresh);
  } else {
    refresh();
  }
  setInterval(refresh, POLL_MS);
})();


})();
