'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  list: () => ipcRenderer.invoke('tools:list'),
  save: (tool) => ipcRenderer.invoke('tools:save', tool),
  remove: (id) => ipcRenderer.invoke('tools:delete', id),
  launch: (id) => ipcRenderer.invoke('tools:launch', id),
  pickExe: () => ipcRenderer.invoke('dialog:pickExe'),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  revealConfig: () => ipcRenderer.invoke('config:reveal'),
  dataInfo: () => ipcRenderer.invoke('tools:dataInfo'),
  toolsFeed: () => ipcRenderer.invoke('tools:feed'),
  toolsMarkSeen: (ids) => ipcRenderer.invoke('tools:markSeen', { ids }),
  toolsGetFeedUrl: () => ipcRenderer.invoke('tools:getFeedUrl'),
  toolsSetFeedUrl: (url) => ipcRenderer.invoke('tools:setFeedUrl', { url }),
  download: (args) => ipcRenderer.invoke('tools:download', args),
  importFile: (args) => ipcRenderer.invoke('tools:importFile', args),
  onDownloadProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('tools:download-progress', handler);
    return () => ipcRenderer.removeListener('tools:download-progress', handler);
  },
  onLaunchError: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('tools:launch-error', handler);
    return () => ipcRenderer.removeListener('tools:launch-error', handler);
  },
});

contextBridge.exposeInMainWorld('scanner', {
  run: () => ipcRenderer.invoke('scan:run'),
  cancel: () => ipcRenderer.invoke('scan:cancel'),
  exportReport: (opts) => ipcRenderer.invoke('scan:export', opts),
  cards: () => ipcRenderer.invoke('scan:cards'),
  cardNote: (which, ticketId) => ipcRenderer.invoke('scan:cardNote', { which: String(which || ''), ticketId: String(ticketId == null ? '' : ticketId) }),
  cardHandout: () => ipcRenderer.invoke('scan:cardHandout', { which: 'baseline' }),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('scan:progress', handler);
    return () => ipcRenderer.removeListener('scan:progress', handler);
  },
});

contextBridge.exposeInMainWorld('inform', {
  run: () => ipcRenderer.invoke('inform:run'),
  runFast: () => ipcRenderer.invoke('inform:runFast'),
  exportText: (data, opts) => ipcRenderer.invoke('inform:export', data, opts),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('inform:progress', handler);
    return () => ipcRenderer.removeListener('inform:progress', handler);
  },
});

contextBridge.exposeInMainWorld('gpu', {
  read: () => ipcRenderer.invoke('gpu:read'),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('gpu:progress', handler);
    return () => ipcRenderer.removeListener('gpu:progress', handler);
  },
  // Live sensors (Phase 2): start/stop a streaming read; onSample delivers one
  // sample per tick while it runs.
  liveStart: (opts) => ipcRenderer.invoke('gpu:liveStart', opts),
  liveStop: () => ipcRenderer.invoke('gpu:liveStop'),
  onSample: (cb) => {
    const handler = (_e, sample) => cb(sample);
    ipcRenderer.on('gpu:sample', handler);
    return () => ipcRenderer.removeListener('gpu:sample', handler);
  },
});

contextBridge.exposeInMainWorld('sys', {
  open: (token) => ipcRenderer.invoke('action:open', token),
  openUrl: (url) => ipcRenderer.invoke('action:openUrl', url),
});

contextBridge.exposeInMainWorld('license', {
  status: () => ipcRenderer.invoke('license:status'),
  machineId: () => ipcRenderer.invoke('license:machineId'),
  activate: (key, email) => ipcRenderer.invoke('license:activate', { key, email }),
  deactivate: () => ipcRenderer.invoke('license:deactivate'),
});

contextBridge.exposeInMainWorld('updates', {
  check: () => ipcRenderer.invoke('updates:check'),
  apply: () => ipcRenderer.invoke('updates:apply'),
  repo: () => ipcRenderer.invoke('updates:repo'),
  onProgress: (cb) => ipcRenderer.on('update:progress', (_e, p) => cb(p)),
});

contextBridge.exposeInMainWorld('theme', {
  get: () => ipcRenderer.invoke('theme:get'),
  set: (theme) => ipcRenderer.invoke('theme:set', { theme }),
  pickLogo: () => ipcRenderer.invoke('theme:pickLogo'),
  setAppIcon: (value) => ipcRenderer.invoke('theme:appIcon', { value }),
  pickAppIcon: () => ipcRenderer.invoke('theme:pickAppIcon'),
});

contextBridge.exposeInMainWorld('appInfo', {
  version: () => ipcRenderer.invoke('app:version'),
  isElevated: () => ipcRenderer.invoke('app:isElevated'),
  relaunchElevated: () => ipcRenderer.invoke('app:relaunchElevated'),
});

contextBridge.exposeInMainWorld('startupItems', {
  list: () => ipcRenderer.invoke('startup:list'),
  toggle: (item, enable) => ipcRenderer.invoke('startup:toggle', { item, enable }),
});

contextBridge.exposeInMainWorld('drives', {
  list: () => ipcRenderer.invoke('drives:list'),
  optimise: (args) => ipcRenderer.invoke('drives:optimise', args),   // { action, letter? } -> { ok, data, error }
  surfaceTest: (disk) => ipcRenderer.invoke('drives:surface', { disk }),
  speedTest: (disk) => ipcRenderer.invoke('drives:speed', { disk }),
  capacityTest: (args) => ipcRenderer.invoke('drives:capacity', args),
  capacityCancel: () => ipcRenderer.invoke('drives:capacityCancel'),
  onTestProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('drives:test-progress', handler);
    return () => ipcRenderer.removeListener('drives:test-progress', handler);
  },
});

contextBridge.exposeInMainWorld('crash', {
  list: () => ipcRenderer.invoke('crash:list'),
});

contextBridge.exposeInMainWorld('news', {
  fetch: () => ipcRenderer.invoke('news:fetch'),
});

contextBridge.exposeInMainWorld('report', {
  saveHtml: (args) => ipcRenderer.invoke('report:saveHtml', args),
  // Readings for the customer report: updates, restart, antivirus, activation.
  snapshot: (a) => ipcRenderer.invoke('report:snapshot', { since: Number(a && a.since) || 0, pending: !!(a && a.pending) }),
  scanFacts: () => ipcRenderer.invoke('report:scanFacts'),
  backupHeld: (a) => ipcRenderer.invoke('report:backupHeld', { ticketNumber: String((a && a.ticketNumber) == null ? '' : a.ticketNumber) }),
  branding: () => ipcRenderer.invoke('report:branding'),
  setTechnician: (a) => ipcRenderer.invoke('report:setTechnician', { name: String((a && a.name) == null ? '' : a.name) }),
  // The customer copy as a PDF (main names it after the ticket), then show it in its folder.
  savePdf: (a) => ipcRenderer.invoke('report:savePdf', { html: String((a && a.html) == null ? '' : a.html), ticket: String((a && a.ticket) == null ? '' : a.ticket) }),
  revealPdf: () => ipcRenderer.invoke('report:revealPdf'),
  // Add the PDF just saved to that ticket's Attachments (through OneDrive). Only
  // the ticket number goes to main, never a path or a link.
  attachToTicket: (a) => ipcRenderer.invoke('report:attachToTicket', { ticketNumber: String((a && a.ticketNumber) == null ? '' : a.ticketNumber) }),
});

