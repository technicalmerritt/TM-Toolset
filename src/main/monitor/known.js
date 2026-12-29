'use strict';
// Header monitor: the programs and parts of Windows the app recognises.
// Matched on the file name alone (lower case), so each entry also says where
// the real thing runs from: a look-alike in a user folder is not recognised.
// The table never says how much a program "should" use.
//
//   name     shown in the panel (the file's own description is used when a program is not here)
//   short    used in the top line ("Chrome has asked for ...")
//   from     the folders the real file runs from, in main's own words
//            ('Windows', 'Programs', 'ProgramData'). Seen anywhere else, the
//            name is not recognised. Left out when it can run from anywhere.
//   normal   false for a bag of unrelated things (Service Host): named, but not called Normal
//   grouped  true when the group is many unrelated processes: judged on its largest one
//   cpuNote  shown under the row in the Processor list
//   memNote  shown under the row in the Memory list
//   busy     a known Windows job: { line, what }. At a tenth of the processor or
//            more it is "Busy for now", named as the reason and not as a fault.
//            Only when the app has seen that it runs from one of its own
//            folders: a job whose folder could not be read is named, not excused.
//   freeTip  what frees memory quickest (browsers)

const WINDOWS = Object.freeze(['Windows']);
const BROWSER_NOTE = 'Web browser. Each tab and add-on is its own process, so memory grows with the number of tabs.';
const UPDATES = {
  name: 'Windows Modules Installer',
  from: WINDOWS,
  cpuNote: 'Windows is installing updates or repairing its own files. It usually settles when that is done. A restart may be waiting.',
  busy: { line: 'Windows is working on updates or repairs', what: 'Windows updates or repairs' },
};
const SEARCH = {
  name: 'Windows Search',
  from: WINDOWS,
  cpuNote: 'Windows Search is indexing files. It usually settles once the index is built.',
  busy: { line: 'Windows Search is indexing files', what: 'Windows Search indexing' },
};
const WINDOWS_UPDATE = {
  name: 'Windows Update',
  from: WINDOWS,
  cpuNote: 'Windows Update is checking for or installing updates. It usually settles when that is done.',
  busy: { line: 'Windows Update is checking for or installing updates', what: 'Windows Update' },
};
// DISM's helper is copied to a temporary folder each time it runs: the Windows
// one for Windows' own work, the signed-in person's for Disk Clean-up and the
// like. So the folder cannot tell the real one from a look-alike.
const DISM = {
  name: 'Windows servicing (DISM)',
  cpuNote: 'Windows is repairing or servicing its own files. It usually settles when that is done.',
  busy: { line: 'Windows is repairing or servicing its own files', what: 'Windows servicing' },
};
const VM = { name: 'Virtual machine', memNote: 'A virtual machine, WSL, Docker, Windows Sandbox or Android apps.' };
const browser = (name, short) => ({ name, short, memNote: BROWSER_NOTE, freeTip: 'Closing tabs in ' + short + ' is the quickest way to free some.' });

