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

  // Lightweight PWA service worker registration.
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }
})();