// Microsoft 365 sign-in for the report PDF (Settings → Connections). Main keeps
// the IDs and the sign-in; the page only ever learns whether each is set.
contextBridge.exposeInMainWorld('msAccount', {
  status: () => ipcRenderer.invoke('ms:status'),
  saveIds: (a) => ipcRenderer.invoke('ms:saveIds', { clientId: String((a && a.clientId) == null ? '' : a.clientId), tenantId: String((a && a.tenantId) == null ? '' : a.tenantId) }),
  signIn: () => ipcRenderer.invoke('ms:signIn'),
  signOut: () => ipcRenderer.invoke('ms:signOut'),
  test: () => ipcRenderer.invoke('ms:test'),
});

// The job record behind the customer report, kept per Syncro ticket on the
// stick. No customer name; serial numbers only as salted hashes (in main).
contextBridge.exposeInMainWorld('jobRecord', {
  get: (a) => ipcRenderer.invoke('jobrec:get', { ticketId: String((a && a.ticketId) == null ? '' : a.ticketId) }),
  update: (a) => ipcRenderer.invoke('jobrec:update', { ticketId: String((a && a.ticketId) == null ? '' : a.ticketId), ticketNumber: String((a && a.ticketNumber) == null ? '' : a.ticketNumber), ops: a && a.ops }),
  findRun: (a) => ipcRenderer.invoke('jobrec:findRun', { run: String((a && a.run) == null ? '' : a.run) }),
  clear: (a) => ipcRenderer.invoke('jobrec:clear', { ticketId: String((a && a.ticketId) == null ? '' : a.ticketId) }),
});

contextBridge.exposeInMainWorld('thermal', {
  read: () => ipcRenderer.invoke('thermal:read'),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('thermal:progress', handler);
    return () => ipcRenderer.removeListener('thermal:progress', handler);
  },
  loadStart: (phase) => ipcRenderer.invoke('thermal:loadStart', { phase: phase === 'after' ? 'after' : 'before' }),
  loadStop: () => ipcRenderer.invoke('thermal:loadStop'),
  loadBeat: () => ipcRenderer.invoke('thermal:loadBeat'),
  onLoad: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('thermal:load-progress', handler);
    return () => ipcRenderer.removeListener('thermal:load-progress', handler);
  },
});

contextBridge.exposeInMainWorld('checklist', {
  get: (args) => ipcRenderer.invoke('checklist:get', args),
  save: (args) => ipcRenderer.invoke('checklist:save', args),
  delete: (args) => ipcRenderer.invoke('checklist:delete', args),
});

// Guided jobs: step ticks for the PC the stick is plugged into. The renderer
// never names the PC; main always uses this machine's own id.
contextBridge.exposeInMainWorld('jobs', {
  get: () => ipcRenderer.invoke('jobs:get'),
  save: (args) => ipcRenderer.invoke('jobs:save', { data: args && args.data, ticketId: args && args.ticketId }),
  clear: () => ipcRenderer.invoke('jobs:clear'),
  // Carry on a job after Windows was reinstalled (same PC serial, same ticket).
  findMoved: (args) => ipcRenderer.invoke('jobs:findMoved', { ticketId: args && args.ticketId }),
  adoptMoved: (args) => ipcRenderer.invoke('jobs:adoptMoved', { ticketId: args && args.ticketId }),
});

// Settings > Data on this stick. Counts, dates and sizes only; a delete names
// a store id and a number of days, never a path. Main asks before deleting.
contextBridge.exposeInMainWorld('stickData', {
  summary: () => ipcRenderer.invoke('stickdata:summary'),
  delete: (id, olderThanDays) => ipcRenderer.invoke('stickdata:delete', { id: String(id == null ? '' : id), olderThanDays: Number(olderThanDays) }),
});

contextBridge.exposeInMainWorld('battery', {
  list: () => ipcRenderer.invoke('battery:list'),
  openReport: () => ipcRenderer.invoke('battery:openReport'),
});

contextBridge.exposeInMainWorld('devices', {
  list: () => ipcRenderer.invoke('devices:list'),
});

contextBridge.exposeInMainWorld('surface', {
  run: () => ipcRenderer.invoke('scan:surface'),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('scan:surface-progress', handler);
    return () => ipcRenderer.removeListener('scan:surface-progress', handler);
  },
});

contextBridge.exposeInMainWorld('settings', {
  get: () => ipcRenderer.invoke('settings:get'),
  save: (payload) => ipcRenderer.invoke('settings:save', payload),
  test: (payload) => ipcRenderer.invoke('settings:test', payload),
});

contextBridge.exposeInMainWorld('idevice', {
  status: () => ipcRenderer.invoke('idevice:status'),
  read: (udid) => ipcRenderer.invoke('idevice:read', { udid }),
  watch: (on) => ipcRenderer.invoke('idevice:watch', { on }),
  install: () => ipcRenderer.invoke('idevice:install'),
  openToolsDir: () => ipcRenderer.invoke('idevice:openToolsDir'),
  onDevices: (cb) => ipcRenderer.on('idevice:devices', (_e, list) => cb(list)),
});

contextBridge.exposeInMainWorld('syncro', {
  lookup: (args) => ipcRenderer.invoke('syncro:lookup', args),
  listTickets: (args) => ipcRenderer.invoke('syncro:listTickets', args),
  thisPc: () => ipcRenderer.invoke('syncro:thisPc'),
  getCustomer: (args) => ipcRenderer.invoke('syncro:getCustomer', args),
  postScan: (args) => ipcRenderer.invoke('syncro:postScan', args),
  postNote: (args) => ipcRenderer.invoke('syncro:postNote', args),
  assetTypes: () => ipcRenderer.invoke('syncro:assetTypes'),
  createAsset: (args) => ipcRenderer.invoke('syncro:createAsset', args),
  // Save this PC (or Apple device) to the loaded ticket's customer without duplicates.
  // Only a ticket id is sent for the customer: main reads it from Syncro.
  findAssets: (args) => ipcRenderer.invoke('syncro:findAssets', { ticketId: args && args.ticketId, serial: args && args.serial }),
  saveAsset: (args) => ipcRenderer.invoke('syncro:saveAsset', {
    ticketId: args && args.ticketId, expectCustomerId: args && args.expectCustomerId, assetId: args && args.assetId, name: args && args.name,
    assetTypeId: args && args.assetTypeId, assetTypeName: args && args.assetTypeName, serial: args && args.serial,
    properties: args && args.properties, checkedOther: args && args.checkedOther, createUnchecked: args && args.createUnchecked,
    confirmedManaged: args && args.confirmedManaged, kind: args && args.kind,
  }),
  upsertProduct: (args) => ipcRenderer.invoke('syncro:upsertProduct', args),
  addTicketPart: (args) => ipcRenderer.invoke('syncro:addTicketPart', args),
  createEstimate: (args) => ipcRenderer.invoke('syncro:createEstimate', args),
});

