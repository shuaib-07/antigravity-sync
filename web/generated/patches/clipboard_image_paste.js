(function(){
/**
 * patches/clipboard_image_paste/install.js - Enables pasting images into chat
 * from Android's clipboard or soft keyboard (Gboard / Samsung Keyboard commitContent).
 */
var global = typeof window !== 'undefined' ? window : this;
if (!global.__AG_CLIPBOARD_IMAGE_PASTE__) {
  global.__AG_CLIPBOARD_IMAGE_PASTE__ = true;

  function base64ToUint8Array(b64) {
    var bin = atob(b64);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findComposerTarget() {
    var active = document.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)) {
      return active;
    }
    var selectors = [
      'textarea',
      '[contenteditable="true"]',
      '[role="textbox"]'
    ];
    for (var s = 0; s < selectors.length; s++) {
      var list = document.querySelectorAll(selectors[s]);
      for (var i = list.length - 1; i >= 0; i--) {
        if (isVisible(list[i])) {
          return list[i];
        }
      }
    }
    return document.body || document.documentElement;
  }

  function findImageFileInput() {
    var inputs = document.querySelectorAll('input[type="file"]');
    var wildcardAll = '*' + '/' + '*';
    for (var i = inputs.length - 1; i >= 0; i--) {
      var accept = (inputs[i].getAttribute('accept') || '').toLowerCase();
      if (!accept || accept.indexOf('image') >= 0 || accept.indexOf(wildcardAll) >= 0) {
        return inputs[i];
      }
    }
    return inputs.length > 0 ? inputs[inputs.length - 1] : null;
  }

  function attachDataTransfer(ev, name, dt) {
    try {
      if (!ev[name] || !ev[name].files || ev[name].files.length === 0) {
        Object.defineProperty(ev, name, {
          configurable: true,
          enumerable: true,
          get: function () { return dt; }
        });
      }
    } catch (ignored) {}
  }

  global.__agPasteImage = function (base64, mimeType, filename) {
    if (!base64) return false;
    try {
      var remoteWrap = document.getElementById('agy-remote-frame-wrap');
      if (remoteWrap && remoteWrap.classList && remoteWrap.classList.contains('open')) {
        var remoteFrame = document.getElementById('agy-remote-iframe');
        if (remoteFrame && remoteFrame.contentWindow) {
          remoteFrame.contentWindow.postMessage({
            __agPasteImage: true,
            base64: base64,
            mimeType: mimeType || 'image/png',
            filename: filename || 'pasted_image.png'
          }, '*');
          return true;
        }
      }

      var bytes = base64ToUint8Array(base64);
      var type = mimeType || 'image/png';
      var name = filename || 'pasted_image.png';
      var file = new File([bytes], name, { type: type, lastModified: Date.now() });
      var dt = new DataTransfer();
      dt.items.add(file);

      var target = findComposerTarget();
      if (target && typeof target.focus === 'function') {
        try { target.focus(); } catch (ignored) {}
      }

      var pasteEv;
      if (typeof ClipboardEvent === 'function') {
        pasteEv = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
      } else {
        pasteEv = new Event('paste', { bubbles: true, cancelable: true });
      }
      pasteEv.__agSyntheticPaste = true;
      attachDataTransfer(pasteEv, 'clipboardData', dt);
      var notCanceled = target.dispatchEvent(pasteEv);
      if (!notCanceled || pasteEv.defaultPrevented) {
        return true;
      }

      var dropEv;
      if (typeof DragEvent === 'function') {
        dropEv = new DragEvent('drop', {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt
        });
      } else {
        dropEv = new Event('drop', { bubbles: true, cancelable: true });
      }
      attachDataTransfer(dropEv, 'dataTransfer', dt);
      notCanceled = target.dispatchEvent(dropEv);
      if (!notCanceled || dropEv.defaultPrevented) {
        return true;
      }

      var fileInput = findImageFileInput();
      if (fileInput) {
        try {
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        } catch (ignored) {}
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[AGY_PASTE] image paste failed', e);
      }
    }
    return false;
  };

  try {
    document.addEventListener('paste', function (e) {
      if (!e || e.__agSyntheticPaste) return;
      var cd = e.clipboardData;
      if (cd) {
        if (cd.files && cd.files.length > 0) return;
        var plain = '';
        try { plain = cd.getData('text/plain') || ''; } catch (ignored) {}
        if (plain.length > 0) return;
      }
      var bridge = global.Android || global.AndroidBridge;
      if (!bridge || typeof global.__agCallNative__ !== 'function') return;

      if (typeof bridge.hasClipboardImage === 'function'
          && typeof bridge.requestClipboardImagePaste === 'function') {
        if (!global.__agCallNative__('hasClipboardImage')) return;
        e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        global.__agCallNative__('requestClipboardImagePaste');
        return;
      }

      if (typeof bridge.readClipboardImage !== 'function') return;
      var raw = global.__agCallNative__('readClipboardImage');
      if (!raw) return;
      var parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (ignored) {
        return;
      }
      if (!parsed || !parsed.base64) return;

      e.preventDefault();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      global.__agPasteImage(parsed.base64, parsed.mimeType, parsed.filename);
    }, true);

    var remoteFocused = false;
    var clipBtn = null;
    function ensureClipBtn() {
      if (clipBtn) return clipBtn;
      clipBtn = document.createElement('button');
      clipBtn.type = 'button';
      clipBtn.id = 'agy-clip-img-btn';
      clipBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>' +
        '<span>Paste image</span>';
      clipBtn.style.cssText =
        'position:fixed;right:14px;bottom:74px;z-index:99999;display:none;align-items:center;gap:6px;' +
        'padding:7px 12px;border-radius:999px;border:1px solid rgba(255,255,255,0.16);' +
        'background:rgba(24,24,27,0.94);color:#fafafa;font-size:12px;font-weight:500;' +
        'box-shadow:0 6px 20px rgba(0,0,0,0.35);cursor:pointer;backdrop-filter:blur(8px);';
      var preventFocusLoss = function (ev) { ev.preventDefault(); };
      clipBtn.addEventListener('mousedown', preventFocusLoss);
      clipBtn.addEventListener('touchstart', preventFocusLoss, { passive: false });
      clipBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        var token = global.__AG_NATIVE_BRIDGE_TOKEN__;
        var bridge = global.Android || global.AndroidBridge;
        if (token && bridge && typeof bridge.requestClipboardImagePaste === 'function') {
          bridge.requestClipboardImagePaste(String(token));
        }
        clipBtn.style.display = 'none';
      });
      document.body.appendChild(clipBtn);
      return clipBtn;
    }

    function isComposerEl(el) {
      if (!el) return false;
      if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
      if (el.getAttribute && el.getAttribute('role') === 'textbox') return true;
      return !!(el.closest && el.closest('[contenteditable="true"], [role="textbox"], textarea'));
    }

    function updateClipBtn() {
      var token = global.__AG_NATIVE_BRIDGE_TOKEN__;
      var bridge = global.Android || global.AndroidBridge;
      if (!token || !bridge || typeof bridge.hasClipboardImage !== 'function') return;
      var active = isComposerEl(document.activeElement) || remoteFocused;
      if (!active || !bridge.hasClipboardImage(String(token))) {
        if (clipBtn) clipBtn.style.display = 'none';
        return;
      }
      var btn = ensureClipBtn();
      var isLight = document.documentElement.classList.contains('light');
      btn.style.background = isLight ? 'rgba(244,244,245,0.96)' : 'rgba(24,24,27,0.94)';
      btn.style.color = isLight ? '#09090b' : '#fafafa';
      btn.style.borderColor = isLight ? 'rgba(0,0,0,0.14)' : 'rgba(255,255,255,0.16)';
      btn.style.display = 'inline-flex';
    }

    document.addEventListener('focusin', function () { setTimeout(updateClipBtn, 30); }, true);
    document.addEventListener('focusout', function () { setTimeout(updateClipBtn, 120); }, true);
    document.addEventListener('pointerup', function () { setTimeout(updateClipBtn, 40); }, true);
    window.addEventListener('message', function (ev) {
      var d = ev && ev.data;
      if (d && typeof d.__agyComposerFocus === 'boolean') {
        remoteFocused = d.__agyComposerFocus;
        updateClipBtn();
      }
    });
  } catch (e) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[AGY_PASTE] listener install error', e);
    }
  }
}


})();
