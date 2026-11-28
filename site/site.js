// Progressive enhancement only: all pages remain readable without JavaScript.
(function () {
  // Native <dialog> modals for reward and follow QR codes.
  document.querySelectorAll('[data-open]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var id = btn.getAttribute('data-open');
      var dlg = id ? document.getElementById(id) : null;
      if (dlg && typeof dlg.showModal === 'function') dlg.showModal();
    });
  });

  document.querySelectorAll('dialog.modal').forEach(function (dlg) {
    dlg.addEventListener('click', function (event) {
      if (event.target === dlg) dlg.close();
    });
  });

  // Copy buttons for Agent Handoff prompt & install commands (Clipboard API + textarea fallback).
  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        document.body.removeChild(ta);
      }
    });
  }

  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var targetId = btn.getAttribute('data-copy');
      var el = targetId ? document.getElementById(targetId) : null;
      if (!el) return;
      var text = el.textContent || '';
      var idle = btn.getAttribute('data-label-idle') || btn.textContent || '复制';
      var done = btn.getAttribute('data-label-done') || '已复制';
      copyText(text.trim()).then(function () {
        btn.textContent = done;
        clearTimeout(btn._copyTimer);
        btn._copyTimer = setTimeout(function () {
          btn.textContent = idle;
        }, 1600);
      }).catch(function () {});
    });
  });

  // Hydrate latest macOS release metadata from /download/latest.json (progressive enhancement).
  var dlRoot = document.querySelector('[data-downloads]');
  if (dlRoot && window.fetch) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctrl) setTimeout(function () { ctrl.abort(); }, 6000);
    fetch('/download/latest.json', ctrl ? { signal: ctrl.signal } : undefined)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data) return;
        var arm = data.downloads && data.downloads['mac-arm'];
        var latestEl = document.querySelector('[data-latest]');
        if (latestEl && data.version) {
          var prefix = latestEl.getAttribute('data-label') || 'v';
          latestEl.textContent = prefix + data.version + (data.pub_date ? ' · ' + String(data.pub_date).slice(0, 10) : '');
        }
        if (arm) {
          document.querySelectorAll('[data-dmg-link]').forEach(function (a) {
            if (arm.url) a.setAttribute('href', arm.url);
          });
          document.querySelectorAll('[data-dmg-size]').forEach(function (el) {
            if (arm.size) el.textContent = (arm.size / 1048576).toFixed(1) + ' MB';
          });
          document.querySelectorAll('[data-dmg-sha]').forEach(function (el) {
            if (arm.sha256) {
              el.textContent = 'SHA-256: ' + String(arm.sha256).slice(0, 16) + '…';
              el.setAttribute('title', String(arm.sha256));
            }
          });
        }
      })
      .catch(function () {});
  }

  // Lightweight PWA service worker registration.
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }
})();