contextBridge.exposeInMainWorld('parts', {
  get: () => ipcRenderer.invoke('parts:get'),
  save: (args) => ipcRenderer.invoke('parts:save', args),
  thisPc: () => ipcRenderer.invoke('parts:thisPc'),
  search: (args) => ipcRenderer.invoke('parts:search', args),
  historyGet: () => ipcRenderer.invoke('parts:historyGet'),
  historyLog: (args) => ipcRenderer.invoke('parts:historyLog', args),
  historyClear: () => ipcRenderer.invoke('parts:historyClear'),
});

// Ticket panel and labour timer in the top bar. Only a ticket id (plus the new
// status, or the minutes, note and billable tick) is ever sent: main reads the
// customer, the timer and the allowed statuses from Syncro itself.
contextBridge.exposeInMainWorld('syncroTicket', {
  detail: (ticketId) => ipcRenderer.invoke('syncro:ticketDetail', { ticketId }),
  history: (ticketId) => ipcRenderer.invoke('syncro:ticketHistory', { ticketId }),
  statuses: () => ipcRenderer.invoke('syncro:ticketStatuses'),
  setStatus: (ticketId, status) => ipcRenderer.invoke('syncro:setTicketStatus', { ticketId, status }),
  timerState: (ticketId) => ipcRenderer.invoke('syncro:timerState', { ticketId }),
  timerStart: (ticketId) => ipcRenderer.invoke('syncro:timerStart', { ticketId }),
  timerStop: (args) => ipcRenderer.invoke('syncro:timerStop', {
    ticketId: args && args.ticketId, minutes: args && args.minutes, notes: args && args.notes, billable: args && args.billable,
  }),
});

// Create ticket for a walk-in (Group C). Searching only reads. createTicket is
// sent once per request id; main refuses a repeat and checks the issue type and
// status against Syncro's own lists. findNewTicket looks after no answer came.
contextBridge.exposeInMainWorld('syncroCreate', {
  searchCustomers: (query) => ipcRenderer.invoke('syncro:searchCustomers', { query: typeof query === 'string' ? query : '' }),
  ticketOptions: () => ipcRenderer.invoke('syncro:ticketOptions'),
  createTicket: (a) => ipcRenderer.invoke('syncro:createTicket', {
    requestId: a && a.requestId, customerId: a && a.customerId,
    newCustomer: a && a.newCustomer ? { first: a.newCustomer.first, last: a.newCustomer.last, contact: a.newCustomer.contact } : undefined,
    subject: a && a.subject, issueType: a && a.issueType, status: a && a.status, reported: a && a.reported,
  }),
  findNewTicket: (requestId) => ipcRenderer.invoke('syncro:findNewTicket', { requestId }),
});

// PC Builder: live Target stock for in-shop builds. Each call returns {ok, data|error}.
contextBridge.exposeInMainWorld('pcb', {
  catalog: (args) => ipcRenderer.invoke('pcb:catalog', args),       // { slot, force } -> { items, ts, stale }
  check: (args) => ipcRenderer.invoke('pcb:check', args),           // { codes: [] } -> [{ code, price, stock }]
  image: (args) => ipcRenderer.invoke('pcb:image', args),           // { url } -> data: URI
  basket: (args) => ipcRenderer.invoke('pcb:basket', args),         // { lines: [{code, qty}], ref } -> { ordnum, total }
  getSettings: () => ipcRenderer.invoke('pcb:getSettings'),
  saveSettings: (args) => ipcRenderer.invoke('pcb:saveSettings', args),
  builds: {
    list: () => ipcRenderer.invoke('pcb:builds:list'),                 // -> { saved: [], history: [] }
    save: (b) => ipcRenderer.invoke('pcb:builds:save', b),             // named build -> stored build
    remove: (id) => ipcRenderer.invoke('pcb:builds:delete', { id }),
    record: (b) => ipcRenderer.invoke('pcb:builds:record', b),         // history entry
  },
  handout: (d) => ipcRenderer.invoke('pcb:handout', d),                // customer handout -> PDF saved and opened
});

contextBridge.exposeInMainWorld('ebay', {
  get: () => ipcRenderer.invoke('ebay:get'),
  save: (args) => ipcRenderer.invoke('ebay:save', args),
  test: () => ipcRenderer.invoke('ebay:test'),
});

contextBridge.exposeInMainWorld('target', {
  get: () => ipcRenderer.invoke('target:get'),
  save: (args) => ipcRenderer.invoke('target:save', args),
  test: () => ipcRenderer.invoke('target:test'),
});

// Battery cross-reference (read-only): packs, every number each is sold under, and the laptops each fits.
contextBridge.exposeInMainWorld('batterypacks', {
  get: (args) => ipcRenderer.invoke('batterypacks:get', args),
});

contextBridge.exposeInMainWorld('partsdb', {
  get: () => ipcRenderer.invoke('partsdb:get'),
  sync: () => ipcRenderer.invoke('partsdb:sync'),
  test: () => ipcRenderer.invoke('partsdb:test'),
  pin: (args) => ipcRenderer.invoke('partsdb:pin', args),
  remove: (args) => ipcRenderer.invoke('partsdb:remove', args),
});

contextBridge.exposeInMainWorld('github', {
  get: () => ipcRenderer.invoke('github:get'),
  save: (args) => ipcRenderer.invoke('github:save', args),
});

contextBridge.exposeInMainWorld('emsisoft', {
  get: () => ipcRenderer.invoke('emsisoft:get'),
  save: (payload) => ipcRenderer.invoke('emsisoft:save', payload),
  test: (payload) => ipcRenderer.invoke('emsisoft:test', payload),
  products: () => ipcRenderer.invoke('emsisoft:products'),
  listLicences: (args) => ipcRenderer.invoke('emsisoft:listLicences', args),
  listPolicyTemplates: () => ipcRenderer.invoke('emsisoft:listPolicyTemplates'),
  findWorkspace: (args) => ipcRenderer.invoke('emsisoft:findWorkspace', args),
  getLinks: (args) => ipcRenderer.invoke('emsisoft:getLinks', args),
  deploy: (args) => ipcRenderer.invoke('emsisoft:deploy', args),
  download: (args) => ipcRenderer.invoke('emsisoft:download', args),
  reveal: (args) => ipcRenderer.invoke('emsisoft:reveal', args),
  onDownloadProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('emsisoft:download-progress', handler);
    return () => ipcRenderer.removeListener('emsisoft:download-progress', handler);
  },
});

contextBridge.exposeInMainWorld('agent', {
  get: () => ipcRenderer.invoke('agent:get'),
  forCustomer: (args) => ipcRenderer.invoke('agent:forCustomer', args),
  setLink: (args) => ipcRenderer.invoke('agent:setLink', args),
  install: (args) => ipcRenderer.invoke('agent:install', args),
  download: (args) => ipcRenderer.invoke('agent:download', args),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('agent:progress', handler);
    return () => ipcRenderer.removeListener('agent:progress', handler);
  },
});

contextBridge.exposeInMainWorld('repairs', {
  run: (action) => ipcRenderer.invoke('repairs:run', { action }),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('repairs:progress', handler);
    return () => ipcRenderer.removeListener('repairs:progress', handler);
  },
});

