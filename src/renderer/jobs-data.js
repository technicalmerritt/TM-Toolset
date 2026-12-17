'use strict';

// Guided jobs: the eight jobs and the steps each one is made of.
//
// A step only POINTS at a tool that already exists (a tab, a sub-tab, or a
// Windows settings page from the fixed list in main/actions.js). It never runs
// anything. `auto` names the signal a tool sends when its work is finished
// (see TMJobs.signal in jobs-ui.js); steps without one are ticked by hand.
//
// `when` leaves a step out unless an answer at the top of the list matches:
//   laptop   - the PC has a battery
//   managed  - the customer is a managed (contract) client
//   data     - the customer's own files are on this PC
//   move     - the customer's files are coming from another PC (New PC)
//   dest     - set by "Carry on the data job here": this is the new PC the
//              files are going to (never a question on screen)
// `preset` is passed to the tool when it is opened from the job, so it can
// pre-tick its safe choices (Debloat and Privacy on a new PC only).
(function () {
  const STEPS = {
    ticket: { title: 'Pick the ticket', why: 'So everything is recorded against the right customer.', go: { focus: 'ticket' }, open: 'Choose ticket', live: 'ticket' },
    intake: { title: 'Intake checklist', why: 'Condition, accessories, passwords and whether their files matter.', go: { tab: 'checklist', sub: ['data-cksub', 'intake'] }, auto: 'intake' },
    asset: { title: 'Save this PC to Syncro', why: 'Adds make, model, serial and specification as an asset.', go: { tab: 'information' }, auto: 'asset' },
    spec: { title: 'Check the specification', why: 'Is the processor, memory and storage what was ordered?', go: { tab: 'information' } },
    updates: { title: 'Windows updates', why: 'Install everything waiting, then restart.', go: { token: 'windows-update' }, open: 'Open Windows Update' },
    debloat: { title: 'Remove bloatware', why: 'Trial software and adverts the maker pre-installed.', go: { tab: 'debloat' }, auto: 'debloat' },
    debloatask: { title: 'Remove unwanted programs', why: 'Only what the customer agrees they do not use.', go: { tab: 'debloat' }, auto: 'debloat' },
    privacy: { title: 'Privacy settings', why: 'Turn off advertising ID, tracking and suggested apps.', go: { tab: 'privacy' }, auto: 'privacy' },
    startup: { title: 'Startup items', why: 'Stop things that slow down every start.', go: { tab: 'startup' }, auto: 'startup' },
    drivers: { title: 'Drivers', why: 'Nothing missing or broken in Device Manager.', go: { tab: 'devices' }, auto: 'devices' },
    agent: { title: 'Install the Syncro agent', why: 'Checked against the customer on the ticket.', go: { click: '#ticketAgent', needs: 'ticket' }, open: 'Install agent', auto: 'agent', when: 'managed' },
    emsisoft: { title: 'Install Emsisoft', why: 'Antivirus for this customer. Ticked when the Issue scan finds Emsisoft running and up to date.', go: { click: '#ticketDeployEms', needs: 'ticket' }, open: 'Deploy Emsisoft', auto: 'emsisoft', when: 'managed' },
    av: { title: 'Antivirus working', why: 'Emsisoft or Microsoft Defender switched on and up to date. Ticked by the Issue scan.', go: { tab: 'scanner' }, auto: 'av' },
    drives: { title: 'Drive health', why: 'Wear, errors and temperature of every drive.', go: { tab: 'drives' }, auto: 'drives' },
    battery: { title: 'Battery health', why: 'Capacity left, and any swelling: a lifting trackpad, a bulging case or a gap at the seams.', go: { tab: 'battery' }, auto: 'battery', when: 'laptop' },
    scan: { title: 'Issue scan', why: 'Security, stability, storage and maintenance problems in one pass.', go: { tab: 'scanner' }, auto: 'scan' },
    quick: { title: 'Quick checks', why: 'Drives, battery, crashes, devices and network at a glance.', go: { tab: 'overview' }, auto: 'overview' },
    symptom: { title: 'Recent problems', why: 'What Windows logged in the last 7 days: shutdowns, disk and hardware errors, app crashes. Compare it with what the customer reported.', go: { tab: 'diagnose', sub: ['data-dgsub', 'events'] } },
    crash: { title: 'Crash history', why: 'Blue screens and sudden restarts, in plain English.', go: { tab: 'crash' }, auto: 'crash' },
    thermals: { title: 'Temperatures', why: 'Overheating, blocked vents or a failing fan.', go: { tab: 'thermal' } },
    backup: { title: 'Back up first', why: 'Copy their files before any risky work.', go: { tab: 'backup', sub: ['data-bsub', 'nas'] }, auto: 'backup', when: 'data' },
    copy: { title: 'Back up or clone', why: 'Copy their files, or the whole drive.', go: { tab: 'backup' }, auto: 'backup' },
    verify: { title: 'Check the copy opens', why: 'Open the backup and look for their files.', go: { tab: 'backup', sub: ['data-bsub', 'mount'] } },
    restore: { title: 'Restore files from the NAS backup', why: 'Choose the accounts and folders, copy them back and check the count against the backup.', go: { tab: 'backup', sub: ['data-bsub', 'restorefiles'] }, open: 'Open Restore files', auto: 'restore' },
    // Ticked by the app right after a complete file backup, when the folders on
    // the NAS hold every file the manifest lists. No tool to open.
    bkcheck: { title: 'Check the backup is all there', why: 'Compares the folders on the NAS with the backup’s manifest. Done by the app when a file backup finishes.', go: null, auto: 'bkcheck' },
    filesopen: { title: 'Check their files open', why: 'Open a few documents and photos, and their mail in Outlook.', go: null },
    quote: { title: 'Quote parts and labour', why: 'Price the parts and send the estimate to Syncro.', go: { tab: 'parts' }, auto: 'quote' },
    fix: { title: 'Do the repair', why: 'Tick this when the fault is fixed and tested. DISM, SFC and Check Disk results show here.', go: { tab: 'repairs' }, open: 'Open Repairs', auto: 'repair' },
    cleanup: { title: 'Clean up junk files', why: 'Free space taken by temporary files.', go: { tab: 'disktools', sub: ['data-sub', 'cleanup'] }, auto: 'cleanup' },
    backups: { title: 'Check their backups ran', why: 'Ask to see the last backup, or check their backup software.', go: null },
    qc: { title: 'Final checks', why: 'Sound, Wi-Fi, USB ports, keyboard, cleaned.', go: { tab: 'checklist', sub: ['data-cksub', 'qc'] }, auto: 'qc' },
    report: { title: 'Customer report', why: 'A summary of the work to print, save as a PDF or send to the ticket.', go: { tab: 'report' }, auto: 'report' },
    power: { title: 'Power and picture guide', why: 'Step-by-step for a PC that will not start.', go: { tab: 'diagnose', sub: ['data-dgsub', 'post'] } },
    boottools: { title: 'Boot tools', why: 'Memory test and rescue systems from a boot stick.', go: { tab: 'bootdrive' } },
    firmware: { title: 'Firmware', why: 'BIOS version, corruption and recovery.', go: { tab: 'bios' } },
    board: { title: 'Board-level help', why: 'No-power playbook, short finding and schematics.', go: { tab: 'board' } },
    auth: { title: 'Component authenticity', why: 'Is the memory and hardware what it claims to be?', go: { tab: 'diagnose', sub: ['data-dgsub', 'auth'] } },
    capacity: { title: 'Fake-capacity test', why: 'For USB sticks, SD cards and drives of unknown origin.', go: { tab: 'drives' }, optional: true },
    gpu: { title: 'Graphics card check', why: 'Model, memory and signs of a re-flashed or mining card.', go: { tab: 'gpu' } },
    activation: { title: 'Windows activation', why: 'Is Windows genuine and activated?', go: { tab: 'information' } },
    // Hands-on checks. No tool does these, so they have no `go` and are ticked by hand.
    unbox: { title: 'Check it arrived undamaged', why: 'Case, screen and ports, and that the charger and everything else is in the box.', go: null },
    lookover: { title: 'Look it over', why: 'Case, hinges, screen, keyboard, ports and charger cable. Note any damage before you start.', go: null },
    inside: { title: 'Look inside', why: 'Loose or damaged cables, burnt or swollen parts, liquid marks, corrosion and heavy dust.', go: null },
    dust: { title: 'Clean out the dust', why: 'Vents, fans and heatsink. Hold each fan still while you blow it out.', go: null },
    fans: { title: 'Check the fans', why: 'Each fan spins freely with no grinding or rattle, and speeds up under load.', go: null },
    paste: { title: 'Renew the thermal paste', why: 'If it still runs hot after cleaning: new paste, and new pads on a laptop.', go: null, optional: true },
    charger: { title: 'Check the charger', why: 'Right wattage, cable not frayed or kinked, plug firm in its socket, and it charges.', go: null, when: 'laptop' },
    screenkeys: { title: 'Screen, keyboard and trackpad', why: 'Dead pixels, marks and backlight bleed. Try every key and the trackpad buttons.', go: null },
    drivenoise: { title: 'Listen to the drive', why: 'Clicking, grinding or repeated spin-ups: stop and clone it first, as more use can finish it off.', go: null },
    basics: { title: 'Check the simple things', why: 'Power lead and socket, the switch on the power supply, the charger light, the monitor cable and its input.', go: null },
    drain: { title: 'Drain the power', why: 'Unplug it and take the battery out if it comes out. Hold the power button for 30 seconds, then try again.', go: null },
    reseat: { title: 'Reseat memory and cables', why: 'Memory, graphics card, drives and power cables. Try one memory stick at a time.', go: null },
    cables: { title: 'Cables and power', why: 'Damaged or strained cables, overloaded extension leads, and that the surge protector or UPS works.', go: null },
    // Parts fitted. Ticked by hand; the customer report then shows a new part
    // instead of comparing the old part's health with the new one's.
    newdrive: { title: 'Fit a new drive', why: 'Tick this if you replaced the drive. The report then shows a new drive instead of comparing health.', go: null, optional: true },
    newbattery: { title: 'Fit a new battery', why: 'Tick this if you replaced the battery. The report then shows a new battery.', go: null, optional: true, when: 'laptop' },
  };

  // group title, then step ids
  const JOBS = [
    {
      id: 'newpc', name: 'New PC setup', blurb: 'Out of the box to ready for the customer.', mins: 45, ico: 'newpc',
      asks: ['managed', 'move'],
      groups: [
        ['Record it', ['ticket', 'unbox', 'asset', 'spec']],
        ['Clean it up', ['updates', { id: 'debloat', preset: 'newpc' }, { id: 'privacy', preset: 'newpc' }, 'startup', 'drivers']],
        ['Protect it', ['agent', 'emsisoft', 'av', 'drives', 'battery', 'scan']],
        ['Move their files', [{ id: 'restore', when: 'move' }, { id: 'filesopen', when: 'move' }]],
        ['Hand it over', ['qc', 'report']],
      ],
    },
    {
      id: 'repair', name: 'Repair', blurb: 'In with a fault: find it, quote it, fix it, check it.', ico: 'repair',
      asks: ['data'],
      groups: [
        ['Book it in', ['ticket', 'intake', 'backup']],
        ['Find the fault', ['scan', 'symptom', 'crash', 'drives', 'battery', 'inside']],
        ['Quote and fix', ['quote', 'fix', 'newdrive', 'newbattery']],
        ['Hand it over', ['av', 'qc', 'report']],
      ],
    },
    {
      id: 'tuneup', name: 'Tune-up', blurb: 'Slow or cluttered PC that otherwise works.', mins: 45, ico: 'tune',
      asks: [],
      groups: [
        ['Look first', ['ticket', 'lookover', 'scan', 'drives', 'battery']],
        ['Clean it inside', ['dust', 'fans', 'thermals', 'paste']],
        ['Speed it up', ['cleanup', 'startup', 'debloatask', 'updates', 'drivers', 'newdrive']],
        ['Hand it over', ['av', 'qc', 'report']],
      ],
    },
    {
      id: 'health', name: 'Health check', blurb: 'Quick once-over with a report for the customer.', mins: 15, ico: 'health',
      asks: [],
      groups: [
        ['Look', ['ticket', 'lookover', 'quick', 'scan', 'drives', 'battery', 'fans']],
        ['Hand it over', ['report']],
      ],
    },
    {
      id: 'visit', name: 'Maintenance visit', blurb: 'Regular check for a managed client.', mins: 30, ico: 'visit',
      asks: [], fixed: { managed: true },
      groups: [
        ['Look', ['ticket', 'lookover', 'scan', 'updates', 'drives', 'battery']],
        ['Clean it', ['dust', 'fans']],
        ['Protection', ['agent', 'emsisoft', 'av', 'backups', 'cables']],
        ['Record it', ['report']],
      ],
    },
    {
      id: 'data', name: 'Back up or move data', blurb: 'Save their files, or move them to a new PC.', ico: 'data',
      asks: [], fixed: { data: true },
      groups: [
        ['Before you copy', ['ticket', 'drivenoise', 'drives']],
        ['Copy', ['copy', 'bkcheck']],
        ['New PC', ['restore', 'filesopen']],
        ['Hand it over', ['qc', 'report']],
      ],
      // Carried on to the new PC (answer `dest`): the old PC's steps come first.
      destGroups: [
        ['On the old PC', [{ id: 'copy', title: 'Back up the files' }, 'bkcheck']],
        ['On this PC', ['ticket', 'restore', 'filesopen']],
        ['Finish', ['qc', 'report']],
      ],
    },
    {
      id: 'dead', name: 'Won’t start', blurb: 'No power, no picture or won’t boot.', ico: 'dead',
      asks: [],
      groups: [
        ['Simple things first', ['ticket', 'basics', 'drain', 'charger']],
        ['Work through it', ['power', 'reseat', 'inside', 'boottools', 'drives', 'firmware', 'board']],
        ['Hand it over', ['report']],
      ],
    },
    {
      id: 'used', name: 'Second-hand check', blurb: 'Is it what it claims to be? Ready to sell?', mins: 35, ico: 'used',
      asks: [],
      groups: [
        ['Is it genuine?', ['auth', 'gpu', 'activation', 'capacity']],
        ['What condition is it in?', ['lookover', 'screenkeys', 'charger', 'inside', 'fans', 'drives', 'battery', 'scan']],
        ['Hand it over', ['dust', 'qc', 'report']],
      ],
    },
  ];

  // The three questions. `auto` ones are answered by the app when it can.
  const ASKS = {
    laptop: { label: 'Type', yes: 'Laptop', no: 'Desktop' },
    managed: { label: 'Managed client', yes: 'Yes', no: 'No' },
    data: { label: 'Customer’s files on it', yes: 'Yes', no: 'No' },
    move: { label: 'Their files are coming from another PC', yes: 'Yes', no: 'No' },
  };

  // Line icons (24x24, stroke only) for the job cards.
  const ICONS = {
    newpc: '<rect x="2" y="4" width="20" height="13" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/><path d="M12 7.5v6M9 10.5h6"/>',
    repair: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-2.4z"/>',
    tune: '<circle cx="12" cy="13" r="8"/><path d="M12 13l4-4"/><line x1="12" y1="2" x2="12" y2="5"/>',
    health: '<path d="M22 12h-4l-3 8-6-16-3 8H2"/>',
    visit: '<rect x="3" y="4" width="18" height="17" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/><polyline points="9 15 11 17 15 13"/>',
    data: '<rect x="2" y="5" width="8" height="14" rx="1.5"/><rect x="14" y="5" width="8" height="14" rx="1.5"/><path d="M10 12h4M12.5 10l1.5 2-1.5 2"/>',
    dead: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
    used: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.6" y2="16.6"/><polyline points="8 11 10.3 13.3 14 9.5"/>',
  };

  // Resolve a job into its ordered, filtered step list for a set of answers.
  // answers: { laptop: true|false|undefined, managed: bool, data: bool, move: bool, dest: bool }
  // A group item is a step id, or { id, preset?, title?, why?, when? } when a
  // job gives a step its own wording or condition (app text, never saved).
  function plan(jobId, answers) {
    const job = JOBS.find((j) => j.id === jobId);
    if (!job) return null;
    const a = Object.assign({}, answers || {}, job.fixed || {});
    const groups = [];
    const source = (a.dest === true && job.destGroups) ? job.destGroups : job.groups;
    for (const [title, items] of source) {
      const steps = [];
      for (const it of items) {
        const id = typeof it === 'string' ? it : it.id;
        const def = STEPS[id];
        if (!def) continue;
        const own = typeof it === 'string' ? {} : it;
        const when = own.when || def.when;
        // A step with a condition is left out only on a definite "no". If the
        // app could not tell (laptop unknown), keep it so nothing is missed.
        if (when && a[when] === false) continue;
        const step = Object.assign({ id }, def);
        if (own.preset) step.preset = own.preset;
        if (own.title) step.title = own.title;
        if (own.why) step.why = own.why;
        if (when) step.when = when;
        steps.push(step);
      }
      if (steps.length) groups.push({ title, steps });
    }
    return { job, groups, steps: groups.reduce((all, g) => all.concat(g.steps), []), answers: a };
  }

  // Every condition a job's steps can depend on (for the questions shown).
  function whensOf(job) {
    const out = new Set();
    for (const list of [job.groups, job.destGroups || []]) {
      for (const g of list) for (const it of g[1]) {
        const w = (typeof it !== 'string' && it.when) || (STEPS[typeof it === 'string' ? it : it.id] || {}).when;
        if (w) out.add(w);
      }
    }
    return out;
  }

  function stepCount(job) { return job.groups.reduce((n, g) => n + g[1].length, 0); }

  // Result text beside a step ("3 problems found"). The stick only keeps a
  // note when every word is a small number or one of these, so a name or a
  // serial can never be saved by mistake. main/jobs-store.js has the same list
  // and the same rule; keep them in step when a tool gains a new result.
  const NOTE_WORDS = new Set(('all applied as at backup bloat check checks clean cleaned clear could crash crashes device disabled drive drivers estimate event events ' +
    'failed finished flagged found freed gb health install installed item items links look made major mb no not nothing of off ok on private problem problems ' +
    'readable ready record removed report run saved sent startup switched syncro ticked to wear worst yet ' +
    'active antivirus chkdsk date defender dism emsisoft fix needs out repaired restart sfc up ' +
    'complete file files folder folders runs match matches restored there').split(' '));
  // A small number, or a count with thousands commas ("48,213").
  const NOTE_NUM = /^(\d{1,4}(\.\d)?%?|\d{1,3}(,\d{3}){1,2})$/;
  function cleanNote(v) {
    const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!t || t.length > 48) return '';
    for (const raw of t.split(' ')) {
      const w = raw.replace(/,$/, '');
      if (!w || !(NOTE_NUM.test(w) || NOTE_WORDS.has(w.toLowerCase()))) return '';
    }
    return t;
  }

  window.TMJobsData = { STEPS, JOBS, ASKS, ICONS, plan, stepCount, whensOf, cleanNote, NOTE_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.TMJobsData;
})();
