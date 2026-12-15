'use strict';

// Opens a small, fixed whitelist of Windows locations on request from a finding.
// The renderer can only ask for a known token — never an arbitrary command.

const { shell } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');

function sys32(file) {
  return path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', file);
}

function runExe(file, args) {
  try {
    const c = spawn(file, args || [], { detached: true, stdio: 'ignore', windowsHide: false });
    c.unref();
    return true;
  } catch {
    return false;
  }
}

async function openToken(token) {
  switch (token) {
    case 'startup-apps':
      await shell.openExternal('ms-settings:startupapps');
      return true;
    case 'task-manager':
      return runExe(sys32('taskmgr.exe'));
    case 'services':
      await shell.openPath(sys32('services.msc'));
      return true;
    case 'task-scheduler':
      await shell.openPath(sys32('taskschd.msc'));
      return true;
    case 'device-manager':
      await shell.openPath(sys32('devmgmt.msc'));
      return true;
    case 'event-viewer':
      await shell.openPath(sys32('eventvwr.msc'));
      return true;
    case 'reliability':
      return runExe(sys32('perfmon.exe'), ['/rel']);
    case 'disk-cleanup':
      return runExe(sys32('cleanmgr.exe'));
    case 'optimize-drives':
      return runExe(sys32('dfrgui.exe'));
    case 'storage-settings':
      await shell.openExternal('ms-settings:storagesense');
      return true;
    case 'windows-update':
      await shell.openExternal('ms-settings:windowsupdate');
      return true;
    case 'windows-security':
      await shell.openExternal('windowsdefender:');
      return true;
    case 'firewall':
      await shell.openPath(sys32('Firewall.cpl'));
      return true;
    case 'programs':
      await shell.openPath(sys32('appwiz.cpl'));
      return true;
    case 'restore-settings':
      return runExe(sys32('SystemPropertiesProtection.exe'));
    case 'power-settings':
      // Classic Power Options applet — lets the technician switch the active
      // plan directly (the modern Settings page hides the plan chooser).
      await shell.openPath(sys32('powercfg.cpl'));
      return true;
    case 'hosts-file':
      return runExe(sys32('notepad.exe'), [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')]);
    default:
      return false;
  }
}

// True for this PC and for addresses on the local network. No link in the app
// points at one, so a page that asks for one is not behaving as designed.
function isLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.includes(':')) {
    // IPv6: loopback, unspecified, link-local (fe80::/10), unique local (fc00::/7), IPv4-mapped.
    return h === '::1' || h === '::' || /^fe[89ab]/.test(h) || /^f[cd]/.test(h) || h.startsWith('::ffff:');
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

// Hands a web link to the default browser. Only http/https, no sign-in details
// inside the address, nothing absurdly long, and nothing on this PC or the local
// network. There is deliberately no list of allowed sites: News, Parts and the
// supplier links go to any public site.
async function openUrl(url) {
  try {
    const raw = String(url == null ? '' : url);
    if (!raw || raw.length > 2000) return false;
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password) return false;
    if (isLocalHost(u.hostname)) return false;
    await shell.openExternal(u.href);
    return true;
  } catch {
    /* ignore */
  }
  return false;
}

module.exports = { openToken, openUrl, isLocalHost };