// Restore files: which backup (an id), the account map, the folder labels and two choices.
function restoreArgs(a) {
  const o = a || {};
  return {
    id: String(o.id || ''),
    map: Array.isArray(o.map) ? o.map.map((m) => ({ from: String((m && m.from) || ''), to: String((m && m.to) || '') })) : [],
    items: Array.isArray(o.items) ? o.items.map(String) : [],
    keepOlder: o.keepOlder === true,
    scan: o.scan === true,
  };
}

contextBridge.exposeInMainWorld('backup', {
  map: () => ipcRenderer.invoke('backup:map'),
  image: (args) => ipcRenderer.invoke('backup:image', args),
  mount: (args) => ipcRenderer.invoke('backup:mount', args),
  partition: (args) => ipcRenderer.invoke('backup:partition', args),
  pickImage: () => ipcRenderer.invoke('backup:pickImage'),
  pickSaveWim: (args) => ipcRenderer.invoke('backup:pickSaveWim', args),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  openPath: (p) => ipcRenderer.invoke('backup:openPath', p),
  bootRecovery: () => ipcRenderer.invoke('backup:bootRecovery'),
  // One-click workshop backup to the TrueNAS share.
  navGetTarget: () => ipcRenderer.invoke('backup:navGetTarget'),
  navSaveTarget: (args) => ipcRenderer.invoke('backup:navSaveTarget', args),
  navTest: (args) => ipcRenderer.invoke('backup:navTest', args),
  navFiles: (args) => ipcRenderer.invoke('backup:navFiles', args),
  navFindPrevious: (args) => ipcRenderer.invoke('backup:navFindPrevious', args),
  navImage: (args) => ipcRenderer.invoke('backup:navImage', args),
  // Stored backups on the NAS (ids from main's last list, never paths).
  navListStored: (a) => ipcRenderer.invoke('backup:navListStored', { reason: (a && a.reason === 'startup') ? 'startup' : 'tab' }),
  navNudgeHide: () => ipcRenderer.invoke('backup:navNudgeHide'),
  navStoredFor: (a) => ipcRenderer.invoke('backup:navStoredFor', { ticketNumber: String((a && a.ticketNumber) == null ? '' : a.ticketNumber) }),
  navCount: (a) => ipcRenderer.invoke('backup:navCount', (a && typeof a.id === 'string') ? { id: a.id }
    : { stamp: String((a && a.stamp) || ''), job: { ticketNumber: String((a && a.job && a.job.ticketNumber) || ''), customerName: String((a && a.job && a.job.customerName) || '') } }),
  navDeleteStored: (a) => ipcRenderer.invoke('backup:navDeleteStored', { ids: (a && Array.isArray(a.ids)) ? a.ids.map(String) : [] }),
  navRegisterRemove: (a) => ipcRenderer.invoke('backup:navRegisterRemove', { id: String((a && a.id) || '') }),
  navOpenStored: (a) => ipcRenderer.invoke('backup:navOpenStored', { id: String((a && a.id) || ''), item: (a && typeof a.item === 'string') ? a.item : null }),
  // Restore files from a file backup on the NAS.
  restoreAccounts: () => ipcRenderer.invoke('backup:restoreAccounts'),
  restoreCheck: (a) => ipcRenderer.invoke('backup:restoreCheck', restoreArgs(a)),
  restoreCopy: (a) => ipcRenderer.invoke('backup:restoreCopy', restoreArgs(a)),
  restoreOpenAccount: (a) => ipcRenderer.invoke('backup:restoreOpenAccount', { name: String((a && a.name) || '') }),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('backup:progress', handler);
    return () => ipcRenderer.removeListener('backup:progress', handler);
  },
});

contextBridge.exposeInMainWorld('bios', {
  info: () => ipcRenderer.invoke('bios:info'),
  pickDump: () => ipcRenderer.invoke('bios:pickDump'),
  parse: (path) => ipcRenderer.invoke('bios:parse', { path }),
  analyze: (path) => ipcRenderer.invoke('bios:analyze', { path }),
  diff: (a, b) => ipcRenderer.invoke('bios:diff', { a, b }),
  preflight: (target, candidate) => ipcRenderer.invoke('bios:preflight', { target, candidate }),
  bitlocker: () => ipcRenderer.invoke('bios:bitlocker'),
  saveText: (name, text) => ipcRenderer.invoke('bios:saveText', { name, text }),
  cleanME: (args) => ipcRenderer.invoke('bios:cleanME', args),
  uefiReport: (path) => ipcRenderer.invoke('bios:uefiReport', { path }),
  openUefiTool: (path) => ipcRenderer.invoke('bios:openUefiTool', { path }),
  importFirmware: () => ipcRenderer.invoke('bios:importFirmware'),
  openFirmwareDir: () => ipcRenderer.invoke('bios:openFirmwareDir'),
  extractPackage: () => ipcRenderer.invoke('bios:extractPackage'),
  identityCapture: (note) => ipcRenderer.invoke('bios:identityCapture', { note }),
  identitySave: (card, note) => ipcRenderer.invoke('bios:identitySave', { card, note }),
  identityList: () => ipcRenderer.invoke('bios:identityList'),
  identityDelete: (file) => ipcRenderer.invoke('bios:identityDelete', { file }),
  identityOpenDir: () => ipcRenderer.invoke('bios:identityOpenDir'),
  getXgpro: () => ipcRenderer.invoke('bios:getXgpro'),
  pickXgpro: () => ipcRenderer.invoke('bios:pickXgpro'),
  launchXgpro: () => ipcRenderer.invoke('bios:launchXgpro'),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('bios:progress', handler);
    return () => ipcRenderer.removeListener('bios:progress', handler);
  },
});

contextBridge.exposeInMainWorld('logs', {
  read: () => ipcRenderer.invoke('logs:read'),
  clear: () => ipcRenderer.invoke('logs:clear'),
  openDir: () => ipcRenderer.invoke('logs:openDir'),
});

contextBridge.exposeInMainWorld('m365', {
  feed: () => ipcRenderer.invoke('m365:feed'),
  markSeen: (ids) => ipcRenderer.invoke('m365:markSeen', { ids }),
  roadmap: () => ipcRenderer.invoke('m365:roadmap'),
  getFeedUrl: () => ipcRenderer.invoke('m365:getFeedUrl'),
  setFeedUrl: (url) => ipcRenderer.invoke('m365:setFeedUrl', { url }),
});

contextBridge.exposeInMainWorld('feedback', {
  list: () => ipcRenderer.invoke('feedback:list'),
  add: (item) => ipcRenderer.invoke('feedback:add', item),
  update: (patch) => ipcRenderer.invoke('feedback:update', patch),
  remove: (args) => ipcRenderer.invoke('feedback:remove', args),
  saveAudio: (data) => ipcRenderer.invoke('feedback:saveAudio', { data }),
  playAudio: (path) => ipcRenderer.invoke('feedback:playAudio', { path }),
  openDir: () => ipcRenderer.invoke('feedback:openDir'),
});

