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
// `only` is the other way round: the step is listed only on a definite "yes".
//   lowspec  - the low-spec steps are in this job: added by the app on a PC
//              that is low-spec, or by the technician (the chip at the top)
// `unless` leaves a step out on a definite "yes" to that answer.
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
    thermals: { title: 'Temperatures', why: 'Load test before and after the clean-out.', go: { tab: 'thermal' }, auto: 'thermals' },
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
    // Group C (0.87): virus clean-up, Windows reinstall, part swap, custom build.
    malware: { title: 'Malware scan', why: 'Malwarebytes, then a second opinion (ESET Online Scanner or Kaspersky Virus Removal Tool) from the Tools tab. Quarantine what they find. Tick by hand.', go: { tab: 'tools' }, open: 'Open Tools' },
    browser: { title: 'Clean up the browsers', why: 'Extensions, home page, search engine and website notifications, in every browser they use. Tick by hand.', go: null },
    winrepair: { title: 'Repair Windows files', why: 'DISM and SFC put back Windows files the infection changed.', go: { tab: 'repairs' }, open: 'Open Repairs', auto: 'repair' },
    // A second Issue scan: ticked by a scan that runs after the first scan is
    // done and at least one step in the group before this one is closed.
    rescan: { title: 'Issue scan again, and compare', why: 'Shows what the first scan found next to what is left now.', go: { tab: 'scanner' }, auto: 'scan', rescan: true },
    malware2: { title: 'Malware scan again', why: 'Run the same scanners. Both should now find nothing.', go: { tab: 'tools' }, open: 'Open Tools' },
    passwords: { title: 'Password advice', why: 'Tell them to change their email and banking passwords from a clean device, and turn on two-step sign-in. Tick when you have told them.', go: null },
    // 0.86.0 made the customer report the one way to post to the ticket: its
    // Send to Syncro posts the technician copy and the customer's summary. Like
    // the report, this is done after Finish, so it is not counted as a step left to do.
    summary: { title: 'Post the summary to the ticket', why: 'After Finish, the customer report’s Send to Syncro posts your copy to the ticket as a private note and the customer’s summary as a public comment.', go: { tab: 'report' }, open: 'Open report', auto: 'posted', afterFinish: true },
    bootstick: { title: 'Make a Windows install stick', why: 'On the Boot drive tab. Note the Windows edition first, so the right one goes back on.', go: { tab: 'bootdrive' } },
    // Held until the customer's files are saved and the copy opens (see `lock`).
    install: { title: 'Install Windows', why: 'Wipe and install Windows from the stick. Tick by hand. When the app opens on the new Windows with the same ticket, it offers to carry on this job.', go: null, lock: ['backup', 'verify'] },
    assetrefresh: { title: 'Update the Syncro asset', why: 'So the asset describes the PC as it goes back: new Windows, same hardware.', go: { tab: 'information' }, open: 'Open Information', auto: 'asset' },
    partrec: { title: 'Record the part fitted', why: 'Pick it from the lines on the ticket. Only the kind of part is kept on the USB stick.', go: null, open: 'Choose the part', auto: 'partrec', action: 'partrec', needsTicket: true },
    retest: { title: 'Re-test the new part', why: 'Opens the test for the kind of part: Drive health for storage, Memory test for memory, Battery for a battery, Temperatures for a fan.', go: null, action: 'retest', autoKind: true },
    assetupd: { title: 'Update the Syncro asset', why: 'So Syncro lists the new part, not the old one.', go: null, action: 'assetupd', auto: 'asset', needsTicket: true },
    buildcheck: { title: 'Check it against the saved build', why: 'The table on the Information tab. Ticked when every part matches or has been checked by eye.', go: { tab: 'information' }, auto: 'buildcheck' },
    bios: { title: 'BIOS version and settings', why: 'Information shows the BIOS version and date. Update to the latest for this board, and check the boot order.', go: { tab: 'information' } },
    xmp: { title: 'Memory speed (XMP or EXPO)', why: 'Ticked when the memory runs at the speed the kit is sold at.', go: null, auto: 'xmp' },
    burnin: { title: 'Burn-in', why: '30 minutes under full load with OCCT (Tools tab), plus the short stress run on the Graphics tab. No crashes or restarts. Tick by hand.', go: { tab: 'tools' }, open: 'Open Tools' },
    loadtemps: { title: 'Temperatures under load', why: 'Read them during the burn-in. The board’s readings are approximate; the graphics card’s are exact on NVIDIA cards.', go: { tab: 'thermal' }, auto: 'loadtemp' },
    memtest: { title: 'Memory test', why: 'Windows Memory Diagnostic from Diagnose. Ticked when its result says no errors.', go: { tab: 'diagnose', sub: ['data-dgsub', 'mem'] }, auto: 'memtest' },
    // Low-spec PC (0.97): two idle readings and the changes between them. All
    // three open the Low-spec PC tab. They are ticked from where that tab's own
    // run has got to (`lowspec`, see lowSpecSync in jobs-ui.js), which is kept
    // on the stick, so the ticks come back after the restarts.
    'lowspec-before': { title: 'Idle reading, before', why: 'What it uses with nothing open, before any change. About 15 minutes: restart, 10 to settle, 3 to read. Hands off.', go: { tab: 'lowspec' }, lowspec: 'before' },
    'lowspec-changes': { title: 'Low-spec changes', why: 'Switch off what this PC can do without. You choose each one, and every change can be put back.', go: { tab: 'lowspec' }, lowspec: 'changes' },
    'lowspec-after': { title: 'Restart and read again', why: 'The same idle reading after a restart, so the report shows before and after. About 15 minutes, hands off.', go: { tab: 'lowspec' }, lowspec: 'after' },
  };

  // Every job ends the same way. Health check has no final checks (decision 24).
  const HAND_OVER = ['Hand it over', ['qc', 'report', 'summary']];

  // Low-spec PC. Tune-up, New PC setup and Maintenance visit take the three
  // steps when the answer `lowspec` is yes: the before reading early, the
  // changes and the after reading last, so the figures cover the whole job.
  // "Low-spec changes" has the same start-up switches as "Startup items", plus
  // the undo record, so that step is not listed beside it. Health check and
  // Second-hand check (`findingJobs`) only say what was found.
  const LOWSPEC = { jobs: ['tuneup', 'newpc', 'visit'], findingJobs: ['health', 'used'], steps: ['lowspec-before', 'lowspec-changes', 'lowspec-after'], addKey: 'tuneup:lowspec', tag: 'Low-spec PC', extraMins: 30 };
  const LS_BEFORE = { id: 'lowspec-before', only: 'lowspec', tag: LOWSPEC.tag, tagKind: 'new' };
  const LIGHTEN = ['Lighten the load', [{ id: 'lowspec-changes', only: 'lowspec' }, { id: 'lowspec-after', only: 'lowspec' }], { tag: LOWSPEC.tag }];
  const STARTUP = { id: 'startup', unless: 'lowspec' };

  // Groups "Add steps from another job…" can add to a job (stored on the stick
  // by key only). Steps already in the job are not added twice.
  const ADD_GROUPS = {
    'repair:fix': { title: 'Quote and fix', label: 'Carry on: quote and repair', items: ['quote', 'fix'] },
    'tuneup:inside': { title: 'Clean it inside', label: 'Tune-up: Clean it inside', items: ['dust', 'fans', 'thermals', 'paste'] },
    'repair:swap': { title: 'Part being swapped', label: 'Repair: Part being swapped', items: [{ id: 'copy', title: 'Back up or clone', why: 'Copy their files, or the whole drive, before the old part comes out.' }, 'partrec', 'retest', 'assetupd'] },
    'data:copy': { title: 'Copy', label: 'Back up or move data: Copy', items: ['copy', 'verify'] },
    'reinstall:install': { title: 'Reinstall', label: 'Windows reinstall: Reinstall', items: ['bootstick', 'install'] },
    // The low-spec steps, for the jobs that do not add them by themselves.
    'tuneup:lowspec': { title: 'Lighten the load', label: 'Tune-up: Lighten the load', items: LOWSPEC.steps.slice() },
  };
  // What "Add steps from another job…" offers, in this order.
  const ADD_OFFER = ['tuneup:inside', 'tuneup:lowspec', 'repair:swap', 'data:copy', 'reinstall:install'];

  // Kinds of part for "Which part did you fit?". Only the kind is kept.
  const PART_KINDS = [
    { id: 'storage', label: 'Storage' }, { id: 'memory', label: 'Memory' }, { id: 'battery', label: 'Battery' }, { id: 'fan', label: 'Fan' },
    { id: 'screen', label: 'Screen' }, { id: 'keyboard', label: 'Keyboard' }, { id: 'motherboard', label: 'Motherboard' },
    { id: 'graphics', label: 'Graphics' }, { id: 'power', label: 'Power supply' }, { id: 'other', label: 'Other' },
  ];
  // Guess the kind from a ticket line's name. '' = no guess; 'labour' = not a part.
  function guessKind(name) {
    const n = String(name || '').toLowerCase();
    if (!n) return '';
    if (/\b(ssd|hdd|nvme|m\.2|sata|hard (disk|drive)|solid state|\d+\s?tb|\d{3,4}\s?gb ssd)\b/.test(n) && !/\b(fitting|labour|labor|install(ation)?|clone|cloning|transfer)\b/.test(n)) return 'storage';
    if (/\b(labour|labor|fitting|fit|installation|diagnos\w*|call[ -]?out|service charge|hour|hours|data transfer|clone|cloning|setup|set up)\b/.test(n)) return 'labour';
    if (/\b(ddr[2-5]|so-?dimm|dimm|ram|memory)\b/.test(n)) return 'memory';
    if (/\b(battery|batt|cell)\b/.test(n)) return 'battery';
    if (/\b(fan|cooler|heatsink)\b/.test(n)) return 'fan';
    if (/\b(screen|lcd|panel|display|digiti[sz]er)\b/.test(n)) return 'screen';
    if (/\b(keyboard|keycap|palmrest|palm rest)\b/.test(n)) return 'keyboard';
    if (/\b(motherboard|mainboard|logic board|system board)\b/.test(n)) return 'motherboard';
    if (/\b(gpu|graphics|geforce|radeon|rtx|gtx)\b/.test(n)) return 'graphics';
    if (/\b(psu|power supply|charger|adapter|dc jack|power jack)\b/.test(n)) return 'power';
    return '';
  }
  // The test that re-checks each kind of part, and the signal that ticks it.
  const RETEST = {
    storage: { go: { tab: 'drives' }, why: 'Drive health, for the new storage.', signal: 'drives' },
    memory: { go: { tab: 'diagnose', sub: ['data-dgsub', 'mem'] }, why: 'Memory test, for the new memory.', signal: 'memtest' },
    battery: { go: { tab: 'battery' }, why: 'Battery health, for the new battery.', signal: 'battery' },
    fan: { go: { tab: 'thermal' }, why: 'Temperatures, for the new fan.', signal: '' },
  };

  // group title, then step ids
  const JOBS = [
    {
      id: 'newpc', name: 'New PC setup', blurb: 'Out of the box, or a custom build, to ready for the customer.', mins: 45, ico: 'newpc',
      asks: ['managed', 'build', 'move'],
      groups: [
        ['Record it', ['ticket', 'unbox', 'asset', 'spec', LS_BEFORE]],
        ['Check and test the build', [{ id: 'buildcheck', when: 'build' }, { id: 'bios', when: 'build' }, { id: 'xmp', when: 'build' }, { id: 'burnin', when: 'build' }, { id: 'loadtemps', when: 'build' }, { id: 'memtest', when: 'build' }], { tag: 'Custom build' }],
        ['Clean it up', ['updates', { id: 'debloat', preset: 'newpc' }, { id: 'privacy', preset: 'newpc' }, STARTUP, 'drivers']],
        ['Protect it', ['agent', 'emsisoft', 'av', 'drives', 'battery', 'scan']],
        ['Move their files', [{ id: 'restore', when: 'move' }, { id: 'filesopen', when: 'move' }]],
        LIGHTEN,
        HAND_OVER,
      ],
    },
    {
      id: 'repair', name: 'Repair', blurb: 'In with a fault: find it, quote it, fix or swap the part, check it.', ico: 'repair',
      asks: ['data', 'swap'],
      groups: [
        ['Book it in', ['ticket', 'intake', 'backup']],
        ['Find the fault', ['scan', 'symptom', 'crash', 'drives', 'battery', 'inside']],
        // With "Part being swapped: Yes" four steps take the place of "Do the repair".
        ['Quote and fix', ['quote', { id: 'fix', unless: 'swap' },
          { id: 'copy', when: 'swap', title: 'Back up or clone', why: 'Copy their files, or the whole drive, before the old part comes out.', tag: 'Part swap', tagKind: 'new' },
          { id: 'partrec', when: 'swap', tag: 'Part swap', tagKind: 'new' }, { id: 'retest', when: 'swap', tag: 'Part swap', tagKind: 'new' }, { id: 'assetupd', when: 'swap', tag: 'Part swap', tagKind: 'new' },
          { id: 'newdrive', unless: 'swap' }, { id: 'newbattery', unless: 'swap' }]],
        ['Hand it over', ['av', 'qc', 'report', 'summary']],
      ],
    },
    {
      id: 'virus', name: 'Virus / malware clean-up', blurb: 'Pop-ups, a hijacked browser or a security warning.', mins: 90, ico: 'virus', isNew: true,
      asks: ['managed', 'data'],
      groups: [
        ['Book it in', ['ticket', 'intake', { id: 'backup', why: 'Copy their files before anything is removed. Treat the copy as infected: scan it before anything goes back.', tag: 'May be infected', tagKind: 'warn' }]],
        ['Find it', [{ id: 'scan', why: 'The first look. Its results are kept so the second scan can be compared with it.' },
          { id: 'startup', why: 'Look for anything you don’t recognise that starts with Windows. Turn it off; don’t delete it yet.' }, 'malware']],
        ['Clear it', [{ id: 'debloatask', why: 'Toolbars, “PC optimisers” and anything installed the day the trouble started. Only what the customer agrees to.' }, 'browser', 'winrepair',
          { id: 'cleanup', why: 'Empties temporary folders, where infections often leave files behind.' }]],
        ['Check it’s clean', ['rescan', 'malware2']],
        ['Protect it', ['updates', 'agent', 'emsisoft', { id: 'av', why: 'For every customer: Emsisoft or Microsoft Defender switched on and up to date. Ticked by the Issue scan.' }, 'passwords']],
        ['Hand it over', ['qc', { id: 'report', why: 'A one-page summary to print or send, with the before and after scan counts.' }, 'summary']],
      ],
    },
    {
      id: 'reinstall', name: 'Windows reinstall', blurb: 'Save their files, install Windows fresh, set it up again.', mins: 120, minsText: 'about 2 hours', ico: 'reinstall', isNew: true,
      asks: ['managed', 'data'],
      groups: [
        ['Book it in', ['ticket', 'intake', 'backup', { id: 'verify', when: 'data' }, { id: 'activation', why: 'Note the Windows edition and whether it is activated before Windows is wiped.' }]],
        ['Reinstall', ['bootstick', 'install']],
        ['Set it up', ['updates', 'drivers', 'debloat', 'privacy', { id: 'restore', when: 'data', title: 'Restore their files' }]],
        // The agent goes on before the asset is updated, so the agent check can find the PC.
        ['Protect it', ['agent', 'emsisoft', 'av', 'assetrefresh']],
        HAND_OVER,
      ],
    },
    {
      id: 'tuneup', name: 'Tune-up', blurb: 'Slow or cluttered PC that otherwise works.', mins: 45, ico: 'tune',
      asks: [],
      groups: [
        ['Look first', ['ticket', 'lookover', 'scan', 'drives', 'battery', LS_BEFORE]],
        ['Clean it inside', ['dust', 'fans', 'thermals', 'paste']],
        ['Speed it up', ['cleanup', STARTUP, 'debloatask', 'updates', 'drivers', 'newdrive']],
        LIGHTEN,
        ['Hand it over', ['av', 'qc', 'report', 'summary']],
      ],
    },
    {
      id: 'health', name: 'Health check', blurb: 'Quick once-over with a report for the customer.', mins: 15, ico: 'health',
      asks: [],
      groups: [
        ['Look', ['ticket', 'lookover', 'quick', 'scan', 'drives', 'battery', 'fans']],
        ['Hand it over', ['report', 'summary']],
      ],
    },
    {
      id: 'visit', name: 'Maintenance visit', blurb: 'Regular check for a managed client.', mins: 30, ico: 'visit',
      asks: [], fixed: { managed: true },
      groups: [
        ['Look', ['ticket', 'lookover', 'scan', 'updates', 'drives', 'battery', LS_BEFORE]],
        ['Clean it', ['dust', 'fans']],
        ['Protection', ['agent', 'emsisoft', 'av', 'backups', 'cables']],
        LIGHTEN,
        HAND_OVER,
      ],
    },
    {
      id: 'data', name: 'Back up or move data', blurb: 'Save their files, or move them to a new PC.', ico: 'data',
      asks: [], fixed: { data: true },
      groups: [
        ['Before you copy', ['ticket', 'drivenoise', 'drives']],
        ['Copy', ['copy', 'bkcheck']],
        ['New PC', ['restore', 'filesopen']],
        HAND_OVER,
      ],
      // Carried on to the new PC (answer `dest`): the old PC's steps come first.
      destGroups: [
        ['On the old PC', [{ id: 'copy', title: 'Back up the files' }, 'bkcheck']],
        ['On this PC', ['ticket', 'restore', 'filesopen']],
        ['Finish', ['qc', 'report', 'summary']],
      ],
    },
    {
      id: 'dead', name: 'Won’t start', blurb: 'No power, no picture or won’t boot. Carries on into the repair.', ico: 'dead',
      asks: [],
      // At the end of this group the job asks whether the fault was found.
      carryAfter: 'Work through it',
      groups: [
        ['Simple things first', ['ticket', 'basics', 'drain', 'charger']],
        ['Work through it', ['power', 'reseat', 'inside', 'boottools', 'drives', 'firmware', 'board']],
        HAND_OVER,
      ],
    },
    {
      id: 'used', name: 'Second-hand check', blurb: 'Is it what it claims to be? Ready to sell?', mins: 35, ico: 'used',
      asks: [],
      groups: [
        ['Is it genuine?', ['auth', 'gpu', 'activation', 'capacity']],
        ['What condition is it in?', ['lookover', 'screenkeys', 'charger', 'inside', 'fans', 'drives', 'battery', 'scan']],
        ['Hand it over', ['dust', 'qc', 'report', 'summary']],
      ],
    },
  ];

  // The three questions. `auto` ones are answered by the app when it can.
  const ASKS = {
    laptop: { label: 'Type', yes: 'Laptop', no: 'Desktop' },
    managed: { label: 'Managed client', yes: 'Yes', no: 'No' },
    data: { label: 'Customer’s files on it', yes: 'Yes', no: 'No' },
    move: { label: 'Their files are coming from another PC', yes: 'Yes', no: 'No' },
    swap: { label: 'Part being swapped', yes: 'Yes', no: 'No' },
    build: { label: 'Custom build', yes: 'Yes', no: 'No' },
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
    virus: '<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><circle cx="12" cy="12" r="2.5"/><path d="M12 7.5v2M12 14.5v2M7.5 12h2M14.5 12h2"/>',
    reinstall: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M15.5 9.5a4 4 0 1 0 .5 3"/><polyline points="16 6.5 16 9.5 13 9.5"/><line x1="8" y1="21" x2="16" y2="21"/>',
  };

  // Resolve a job into its ordered, filtered step list for a set of answers.
  // answers: { laptop, managed, data, move, dest, swap, build, lowspec: true|false|undefined,
  //            added: ['repair:fix', ...] }
  // A group is [title, items, { tag }?]. An item is a step id, or
  // { id, preset?, title?, why?, when?, only?, unless?, tag?, tagKind? } when a job
  // gives a step its own wording or condition (app text, never saved).
  // `added` groups (ADD_GROUPS keys) go in before the last group ("Hand it
  // over"), without the steps the job already has.
  function stepsOf(items, a, have, extra) {
    const steps = [];
    for (const it of items) {
      const id = typeof it === 'string' ? it : it.id;
      const def = STEPS[id];
      if (!def || have.has(id)) continue;
      const own = typeof it === 'string' ? {} : it;
      const when = own.when || def.when;
      // A step with a condition is left out only on a definite "no". If the
      // app could not tell (laptop unknown), keep it so nothing is missed.
      if (when && a[when] === false) continue;
      // `only` is the opposite: nothing is added unless the answer is a definite "yes".
      if (own.only && a[own.only] !== true) continue;
      if (own.unless && a[own.unless] === true) continue;
      const step = Object.assign({ id }, def, extra || {});
      for (const k of ['preset', 'title', 'why', 'tag', 'tagKind']) if (own[k]) step[k] = own[k];
      if (when) step.when = when;
      have.add(id);
      steps.push(step);
    }
    return steps;
  }
  function plan(jobId, answers) {
    const job = JOBS.find((j) => j.id === jobId);
    if (!job) return null;
    const a = Object.assign({}, answers || {}, job.fixed || {});
    const groups = [];
    const source = (a.dest === true && job.destGroups) ? job.destGroups : job.groups;
    const added = (Array.isArray(a.added) ? a.added : []).filter((k, i, l) => Object.prototype.hasOwnProperty.call(ADD_GROUPS, k) && l.indexOf(k) === i);
    // Steps the job itself has are never added again.
    const taken = new Set();
    for (const g of source) stepsOf(g[1], a, taken);
    const addedGroups = [];
    for (const key of added) {
      const steps = stepsOf(ADD_GROUPS[key].items, a, taken, { added: true });
      if (steps.length) addedGroups.push({ title: ADD_GROUPS[key].title, steps, added: true, key });
    }
    const have = new Set();
    source.forEach((g, i) => {
      if (i === source.length - 1 && addedGroups.length) groups.push(...addedGroups);
      const steps = stepsOf(g[1], a, have);
      if (steps.length) groups.push(Object.assign({ title: g[0], steps }, g[2] && g[2].tag ? { tag: g[2].tag } : {}));
    });
    return { job, groups, steps: groups.reduce((all, g) => all.concat(g.steps), []), answers: a };
  }

  // Every condition a job's steps can depend on (for the questions shown).
  function whensOf(job) {
    const out = new Set();
    for (const list of [job.groups, job.destGroups || []]) {
      for (const g of list) for (const it of g[1]) {
        const w = (typeof it !== 'string' && it.when) || (STEPS[typeof it === 'string' ? it : it.id] || {}).when;
        if (w) out.add(w);
        if (typeof it !== 'string' && it.unless) out.add(it.unless);
        if (typeof it !== 'string' && it.only) out.add(it.only);
      }
    }
    return out;
  }

  function stepCount(job) { return job.groups.reduce((n, g) => n + g[1].filter((it) => typeof it === 'string' || !it.only).length, 0); }

  // The most steps a job can have (the card says "Up to N steps"), and with a
  // custom build when the job asks about one. { lowspec: true } gives the count
  // on a low-spec PC, where three steps are added and "Startup items" goes.
  function maxSteps(job, extra) {
    let n = 0;
    for (const swap of [false, true]) {
      const p = plan(job.id, Object.assign({ laptop: true, managed: true, data: true, move: true, swap, build: false, lowspec: false }, extra || {}));
      if (p) n = Math.max(n, p.steps.length);
    }
    return n;
  }

  // Result text beside a step ("3 problems found"). The stick only keeps a
  // note when every word is a small number or one of these, so a name or a
  // serial can never be saved by mistake. main/jobs-store.js has the same list
  // and the same rule; keep them in step when a tool gains a new result.
  const NOTE_WORDS = new Set(('all applied as at backup bloat check checks clean cleaned clear could crash crashes device disabled drive drivers estimate event events ' +
    'failed finished flagged found freed gb health install installed item items links look made major mb no not nothing of off ok on private problem problems ' +
    'readable ready record removed report run saved sent startup switched syncro ticked to wear worst yet ' +
    'active antivirus chkdsk date defender dism emsisoft fix needs out repaired restart sfc up ' +
    'complete file files folder folders runs match matches restored there ' +
    'before now different mhz errors storage memory battery fan screen keyboard motherboard graphics power supply other ' +
    'load after idle was ' +
    'change changes reading taken without figures low borderline processor person checked ' +
    'then put back earlier ' +
    'outcome known press refresh').split(' '));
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

  window.TMJobsData = { STEPS, JOBS, ASKS, ICONS, ADD_GROUPS, ADD_OFFER, LOWSPEC, PART_KINDS, RETEST, guessKind, plan, stepCount, maxSteps, whensOf, cleanNote, NOTE_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.TMJobsData;
})();