const TABLE = Object.freeze({
  // Browsers
  'chrome.exe': browser('Google Chrome', 'Chrome'),
  'msedge.exe': browser('Microsoft Edge', 'Edge'),
  'firefox.exe': browser('Mozilla Firefox', 'Firefox'),
  'brave.exe': browser('Brave', 'Brave'),
  'opera.exe': browser('Opera', 'Opera'),
  'msedgewebview2.exe': {
    name: 'Microsoft Edge WebView2', short: 'WebView2',
    memNote: 'Web pages shown inside other apps, such as Teams, Outlook and Widgets. Grouped together here.',
  },
  // Known Windows jobs
  // Defender runs from ProgramData (its updated copies) or Program Files, never from a user folder.
  'msmpeng.exe': {
    name: 'Microsoft Defender Antivirus', short: 'Microsoft Defender', from: Object.freeze(['ProgramData', 'Programs']),
    cpuNote: 'Microsoft Defender Antivirus. Busy during scans and after updates.',
    busy: { line: 'Microsoft Defender Antivirus is scanning', what: 'a Microsoft Defender scan' },
  },
  'tiworker.exe': UPDATES,
  'trustedinstaller.exe': UPDATES,
  'searchindexer.exe': SEARCH,
  'searchprotocolhost.exe': SEARCH,
  'searchfilterhost.exe': SEARCH,
  'mousocoreworker.exe': WINDOWS_UPDATE,
  'usoclient.exe': WINDOWS_UPDATE,
  'wuauclt.exe': WINDOWS_UPDATE,
  'dismhost.exe': DISM,
  'dism.exe': Object.assign({ from: WINDOWS }, DISM),
  'compattelrunner.exe': {
    name: 'Windows Compatibility Telemetry', from: WINDOWS,
    cpuNote: 'A scheduled Windows compatibility check. It usually finishes by itself.',
    busy: { line: 'Windows is running a scheduled compatibility check', what: 'a Windows compatibility check' },
  },
  'mrt.exe': {
    name: 'Windows Malicious Software Removal Tool', from: WINDOWS,
    cpuNote: 'The monthly malware check that comes with Windows updates. It usually finishes by itself.',
    busy: { line: 'Windows is running its monthly malware check', what: 'the Windows malware check' },
  },
  'defrag.exe': {
    name: 'Drive optimiser', from: WINDOWS,
    cpuNote: 'Windows is optimising a drive. It usually finishes by itself.',
    busy: { line: 'Windows is optimising a drive', what: 'drive optimising' },
  },
  // Parts of Windows
  'system': { name: 'System', from: WINDOWS, cpuNote: 'Windows itself and its drivers.', memNote: 'Windows itself and its drivers.' },
  'memory compression': {
    name: 'Memory Compression', from: WINDOWS,
    memNote: 'Windows squeezing memory so it can avoid using the disk. A large figure is a sign the PC is short of memory, not a fault of its own.',
  },
  'registry': { name: 'Registry', from: WINDOWS, memNote: 'The Windows registry, held in memory.' },
  'secure system': { name: 'Secure System', from: WINDOWS },
  'dwm.exe': { name: 'Desktop Window Manager', from: WINDOWS, cpuNote: 'Draws the Windows desktop.' },
  'svchost.exe': {
    name: 'Service Host', from: WINDOWS, normal: false, grouped: true,
    cpuNote: 'Windows services, grouped together.', memNote: 'Windows services, grouped together.',
  },
  'wmiprvse.exe': {
    name: 'WMI Provider Host', from: WINDOWS,
    cpuNote: "Windows answering another program's questions about the PC. Another program is making it busy, sometimes TM Toolset's own scans.",
  },
  'csrss.exe': { name: 'Client Server Runtime', from: WINDOWS },
  'lsass.exe': { name: 'Local Security Authority', from: WINDOWS },
  'audiodg.exe': { name: 'Windows Audio', from: WINDOWS },
  'spoolsv.exe': { name: 'Print Spooler', from: WINDOWS },
  'taskmgr.exe': { name: 'Task Manager', from: WINDOWS },
  // Other
  'onedrive.exe': { name: 'Microsoft OneDrive', short: 'OneDrive', cpuNote: 'OneDrive is syncing files.' },
  'vmmem': VM,
  'vmmemwsl': VM,
  'vmwp.exe': Object.assign({ from: WINDOWS }, VM),
});

// Service Host is only "busy for now" when its busiest services are Windows Update's.
const UPDATE_SERVICES = Object.freeze(['wuauserv', 'usosvc', 'bits', 'dosvc']);
const SERVICE_BUSY = Object.freeze({ line: 'Windows Update is checking for or downloading updates', what: 'Windows Update' });

// Names with no ".exe": parts of Windows that are not files.
const PSEUDO = Object.freeze(['system', 'memory compression', 'registry', 'secure system', 'vmmem', 'vmmemwsl']);

// The entry for a file name, or null. `where` is main's own word for where the
// program runs from ('Windows', 'Programs', ...) or null when it is not known.
// A name seen running from a folder that is not one of its own is a look-alike:
// null. When the folder could not be read the entry is still returned, so the
// program is named, but without `busy`: only a job the app has placed is
// excused as "Busy for now".
function lookup(exe, where) {
  const key = String(exe || '').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(TABLE, key)) return null;
  const e = TABLE[key];
  if (!e.from) return e;
  if (where && !e.from.includes(where)) return null;   // a look-alike somewhere else
  if (!where && e.busy) return unplaced(key, e);
  return e;
}
const UNPLACED = new Map();
function unplaced(key, e) {
  if (!UNPLACED.has(key)) {
    const copy = Object.assign({}, e);
    delete copy.busy;
    UNPLACED.set(key, Object.freeze(copy));
  }
  return UNPLACED.get(key);
}

function serviceBusy(services) {
  for (const s of Array.isArray(services) ? services : []) {
    if (UPDATE_SERVICES.includes(String(s).toLowerCase())) return SERVICE_BUSY;
  }
  return null;
}

module.exports = { TABLE, lookup, serviceBusy, PSEUDO, UPDATE_SERVICES };