contextBridge.exposeInMainWorld('power', {
  focusApp: () => ipcRenderer.invoke('power:focusApp'),
  selectPort: (id) => ipcRenderer.invoke('power:selectPort', { id }),
  cancelPort: () => ipcRenderer.invoke('power:cancelPort'),
  onPorts: (cb) => ipcRenderer.on('power:ports', (_e, list) => cb(list)),
  listSigs: () => ipcRenderer.invoke('power:listSigs'),
  getSig: (id) => ipcRenderer.invoke('power:getSig', { id }),
  saveSig: (sig) => ipcRenderer.invoke('power:saveSig', { sig }),
  deleteSig: (id) => ipcRenderer.invoke('power:deleteSig', { id }),
  openDir: () => ipcRenderer.invoke('power:openDir'),
  exportCsv: (name, rows) => ipcRenderer.invoke('power:exportCsv', { name, rows }),
  importCsv: () => ipcRenderer.invoke('power:importCsv'),
});

contextBridge.exposeInMainWorld('board', {
  openBoardview: (path) => ipcRenderer.invoke('board:openBoardview', { path }),
  openPdf: (path) => ipcRenderer.invoke('board:openPdf', { path }),
  pick: (kind) => ipcRenderer.invoke('board:pick', { kind }),
  importRef: (model) => ipcRenderer.invoke('board:import', { model }),
  importFolder: (model) => ipcRenderer.invoke('board:importFolder', { model }),
  list: () => ipcRenderer.invoke('board:list'),
  openLibDir: () => ipcRenderer.invoke('board:openLibDir'),
});

contextBridge.exposeInMainWorld('diag', {
  authenticity: () => ipcRenderer.invoke('diag:authenticity'),
  events: () => ipcRenderer.invoke('diag:events'),
  memtestResult: () => ipcRenderer.invoke('diag:memtestResult'),
  memtestLaunch: () => ipcRenderer.invoke('diag:memtestLaunch'),
});

contextBridge.exposeInMainWorld('privacy', {
  scan: () => ipcRenderer.invoke('privacy:scan'),
  apply: (args) => ipcRenderer.invoke('privacy:apply', args),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('privacy:progress', handler);
    return () => ipcRenderer.removeListener('privacy:progress', handler);
  },
});

contextBridge.exposeInMainWorld('debloat', {
  list: () => ipcRenderer.invoke('debloat:list'),
  uninstall: (kind, key) => ipcRenderer.invoke('debloat:uninstall', { kind, key }),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('debloat:progress', handler);
    return () => ipcRenderer.removeListener('debloat:progress', handler);
  },
});

contextBridge.exposeInMainWorld('net', {
  info: () => ipcRenderer.invoke('net:info'),
  ping: (target) => ipcRenderer.invoke('net:ping', { target }),
  discover: () => ipcRenderer.invoke('net:discover'),
  setPrivate: () => ipcRenderer.invoke('net:setprivate'),
  speed: () => ipcRenderer.invoke('net:speed'),
  wifi: () => ipcRenderer.invoke('net:wifi'),
  dnsBench: () => ipcRenderer.invoke('net:dnsbench'),
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('net:progress', handler);
    return () => ipcRenderer.removeListener('net:progress', handler);
  },
});

contextBridge.exposeInMainWorld('drivers', {
  getLibrary: () => ipcRenderer.invoke('drivers:getLibrary'),
  setLibrary: (path) => ipcRenderer.invoke('drivers:setLibrary', { path }),
  scan: () => ipcRenderer.invoke('drivers:scan'),
  startupCheck: () => ipcRenderer.invoke('drivers:startupCheck'),
  library: (args) => ipcRenderer.invoke('drivers:library', args),
  wu: (mode) => ipcRenderer.invoke('drivers:wu', { mode }),
  catalogSearch: (query) => ipcRenderer.invoke('drivers:catalogSearch', { query }),
  catalogDownload: (args) => ipcRenderer.invoke('drivers:catalogDownload', args),
  openLibrary: () => ipcRenderer.invoke('drivers:openLibrary'),
  pickFolder: () => ipcRenderer.invoke('drivers:pickFolder'),
  getSdi: () => ipcRenderer.invoke('drivers:getSdi'),
  setSdi: (args) => ipcRenderer.invoke('drivers:setSdi', args),
  pickSdiExe: () => ipcRenderer.invoke('drivers:pickSdiExe'),
  launchSdi: (args) => ipcRenderer.invoke('drivers:launchSdi', args),
  packsList: () => ipcRenderer.invoke('drivers:packsList'),
  packsFetch: (scope) => ipcRenderer.invoke('drivers:packsFetch', { scope }),
  packsDownload: (names) => ipcRenderer.invoke('drivers:packsDownload', { names }),
  packsUpdate: () => ipcRenderer.invoke('drivers:packsUpdate'),
  getPacksAuto: () => ipcRenderer.invoke('drivers:getPacksAuto'),
  setPacksAuto: (auto) => ipcRenderer.invoke('drivers:setPacksAuto', { auto }),
  packsCancel: () => ipcRenderer.invoke('drivers:packsCancel'),
  onAutoDone: (cb) => {
    const handler = (_e, r) => cb(r);
    ipcRenderer.on('drivers:autoDone', handler);
    return () => ipcRenderer.removeListener('drivers:autoDone', handler);
  },
  onProgress: (cb) => {
    const handler = (_e, msg) => cb(msg);
    ipcRenderer.on('drivers:progress', handler);
    return () => ipcRenderer.removeListener('drivers:progress', handler);
  },
});

contextBridge.exposeInMainWorld('bootdrive', {
  list: (fresh) => ipcRenderer.invoke('bootdrive:list', { fresh: !!fresh }),
  pick: () => ipcRenderer.invoke('bootdrive:pick'),
  add: (path) => ipcRenderer.invoke('bootdrive:add', { path }),
  getWindows: () => ipcRenderer.invoke('bootdrive:getWindows'),
  cancel: () => ipcRenderer.invoke('bootdrive:cancel'),
  remove: (file) => ipcRenderer.invoke('bootdrive:remove', { file }),
  sticks: () => ipcRenderer.invoke('bootdrive:sticks'),
  make: (opts) => ipcRenderer.invoke('bootdrive:make', opts),
  toolDownloads: () => ipcRenderer.invoke('bootdrive:toolDownloads'),
  toolPick: () => ipcRenderer.invoke('bootdrive:toolPick'),
  toolAdd: (path) => ipcRenderer.invoke('bootdrive:toolAdd', { path: String(path || '') }),
  toolRemove: (file) => ipcRenderer.invoke('bootdrive:toolRemove', { file: String(file || '') }),
  toolset: (key, app, keys) => ipcRenderer.invoke('bootdrive:toolset', { key: String(key || ''), app: !!app, keys: !!keys }),
  bench: (file, result, edition) => ipcRenderer.invoke('bootdrive:bench', { file, result, edition }),
  downloads: () => ipcRenderer.invoke('bootdrive:downloads'),
  openDir: () => ipcRenderer.invoke('bootdrive:openDir'),
  chooseDir: () => ipcRenderer.invoke('bootdrive:chooseDir'),
  // Storage drivers: get Dell's and HP's WinPE packs (fresh: check for newer ones).
  driversFetch: (fresh) => ipcRenderer.invoke('bootdrive:driversFetch', { fresh: !!fresh }),
  // Your own drivers: choose a folder or zip (kind 'folder'|'zip'), add it, take one out.
  driversPickOwn: (kind) => ipcRenderer.invoke('bootdrive:driversPickOwn', { kind: kind === 'zip' ? 'zip' : 'folder' }),
  driversAddOwn: (path, title) => ipcRenderer.invoke('bootdrive:driversAddOwn', { path: String(path || ''), title: String(title || '').slice(0, 80) }),
  driversRemoveOwn: (id) => ipcRenderer.invoke('bootdrive:driversRemoveOwn', { id: String(id || '') }),
  // Laptop look-up: a typed model, or a token from an earlier result's choice buttons.
  driversLookup: (text, token) => ipcRenderer.invoke('bootdrive:driversLookup', { text: String(text || '').slice(0, 80), token: String(token || '').slice(0, 40) }),
  driversAddFound: (token) => ipcRenderer.invoke('bootdrive:driversAddFound', { token: String(token || '').slice(0, 40) }),
  // Copying the storage drivers: the sticks and folders they can go to, a folder chosen in
  // main's own window, the copy (by stick key, or a folder main handed out), and the
  // running stick's automatic loading.
  driversTargets: () => ipcRenderer.invoke('bootdrive:driversTargets'),
  driversPickFolder: () => ipcRenderer.invoke('bootdrive:driversPickFolder'),
  driversCopy: (to) => ipcRenderer.invoke('bootdrive:driversCopy', to && typeof to.folder === 'string' ? { folder: String(to.folder).slice(0, 400) } : { key: String((to && to.key) || '').slice(0, 40) }),
  driversAutoLoad: (on) => ipcRenderer.invoke('bootdrive:driversAutoLoad', { on: on === true }),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('bootdrive:progress', handler);
    return () => ipcRenderer.removeListener('bootdrive:progress', handler);
  },
});

