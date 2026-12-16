'use strict';

// Shows the "running without admin" banner and relaunches elevated on request.
window.addEventListener('DOMContentLoaded', async () => {
  const banner = document.getElementById('elevBanner');
  const btn = document.getElementById('elevBtn');
  if (!banner || !window.appInfo) return;

  try {
    const elevated = await window.appInfo.isElevated();
    banner.hidden = !!elevated;
    document.body.classList.toggle('not-elevated', !elevated);
  } catch {
    banner.hidden = true;
  }

  if (btn) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Starting…';
      try {
        const r = await window.appInfo.relaunchElevated();
        // Refused (a job is still running) or failed: put the button back and say why.
        if (r === false || (r && r.ok === false)) {
          btn.disabled = false;
          btn.textContent = 'Run as administrator';
          const why = (r && r.error) || 'TM Toolset could not restart as administrator. Close it and start it again with Run as administrator.';
          btn.title = why;
          const t = document.getElementById('toast');
          if (t) { t.textContent = why; t.className = 'toast toast--show toast--error'; setTimeout(() => { t.className = 'toast'; }, 6000); }
        }
      } catch {
        btn.disabled = false;
        btn.textContent = 'Run as administrator';
      }
    });
  }
});