// Menu sticks (Boot drive tab, TM Rescue heading). The page sends a stick key and the
// "seen" value it was shown, ISO file names from the lists main gave it, ticks and the
// typed phrase; main finds the disk and every path again itself.
const msStr = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
contextBridge.exposeInMainWorld('menuStick', {
  status: () => ipcRenderer.invoke('menustick:status'),
  plan: (o) => ipcRenderer.invoke('menustick:plan', {
    key: msStr(o && o.key, 40), windows: msStr(o && o.windows, 130), rescue: msStr(o && o.rescue, 130),
    app: !!(o && o.app === true), tools: !!(o && o.tools === true), drivers: !!(o && o.drivers === true),
  }),
  make: (o) => ipcRenderer.invoke('menustick:make', {
    key: msStr(o && o.key, 40), seen: msStr(o && o.seen, 40), variant: (o && o.variant) === '2011' ? '2011' : '2023',
    windows: msStr(o && o.windows, 130), rescue: msStr(o && o.rescue, 130),
    app: !!(o && o.app === true), tools: !!(o && o.tools === true), keys: !!(o && o.keys === true), drivers: !!(o && o.drivers === true),
    confirm: msStr(o && o.confirm, 20),
  }),
  cancel: () => ipcRenderer.invoke('menustick:cancel'),
  eject: () => ipcRenderer.invoke('menustick:eject'),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('menustick:progress', handler);
    return () => ipcRenderer.removeListener('menustick:progress', handler);
  },
});

// TM Rescue builder (Boot drive tab, bench PC). The page sends an ISO file name from
// the library, a certificate choice ('both' | '2023' | '2011') or a build name; main
// works out every path and never sends one back.
const rbStr = (v, n) => String(v == null ? '' : v).slice(0, n);
const rbCert = (v) => (['both', '2023', '2011'].includes(String(v)) ? String(v) : 'both');
contextBridge.exposeInMainWorld('rescueBuild', {
  ready: (iso, cert, fresh) => ipcRenderer.invoke('rescueBuild:ready', { iso: rbStr(iso, 160), cert: rbCert(cert), fresh: fresh === true }),
  prepare: (iso, cert) => ipcRenderer.invoke('rescueBuild:prepare', { iso: rbStr(iso, 160), cert: rbCert(cert) }),
  status: () => ipcRenderer.invoke('rescueBuild:status'),
  cancel: () => ipcRenderer.invoke('rescueBuild:cancel'),
  show: () => ipcRenderer.invoke('rescueBuild:show'),
  reset: () => ipcRenderer.invoke('rescueBuild:reset'),
  builds: () => ipcRenderer.invoke('rescueBuild:builds'),
  markPassed: (name) => ipcRenderer.invoke('rescueBuild:markPassed', { name: rbStr(name, 40) }),
  remove: (name, confirm) => ipcRenderer.invoke('rescueBuild:remove', { name: rbStr(name, 40), confirm: rbStr(confirm, 40) }),
  openLog: () => ipcRenderer.invoke('rescueBuild:openLog'),
  logToFeedback: () => ipcRenderer.invoke('rescueBuild:logToFeedback'),
});

// Boot repair: rebuild a customer drive's Windows boot files (bench PC or rescue stick).
// The page only ever sends back a key from the last scan or a plan id, plus Drive
// Health's reading of the same disk as a state and a percentage (never a serial).
const brHealth = (opts) => (opts && opts.health && typeof opts.health === 'object' ? { state: String(opts.health.state || ''), pct: Number(opts.health.pct) } : null);
contextBridge.exposeInMainWorld('bootRepair', {
  scan: () => ipcRenderer.invoke('bootRepair:scan'),
  plan: (key, opts) => ipcRenderer.invoke('bootRepair:plan', { key: String(key || ''), cert: String((opts && opts.cert) || 'auto'), health: brHealth(opts) }),
  run: (planId, opts) => ipcRenderer.invoke('bootRepair:run', { planId: String(planId || ''), fresh: !!(opts && opts.fresh), health: brHealth(opts) }),
  formatEsp: (planId, confirm, opts) => ipcRenderer.invoke('bootRepair:formatEsp', { planId: String(planId || ''), confirm: String(confirm || ''), health: brHealth(opts) }),
  // Check this Windows (bench only; reads only). Answers with a fresh plan id.
  check: (planId, opts) => ipcRenderer.invoke('bootRepair:check', { planId: String(planId || ''), health: brHealth(opts) }),
  cancel: () => ipcRenderer.invoke('bootRepair:cancel'),
  openBackup: () => ipcRenderer.invoke('bootRepair:openBackup'),
  placeConsole: () => ipcRenderer.invoke('bootRepair:placeConsole'),
  loadDrivers: () => ipcRenderer.invoke('bootRepair:loadDrivers'),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('bootRepair:progress', handler);
    return () => ipcRenderer.removeListener('bootRepair:progress', handler);
  },
});

contextBridge.exposeInMainWorld('disktools', {
  cleanupScan: () => ipcRenderer.invoke('cleanup:scan'),
  cleanupClean: (ids) => ipcRenderer.invoke('cleanup:clean', { ids }),
  volumes: () => ipcRenderer.invoke('disktools:volumes'),
  usageScan: (path) => ipcRenderer.invoke('diskusage:scan', { path }),
  usbSpeed: (path, sizeMB) => ipcRenderer.invoke('disktools:usbspeed', { path, sizeMB }),
  usbSpeedCancel: () => ipcRenderer.invoke('disktools:usbspeedCancel'),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('disktools:progress', handler);
    return () => ipcRenderer.removeListener('disktools:progress', handler);
  },
});

// TM Rescue home (TM Toolset inside WinPE). Only ids, slot ids, a ticket number,
// a disk number and the typed phrase are ever sent: main works out every path,
// reads the serial itself and builds the ticket note from the job folder.
const rsStr = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
contextBridge.exposeInMainWorld('rescue', {
  context: () => ipcRenderer.invoke('rescue:context'),
  tools: () => ipcRenderer.invoke('rescue:tools'),
  launch: (slot, job) => ipcRenderer.invoke('rescue:launch', { slot: rsStr(slot, 40), job: rsStr(job, 80) }),
  openJob: (ticket) => ipcRenderer.invoke('rescue:openJob', { ticket: rsStr(ticket, 20) }),
  jobs: () => ipcRenderer.invoke('rescue:jobs'),
  markDone: (id, job) => ipcRenderer.invoke('rescue:markDone', { id: rsStr(id, 80), job: rsStr(job, 20) }),
  openFolder: (id) => ipcRenderer.invoke('rescue:openFolder', { id: rsStr(id, 80) }),
  upload: (id, confirmUnchecked) => ipcRenderer.invoke('rescue:upload', { id: rsStr(id, 80), confirmUnchecked: confirmUnchecked === true }),
  disks: () => ipcRenderer.invoke('rescue:disks'),
  diskAction: (number, key, action, confirm) => ipcRenderer.invoke('rescue:diskAction', { number: Number(number), key: rsStr(key, 64), action: rsStr(action, 20), confirm: rsStr(confirm, 40) }),
  power: (action, confirmed) => ipcRenderer.invoke('rescue:power', { action: rsStr(action, 20), confirmed: confirmed === true }),
});

// Scam recovery (scam:*, scamLib:*, scamCases:*). The page sends only ids, a
// profile key (a SID), dates, the technician's answers and, for the PDF only, a
// customer name. Main resolves every target from the stored scan, and no path,
// subdomain or protect list ever comes back. Fixes are switched off in main in
// this version (scam/release-flags.js), whatever the page asks for.
const scS = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const scArr = (v, max, each) => (Array.isArray(v) ? v.slice(0, max).map((x) => scS(x, each)) : []);
const scBool = (v) => (typeof v === 'boolean' ? v : undefined);
const scAnswers = (a) => (a && typeof a === 'object' && !Array.isArray(a) ? {
  pretendedToBe: scS(a.pretendedToBe, 40), pretendedName: scS(a.pretendedName, 60), channel: scS(a.channel, 40),
  connected: scS(a.connected, 10), lossBand: scS(a.lossBand, 40),
  // One payment_method id, or a list with the main one first.
  paymentMethod: Array.isArray(a.paymentMethod) ? scArr(a.paymentMethod, 8, 40) : scS(a.paymentMethod, 40),
  amountPaid: typeof a.amountPaid === 'number' && Number.isFinite(a.amountPaid) ? a.amountPaid : null,
  // Not answered (null) is not the same as "none of them" ([]) or "no" (false).
  seen: Array.isArray(a.seen) ? scArr(a.seen, 6, 20) : null,
  phoneInvolved: typeof a.phoneInvolved === 'boolean' ? a.phoneInvolved : null,
  workUse: typeof a.workUse === 'boolean' ? a.workUse : (a.workUse === 'employer' || a.workUse === 'own-business' ? a.workUse : null),
} : {});
const scReport = (o) => ({
  jobId: scS(o && o.jobId, 64), answers: scAnswers(o && o.answers), typeId: scS(o && o.typeId, 64),
  afterRestart: !!(o && o.afterRestart === true), largePrint: !!(o && o.largePrint === true),
  safePhraseCards: !(o && o.safePhraseCards === false), customerName: scS(o && o.customerName, 80),
});
// A case record's tags: question id -> one answer id, or a short list of them. Nothing else survives.
const scTags = (t) => {
  const out = {};
  if (!t || typeof t !== 'object' || Array.isArray(t)) return out;
  for (const k of Object.keys(t).slice(0, 16)) {
    const v = t[k];
    if (typeof v === 'string') out[scS(k, 40)] = scS(v, 40);
    else if (Array.isArray(v)) out[scS(k, 40)] = scArr(v, 12, 40);
  }
  return out;
};
const scAct = (r) => {
  const o = { jobId: scS(r && r.jobId, 64), findingId: scS(r && r.findingId, 400), actionId: scS(r && r.actionId, 40) };
  if (r && r.reason != null) o.reason = scS(r.reason, 300);
  return o;
};
contextBridge.exposeInMainWorld('scam', {
  status: () => ipcRenderer.invoke('scam:status'),
  profiles: () => ipcRenderer.invoke('scam:profiles'),
  toolList: () => ipcRenderer.invoke('scam:toolList'),
  matchTool: (text) => ipcRenderer.invoke('scam:matchTool', { text: scS(text, 60) }),
  quickCheck: (o) => ipcRenderer.invoke('scam:quickCheck', { jobId: scS(o && o.jobId, 64), profileKey: scS(o && o.profileKey, 200), toolName: scS(o && o.toolName, 60) }),
  createJob: (o) => ipcRenderer.invoke('scam:createJob', { profileKey: scS(o && o.profileKey, 200), sinceUtc: scS(o && o.sinceUtc, 40), ticketNumber: scS(o && o.ticketNumber, 10) }),
  fullScan: (o) => ipcRenderer.invoke('scam:fullScan', { jobId: scS(o && o.jobId, 64), toolName: scS(o && o.toolName, 60), workPc: scBool(o && o.workPc) }),
  checkAgain: (o) => ipcRenderer.invoke('scam:checkAgain', { jobId: scS(o && o.jobId, 64), toolName: scS(o && o.toolName, 60), workPc: scBool(o && o.workPc) }),
  results: (jobId) => ipcRenderer.invoke('scam:results', { jobId: scS(jobId, 64) }),
  saveAnswers: (o) => ipcRenderer.invoke('scam:saveAnswers', { jobId: scS(o && o.jobId, 64), typeId: scS(o && o.typeId, 64), answers: scAnswers(o && o.answers), connectHow: scS(o && o.connectHow, 10) }),
  listJobs: () => ipcRenderer.invoke('scam:listJobs'),
  closeJob: (jobId) => ipcRenderer.invoke('scam:closeJob', { jobId: scS(jobId, 64) }),
  listActions: (jobId, findingId) => ipcRenderer.invoke('scam:listActions', { jobId: scS(jobId, 64), findingId: scS(findingId, 400) }),
  prepareAction: (r) => ipcRenderer.invoke('scam:prepareAction', scAct(r)),
  runAction: (r) => ipcRenderer.invoke('scam:runAction', scAct(r)),
  putBack: (r) => ipcRenderer.invoke('scam:putBack', Object.assign({ jobId: scS(r && r.jobId, 64), entrySeq: Number(r && r.entrySeq) }, r && r.reason != null ? { reason: scS(r.reason, 300) } : {})),
  markClean: (o) => ipcRenderer.invoke('scam:markClean', { jobId: scS(o && o.jobId, 64), couldNotCheckAccepted: !!(o && o.couldNotCheckAccepted === true), confirmed: !!(o && o.confirmed === true) }),
  reportData: (o) => ipcRenderer.invoke('scam:reportData', scReport(o)),
  reportPdf: (o) => ipcRenderer.invoke('scam:reportPdf', scReport(o)),
  openReport: (jobId) => ipcRenderer.invoke('scam:openReport', { jobId: scS(jobId, 64) }),
  openJobFolder: (jobId) => ipcRenderer.invoke('scam:openJobFolder', { jobId: scS(jobId, 64) }),
  notePreview: (jobId) => ipcRenderer.invoke('scam:notePreview', { jobId: scS(jobId, 64) }),
  sendNote: (jobId) => ipcRenderer.invoke('scam:sendNote', { jobId: scS(jobId, 64) }),
  onProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('scam:progress', handler);
    return () => ipcRenderer.removeListener('scam:progress', handler);
  },
});
contextBridge.exposeInMainWorld('scamLib', {
  meta: () => ipcRenderer.invoke('scamLib:meta'),
  type: (typeId) => ipcRenderer.invoke('scamLib:type', { typeId: scS(typeId, 64) }),
  advice: (typeId) => ipcRenderer.invoke('scamLib:advice', { typeId: scS(typeId, 64) }),
  search: (text) => ipcRenderer.invoke('scamLib:search', { text: scS(text, 80) }),
  caseTags: () => ipcRenderer.invoke('scamLib:caseTags'),
  safePhrase: () => ipcRenderer.invoke('scamLib:safePhrase'),
  topTen: () => ipcRenderer.invoke('scamLib:topTen'),
  contacts: () => ipcRenderer.invoke('scamLib:contacts'),
  printCards: () => ipcRenderer.invoke('scamLib:printCards'),
  printTopTen: () => ipcRenderer.invoke('scamLib:printTopTen'),
  addCase: (o) => ipcRenderer.invoke('scamCases:add', { typeId: scS(o && o.typeId, 64), tags: scTags(o && o.tags), lossBand: scS(o && o.lossBand, 40) }),
  addSuggestion: (text) => ipcRenderer.invoke('scamCases:addSuggestion', { text: scS(text, 400) }),
  caseStats: () => ipcRenderer.invoke('scamCases:stats'),
});

// Ask Claude (ask:*). The page sends the typed question, which pages to add and
// ids main gave it. Main builds, scrubs and keeps the text itself, sends only
// what it showed in the preview, and never hands the key back.
const akS = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const akF = (v, name, max) => akS(v && typeof v === 'object' ? v[name] : v, max);   // the value, or { name: value }
const akText = (v, max) => akS(typeof v === 'number' ? String(v) : v, max);
contextBridge.exposeInMainWorld('askClaude', {
  status: () => ipcRenderer.invoke('ask:status'),
  saveKey: (o) => ipcRenderer.invoke('ask:saveKey', { key: akF(o, 'key', 300) }),
  testKey: () => ipcRenderer.invoke('ask:testKey'),
  removeKey: () => ipcRenderer.invoke('ask:removeKey'),
  setLimit: (o) => ipcRenderer.invoke('ask:setLimit', { limitUsd: Number(o && typeof o === 'object' ? o.limitUsd : o) }),
  // The question is let through one over the limit, so main can say it is too
  // long instead of cutting it short.
  preview: (o) => ipcRenderer.invoke('ask:preview', {
    where: akF(o || {}, 'where', 10), question: akF(o || {}, 'question', 4001), convId: akF(o || {}, 'convId', 40),
    other: { make: akF((o && o.other) || {}, 'make', 80), model: akF((o && o.other) || {}, 'model', 80) },
    // Names only ("events", "crash", "performance"): main reads its own copy of each.
    pages: (o && Array.isArray(o.pages) ? o.pages : []).slice(0, 3).map((p) => akS(p, 16)),
  }),
  send: (o) => ipcRenderer.invoke('ask:send', { previewId: akF(o, 'previewId', 40) }),
  cancel: () => ipcRenderer.invoke('ask:cancel'),
  end: (o) => ipcRenderer.invoke('ask:end', { convId: akF(o, 'convId', 40) }),
  save: (o) => ipcRenderer.invoke('ask:save', { previewId: akF(o || {}, 'previewId', 40), convId: akF(o || {}, 'convId', 40) }),
  listSaved: () => ipcRenderer.invoke('ask:listSaved'),
  openSaved: (o) => ipcRenderer.invoke('ask:openSaved', { id: akF(o, 'id', 40) }),
  deleteSaved: (o) => ipcRenderer.invoke('ask:deleteSaved', { id: akF(o, 'id', 40) }),
  note: (o) => ipcRenderer.invoke('ask:note', { convId: akF(o || {}, 'convId', 40), whatFixed: akF(o || {}, 'whatFixed', 1000), ticketId: akText(o && o.ticketId, 20) }),
});

// Low-spec PC (lowspec:*). The page sends a choice of ids from the list main
// made for this PC, a few booleans and one undo-record id main gave it. Main
// takes every reading, holds every registry place, and restarts the PC itself.
contextBridge.exposeInMainWorld('lowSpec', {
  status: (o) => ipcRenderer.invoke('lowspec:status', o && o.fresh === true ? { fresh: true } : undefined),
  startReading: (which) => ipcRenderer.invoke('lowspec:startReading', { which: which === 'after' ? 'after' : 'before' }),
  stopReading: () => ipcRenderer.invoke('lowspec:stopReading'),
  list: () => ipcRenderer.invoke('lowspec:list'),
  apply: (o) => ipcRenderer.invoke('lowspec:apply', {
    ids: Array.isArray(o && o.ids) ? o.ids.filter((i) => typeof i === 'string').slice(0, 64) : [],
    restorePoint: !!(o && o.restorePoint === true),
  }),
  putBack: (recordId) => ipcRenderer.invoke('lowspec:putBack', { recordId: typeof recordId === 'string' ? recordId.slice(0, 40) : '' }),
  restartNow: () => ipcRenderer.invoke('lowspec:restartNow'),
  finishWithoutFigures: () => ipcRenderer.invoke('lowspec:finish', { withoutFigures: true }),
  setReport: (o) => ipcRenderer.invoke('lowspec:setReport', { leaveOut: !!(o && o.leaveOut === true) }),
  result: () => ipcRenderer.invoke('lowspec:result'),
  onEvent: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('lowspec:event', handler);
    return () => ipcRenderer.removeListener('lowspec:event', handler);
  },
});

// PC monitor in the header (monitor:*). The page sends two booleans and nothing
// else: main takes every reading, starts Task Manager itself from System32, and
// keeps process ids, paths and its copy for Ask Claude to itself.
contextBridge.exposeInMainWorld('pcMonitor', {
  getState: () => ipcRenderer.invoke('monitor:getState'),
  setEnabled: (on) => ipcRenderer.invoke('monitor:setEnabled', { enabled: on === true }),
  setPanel: (open) => ipcRenderer.invoke('monitor:setPanel', { open: open === true }),
  openTaskManager: () => ipcRenderer.invoke('monitor:openTaskManager'),
  onSample: (cb) => {
    const handler = (_e, sample) => cb(sample);
    ipcRenderer.on('monitor:sample', handler);
    return () => ipcRenderer.removeListener('monitor:sample', handler);
  },
});
