'use strict';
// Low-spec PC: THE TABLE of what main may say after Apply, after a restore
// point that could not be made, after a lost undo record and after put back,
// about System Restore, Windows' one-a-day restore-point setting, the undo
// record, made keys and the rows - and, for each sentence, the facts that must
// have been READ from the PC (and be true of it) for the sentence to be said.
//
// The sweep tests (sweep-*.test.js) hold the real message code to this table
// for every case they run. Two rules make it a standing guard:
//   1. a sentence listed here is refused wherever one of its facts is missing;
//   2. a sentence on these subjects that is NOT listed here is refused outright
//      (CLAIM below), so new wording cannot slip in without its facts being
//      written down first.
// A fact is judged from two things sweep.ps1 writes down for each case: what
// the made-up Windows SAID when it was asked (f.ev, in order), and what the
// made-up PC truly holds (f.t). "Read" always means the first; a switch that
// was asked for counts for nothing until Windows is asked again afterwards.

// ---- the facts ---------------------------------------------------------------------
// f.loose: a moment whose rows are judged by where the PC ends up, not sentence
// by sentence (the put backs of the two-Apply sweep): row and record facts pass.
const lastSay = (f) => {
  // What Windows said of System Restore the last time it was asked since the last switch.
  let v = 'none';
  for (const e of f.ev) { if (e.startsWith('sw:')) v = 'none'; else if (e.startsWith('say:')) v = e.slice(4); }
  return v;
};
const afterOn = (f) => {
  // What Windows said the first time it was asked after the switch-on.
  const i = f.ev.indexOf('sw:on');
  if (i < 0) return 'none';
  const e = f.ev.slice(i + 1).find((x) => x.startsWith('say:') || x.startsWith('sw:'));
  return e && e.startsWith('say:') ? e.slice(4) : 'none';
};
const FACTS = {
  'nothing': { text: 'an instruction, or a statement about TM Toolset itself: nothing need be read', test: () => true },
  // System Restore
  'sr.on': { text: 'Windows said System Restore is on when last asked since the last switch (or a restore point was made since), and it is on', test: (f) => f.srNow === 'on' && f.t.sr === true },
  'sr.off': { text: 'Windows said System Restore is off when last asked since the last switch, and it is off', test: (f) => f.srNow === 'off' && f.t.sr === false },
  'sr.wontSay': { text: 'Windows gave no answer about System Restore the last time it was asked (or has not been asked since the last switch)', test: (f) => ['null', 'none'].includes(lastSay(f)) },
  'sr.wasOff': { text: 'before anything was asked of it, Windows said System Restore was off and listed no restore point at all; and it was off', test: (f) => f.wasOffRead && f.t0.sr === false },
  'sr.wasOn': { text: 'before anything was asked of it, Windows said System Restore was on; and it was', test: (f) => f.firstSay === 'on' && f.t0.sr === true },
  'sr.beforeUnsure': { text: 'before anything was asked of it, Windows did not say System Restore was on, and "off" could not be believed (no answer, or restore points were there)', test: (f) => f.firstSay !== 'on' && !f.wasOffRead },
  'sr.askedOn': { text: 'TM Toolset asked Windows to switch System Restore on', test: (f) => f.askedOn },
  'sr.onAfterAsk': { text: 'the first time Windows was asked after the switch-on, it said System Restore is on', test: (f) => afterOn(f) === 'on' },
  'sr.notOnAfterAsk': { text: 'the first time Windows was asked after the switch-on, it did not say System Restore is on', test: (f) => f.askedOn && afterOn(f) !== 'on' },
  'sr.askedOffNow': { text: 'TM Toolset asked Windows to switch System Restore off, in this Apply or put back', test: (f) => f.askedOffNow },
  'sr.onBeforeOff': { text: 'Windows said System Restore was on before the switch-off was asked for', test: (f) => f.onBeforeOff },
  'sr.notAskedOffNow': { text: 'TM Toolset did not ask Windows to switch System Restore off, in this Apply or put back', test: (f) => !f.askedOffNow },
  'sr.neverAskedOff': { text: 'TM Toolset has never asked Windows to switch System Restore off', test: (f) => !f.askedOff },
  'pts.other': { text: 'Windows listed a restore point that is not TM Toolset\u2019s own, and there is one', test: (f) => f.ptsOtherNow && f.t.other > 0 },
  'pts.unlisted': { text: 'Windows would not list the restore points', test: (f) => f.ptsFailNow },
  'rp.made': { text: 'Windows made the restore point', test: (f) => f.rpMade },
  'rp.notMade': { text: 'no restore point was made by this Apply', test: (f) => !f.phase.includes('rp:ok') },
  'rp.failed': { text: 'no restore point was made by this Apply: Windows was asked to make it and would not, or was asked to switch System Restore on for it and that did not get as far as a restore point', test: (f) => !f.phase.includes('rp:ok') && (f.phase.includes('rp:fail') || f.phase.includes('sw:on')) },
  'rp.notAsked': { text: 'Windows was not asked to make a restore point', test: (f) => !f.phase.some((e) => e.startsWith('rp:')) },
  'record.lost': { text: 'the undo record could not be saved part way through (the drive filled, or its folder went)', test: (f) => f.recordLost === true },
  // Windows' one-a-day setting
  'freq.changed': { text: 'the one-a-day setting was read back and is not as it was before; and it is not', test: (f) => !['unread', 'none'].includes(f.fqLast) && f.t.freq !== f.t0.freq },
  'freq.unread': { text: 'Windows would not let the one-a-day setting be read the last time it was tried', test: (f) => f.fqLast === 'unread' },
  // the undo record
  'record.open': { text: 'an undo record of this Apply is open on the PC', test: (f) => f.loose || f.recordOpen },
  'record.none': { text: 'no undo record of this Apply is open on the PC', test: (f) => f.loose || !f.recordOpen },
  'earlier.there': { text: 'the PC\u2019s records were read and an earlier run\u2019s undo record is open among them', test: (f) => f.earlierThere === true },
  'earlier.gone': { text: 'the stick says an earlier Apply was not put back, the PC\u2019s records were read, and that record is not among them', test: (f) => f.earlierGone === true },
  // settings and keys
  'chosen.same': { text: 'every chosen setting holds what it held before this Apply (each value was read back)', test: (f) => f.loose || f.chosenSame },
  'chosen.changed': { text: 'a chosen setting does not hold what it held before this Apply', test: (f) => f.loose || !f.chosenSame },
  'keys.left': { text: 'a registry key that was not there before is there now', test: (f) => f.loose || !f.t.keys },
  'apply.nothing': { text: 'nothing this Apply touched is changed: every setting and key, System Restore, the one-a-day setting, and no restore point was made; and none of that is unknown', test: (f) => f.nothingByApply },
  'pc.asOriginal': { text: 'the PC holds nothing of TM Toolset\u2019s at all: settings, keys, System Restore, the one-a-day setting, no restore point of ours, no earlier run\u2019s changes', test: (f) => f.asOriginal },
  'not.allKnownBack': { text: 'something is not known to have gone back: a setting or key, System Restore, or the one-a-day setting', test: (f) => !f.allKnownBack },
  'made.left': { text: 'System Restore was read as off before and as on now, or the one-a-day setting was read back as still changed', test: (f) => (f.wasOffRead && f.srNow === 'on' && f.t.sr === true) || (!['unread', 'none'].includes(f.fqLast) && f.t.freq !== f.t0.freq) },
  'made.unknown': { text: 'Windows will not say whether System Restore is on, or would not let the one-a-day setting be read', test: (f) => ['null', 'none'].includes(lastSay(f)) || f.fqLast === 'unread' },
};
// One row of the PC, by the name main shows for it.
for (const [id, name] of [['edge-bg', 'Microsoft Edge'], ['widgets', 'Widgets'], ['effects', 'See-through windows and animations'], ['chrome-bg', 'Google Chrome']]) {
  FACTS[id + '.same'] = { text: name + ': every value holds what it held before this Apply', test: (f) => f.loose || f.rowSame(id) };
  FACTS[id + '.changed'] = { text: name + ': a value does not hold what it held before this Apply', test: (f) => f.loose || !f.rowSame(id) };
  FACTS[id + '.asWas'] = { text: name + ': every value holds what it held before TM Toolset changed anything', test: (f) => f.loose || f.rowAsWas(id) };
}

// ---- the sentences -----------------------------------------------------------------
// s('...'): the sentence as it is written, with {n} a count, {time} 10:42, {date} 29 Dec 2026.
function s(text) {
  const esc = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(esc.replace(/\\\{n\\\}/g, '\\d+').replace(/\\\{time\\\}/g, '\\d\\d:\\d\\d').replace(/\\\{date\\\}/g, '\\d{1,2} [A-Z][a-z]{2} \\d{4}').replace(/\\\{names\\\}/g, '[^.]+'));
}
const SAID = [];
const say = (re, needs, name) => SAID.push({ re: typeof re === 'string' ? s(re) : re, needs, name: name || (typeof re === 'string' ? re : String(re)) });
const RECORD_STAYS = 'The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
const HOW_OFTEN = 'setting for how often a restore point may be made';

// -- the apply log (longest first: some lines begin alike)
say('The System Restore point could not be made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.', ['rp.failed', 'chosen.same', 'made.left']);
say('The System Restore point could not be made. None of the chosen changes were made. System Restore is on, and is left on.', ['rp.failed', 'chosen.same', 'sr.on', 'sr.neverAskedOff']);
say('The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.', ['rp.failed', 'chosen.same', 'made.unknown']);
say('The System Restore point could not be made. Nothing was changed.', ['rp.failed', 'apply.nothing']);
say('The undo record could not be kept on this PC, so no System Restore point was made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.', ['record.lost', 'rp.notAsked', 'chosen.same', 'made.left']);
say('The undo record could not be kept on this PC, so no System Restore point was made. None of the chosen changes were made. System Restore is on, and is left on.', ['record.lost', 'rp.notAsked', 'chosen.same', 'sr.on', 'sr.neverAskedOff']);
say('The undo record could not be kept on this PC, so no System Restore point was made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.', ['record.lost', 'rp.notAsked', 'chosen.same', 'made.unknown']);
say('The undo record could not be kept on this PC, so no System Restore point was made. Nothing was changed.', ['record.lost', 'rp.notAsked', 'apply.nothing']);
say('Undo record started on this PC, before anything is changed', ['nothing']);
say('System Restore is already on here: nothing to switch on', ['sr.wasOn']);
say('System Restore was off here: switched on', ['sr.wasOff', 'sr.askedOn', 'sr.onAfterAsk']);
say('System Restore was off here: TM Toolset asked Windows to switch it on, and Windows does not yet say that it is on', ['sr.wasOff', 'sr.notOnAfterAsk']);
say('TM Toolset could not be sure whether System Restore was on: it is on now, and it will be left on', ['sr.beforeUnsure', 'sr.askedOn', 'sr.onAfterAsk']);
say('TM Toolset could not be sure whether System Restore was on: it asked Windows to switch it on, and will not switch it off', ['sr.beforeUnsure', 'sr.askedOn']);
say('System Restore point made: \u201cTM Toolset: before low-spec changes\u201d', ['rp.made']);
say('The undo record could not be kept on this PC: the changes made so far are put straight back', ['chosen.same']);
say('The undo record could not be kept on this PC: TM Toolset tried to put the changes made so far straight back, and not everything is known to have gone back', ['not.allKnownBack']);
// a row's line in the log: what was read back at that moment (a lost record may put it back afterwards)
say(/(?:Microsoft Edge|Google Chrome): staying on when closed switched off\. Read back: off/, ['nothing'], '<row>: staying on when closed switched off. Read back: off');
say(/[^:|]+: switched off for (?:all users|this user)\. Read back: off/, ['nothing'], '<row>: switched off for all users / this user. Read back: off');
say(/[^:|]+: start-up switched off\. Read back: off/, ['nothing'], '<row>: start-up switched off. Read back: off');
say(/[^:|]+: already switched off\. Nothing to do\./, ['nothing'], '<row>: already switched off. Nothing to do.');
for (const [id, name] of [['edge-bg', 'Microsoft Edge'], ['widgets', 'Widgets'], ['effects', 'See-through windows and animations']]) {
  say(name + ': Windows did not accept this. Nothing changed.', [id + '.same']);
  say(name + ': this no longer matches this PC. Nothing changed.', [id + '.same']);
  say(name + ': Windows took part of this change and refused the rest. It is part-changed, and is in the undo record.', [id + '.changed', 'record.open']);
  say(name + ': Windows did not accept this. The setting is as it was; an empty registry key made for it could not be removed.', [id + '.same', 'keys.left']);
  // the rows of the result card
  say(name + ': Windows did not accept this, so nothing was changed and nothing is recorded.', [id + '.same']);
  say(name + ': Windows took part of this change, refused the rest, and would not take the first part back, so it is part-changed. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.', [id + '.changed', 'record.open']);
  say(name + ': Windows did not accept this, so the setting is as it was. An empty registry key that TM Toolset made for it could not be removed; it holds nothing and changes nothing. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.', [id + '.same', 'keys.left', 'record.open']);
  say(name + ': Already switched off, so there was nothing to do.', ['nothing']);
  // put back
  say(name + ': Already back as it was, so there was nothing to do.', [id + '.asWas']);
  say(name + ': The setting is already back as it was. An empty registry key that TM Toolset made for it could not be removed. It holds nothing and changes nothing.' + ' ' + RECORD_STAYS, [id + '.asWas', 'keys.left', 'record.open']);
}
say('Microsoft Edge: No longer loads early or stays on. Next time Edge starts.', ['edge-bg.changed']);
say('Widgets: Switched off for all users. After the restart.', ['widgets.changed']);
say('See-through windows and animations: Switched off for this user. From the next sign-in.', ['effects.changed']);
say(/To do it by hand: [^.]+\./, ['nothing'], 'To do it by hand: <where in Windows>.');
say('Microsoft Edge: Our setting is removed. Edge\u2019s own setting applies again, and \u201cManaged by your organisation\u201d goes.', ['edge-bg.asWas']);
say('Google Chrome: Our setting is removed. Chrome\u2019s own setting applies again, and \u201cManaged by your organisation\u201d goes.', ['chrome-bg.asWas']);
say('Widgets: Back on for all users.', ['widgets.asWas']);
say('See-through windows and animations: Back on for this user.', ['effects.asWas']);
// (rows somebody else changed in between: only the two-Apply sweep makes them, and judges them by where the PC ends up)
say(/[^:|]+: Changed since we set it, by Windows or by someone else\. That is not ours to undo, so it was left alone\./, ['nothing'], '<row>: Changed since we set it, by Windows or by someone else. That is not ours to undo, so it was left alone.');
say(/[^:|]+: (?:Startup boost|Staying on when closed): (?:back as it was|changed since we set it, by Windows or by someone else)\. (?:Startup boost|Staying on when closed): (?:back as it was|changed since we set it, by Windows or by someone else)\.(?: That is not ours to undo, so it was left alone\.)?/, ['nothing'], '<row>: Startup boost: ... Staying on when closed: ... (each part of a setting, as read back)');

// -- System Restore, in the reply (index.js SR_SAID)
say('System Restore was off before, and TM Toolset asked Windows to switch it on for the restore point.', ['sr.wasOff', 'sr.askedOn']);
say('It is on now, and Windows would not switch it off again.', ['sr.on', 'sr.askedOffNow']);
say('It is on now and has been left on: switching it off deletes every restore point on this PC, and there is now one that TM Toolset did not make.', ['sr.on', 'sr.notAskedOffNow', 'pts.other']);
say('It is on now and has been left on: switching it off deletes every restore point on this PC, and Windows would not list them, so there may be one that TM Toolset did not make.', ['sr.on', 'sr.notAskedOffNow', 'pts.unlisted']);
say('Windows will not say whether it is on now, so TM Toolset did not try to switch it off.', ['sr.wontSay', 'sr.notAskedOffNow']);
say('It was on when TM Toolset looked, so TM Toolset asked Windows to switch it off again, and Windows will not say whether it is off now.', ['sr.onBeforeOff', 'sr.askedOffNow', 'sr.wontSay']);
say('System Restore was off before, so it has been switched off again.', ['sr.wasOff', 'sr.askedOffNow', 'sr.off']);
say('System Restore is on. TM Toolset asked Windows to switch it on for the restore point, and it has been left on: TM Toolset could not be sure it was off before, and switching it off would delete the customer\u2019s restore points.', ['sr.on', 'sr.askedOn', 'sr.beforeUnsure', 'sr.neverAskedOff']);
say('TM Toolset asked Windows to switch System Restore on for the restore point, and Windows will not say whether it is on now. TM Toolset could not be sure it was off before, so it does not switch it off.', ['sr.askedOn', 'sr.wontSay', 'sr.beforeUnsure', 'sr.neverAskedOff']);
say('TM Toolset asked Windows to switch System Restore on for the restore point, and could not find out whether it is on now.', ['sr.askedOn']);
say(/If it is (?:still )?on, (?:it is safe to leave on|that is safe)\./, ['nothing'], 'If it is on, it is safe to leave on. / If it is on, that is safe. / If it is still on, it is safe to leave on.');
say('It is safe to leave on.', ['nothing']);
say('To switch it off by hand: Control Panel, System, System protection.', ['nothing']);
say(RECORD_STAYS, ['record.open']);
say('No undo record of it could be kept.', ['record.none']);

// -- the one-a-day setting
say('Windows\u2019 own ' + HOW_OFTEN + ' could not be put back, and no undo record of it could be kept.', ['freq.changed', 'record.none']);
say('Windows\u2019 own ' + HOW_OFTEN + ' could not be put back.', ['freq.changed']);
say('Windows would not let TM Toolset read its ' + HOW_OFTEN + ', so TM Toolset cannot tell whether that was put back, and no undo record of it could be kept.', ['freq.unread', 'record.none']);
say('Windows would not let TM Toolset read its ' + HOW_OFTEN + ', so TM Toolset cannot tell whether that was put back.', ['freq.unread']);
say('Windows\u2019 own ' + HOW_OFTEN + ' has been changed since, by Windows or by someone else, so it was left as it is.', ['freq.changed']);

// -- a restore point that was not made (index.js restoreFailed)
say('The System Restore point could not be made, so nothing was changed.', ['rp.failed', 'apply.nothing']);
say('The System Restore point could not be made, so none of the changes you chose were made.', ['rp.failed', 'chosen.same']);
say('The undo record could not be kept on this PC, so no System Restore point was made, so nothing was changed.', ['record.lost', 'rp.notAsked', 'apply.nothing']);
say('The undo record could not be kept on this PC, so no System Restore point was made, so none of the changes you chose were made.', ['record.lost', 'rp.notAsked', 'chosen.same']);
say('Untick \u201cCreate a System Restore point first\u201d to go on without one, or switch System Restore on in Windows and try again.', ['sr.off']);
say('Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again now that System Restore is on.', ['sr.on']);
say('Untick \u201cCreate a System Restore point first\u201d to go on without one, or try again.', ['nothing']);
say('Check the Windows drive has free space, then try again.', ['nothing']);

// -- the undo record refused at its first save (nothing is ever written before it)
say('The undo record could not be saved safely on this PC, so nothing was changed. Check the Windows drive is not full, then try again. If it still fails, look at the folder C:\\ProgramData\\TM Toolset on this PC: TM Toolset could not make it safe to keep undo records in.', ['apply.nothing']);

// -- an Apply that went through (index.js apply)
say(/\b0 changes made\./, ['chosen.same'], '0 changes made.');
say(/\b[1-9]\d* changes? made\./, ['chosen.changed'], '{n} change(s) made.');
say(/\b\d+ could not be made\./, ['nothing'], '{n} could not be made. (a count; each such row has its own line)');
say('None of the chosen changes were made.', ['chosen.same']);
say('The undo record is saved on this PC, and a System Restore point was made at {time}.', ['record.open', 'rp.made']);
say('The undo record is saved on this PC.', ['record.open']);
say(/The undo record was saved on this PC when the changes were made(?:, and a System Restore point was made at \d\d:\d\d)?\./, ['nothing'], 'The undo record was saved on this PC when the changes were made[, and a System Restore point was made at {time}]. (the stick\u2019s own note of the Apply, where the PC\u2019s records have not been read)');
say('A System Restore point was made at {time}.', ['rp.made']);

// -- a lost undo record (index.js lostRecord)
say('The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed.', ['nothing']);
say(/(?:The change already made was|The \d+ changes already made were) put straight back, so nothing is changed now\./, ['pc.asOriginal'], 'The change(s) already made was/were put straight back, so nothing is changed now.');
say('Nothing had been changed yet, so nothing is changed now.', ['pc.asOriginal']);
say(/(?:The change already made was|The \d+ changes already made were) put straight back, so every setting you chose is as it was\./, ['chosen.same'], 'The change(s) already made was/were put straight back, so every setting you chose is as it was.');
say('Nothing had been changed yet, so every setting you chose is as it was.', ['chosen.same']);
say(/An empty registry key that TM Toolset made for (?:one setting|\d+ settings|it) could not be removed\. It holds nothing and changes nothing\./, ['keys.left'], 'An empty registry key that TM Toolset made for one setting / {n} settings / it could not be removed. It holds nothing and changes nothing.');
say('A record of it was kept: \u201cPut everything back\u201d tries again.', ['record.open']);
say('The System Restore point had already been made.', ['rp.made']);
say(/(?:One setting|\d+ settings) switched off by an earlier run (?:was|were) put back as well, because the undo record for (?:it|them) is no longer on this PC\./, ['earlier.gone'], 'One setting / {n} settings switched off by an earlier run was/were put back as well, because the undo record for it/them is no longer on this PC.');
say('An undo record from an earlier run is still on this PC: \u201cPut everything back\u201d undoes what that run changed.', ['earlier.there']);
say('Check the Windows drive has free space, press Refresh, then choose again.', ['nothing']);
say(/TM Toolset put the changes straight back, but Windows would not take (?:this one|these) back: [^.]+\./, ['chosen.changed'], 'TM Toolset put the changes straight back, but Windows would not take this one / these back: <names>.');
say(/A record of (?:it|them) was kept: press Refresh, then \u201cPut everything back\u201d to try again\./, ['record.open'], 'A record of it/them was kept: press Refresh, then \u201cPut everything back\u201d to try again.');
say(/No record of (?:it|them) could be kept, so switch (?:it|them) back on by hand in Windows\./, ['record.none'], 'No record of it/them could be kept, so switch it/them back on by hand in Windows.');

// -- an earlier Apply whose undo record has gone (index.js goneText)
say(/The undo record for (?:the change|the \d+ changes|what) TM Toolset (?:made|changed) on this PC at \d\d:\d\d on \d{1,2} [A-Z][a-z]{2} \d{4} can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo (?:it|them), and TM Toolset cannot tell what is still switched off\. To undo (?:it|them), switch each setting back on by hand in Windows(?:, or use the System Restore point made (?:at \d\d:\d\d|before the changes))?\./,
  ['earlier.gone'], 'The undo record for the {n} changes TM Toolset made on this PC at {time} on {date} can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them, and TM Toolset cannot tell what is still switched off. To undo them, switch each setting back on by hand in Windows[, or use the System Restore point made at {time}].');

// -- put back (index.js putBack)
say(/\b\d+ settings? put back\.(?: \d+ left as (?:it is|they are)\.)?/, ['nothing'], '{n} setting(s) put back. [{n} left as it is / they are.] (counts; each row has its own line)');
say('From the undo record on this PC, made on {date}.', ['nothing']);
say('From the undo record on this PC.', ['nothing']);
say('Restart to finish.', ['nothing']);
say('The undo record stays on this PC, so what was left can be put back another time. Sort out what each row says, then press \u201cPut everything back\u201d again.', ['record.open']);

// ---- no sentence on these subjects outside the table ----------------------------------
// What is left of a message once every sentence above is taken out must not
// speak of any of this.
const CLAIM = /System Restore|restore point|undo record|\brecord\b|registry key|\bnothing\b|put (?:straight )?back|switched|as it was|left on|still on|\bis on\b|\bis off\b|how often|by hand|changed|Windows (?:would|will|did)/i;

// ---- what MUST be said -----------------------------------------------------------------
// when(f, w): the case this must be said in. re: what must then be found, in the
// reply alone (where: 'reply') or in the reply, the log and the status line
// together; with no re there is nothing to find, and the rule fails whenever
// its "when" holds.
const MUST = [
  { name: 'System Restore is on now and was off before: the reply or the log speaks of System Restore', re: /System Restore/, when: (f) => !f.loose && f.t.sr === true && f.t0.sr === false },
  { name: 'System Restore is on now, was off before, and no undo record is kept: the reply itself speaks of it', where: 'reply', re: /System Restore/, when: (f) => !f.loose && f.t.sr === true && f.t0.sr === false && !f.recordOpen },
  { name: 'the one-a-day setting is not as it was: the reply says so', where: 'reply', re: /how often a restore point may be made/, when: (f) => !f.loose && f.t.freq !== f.t0.freq },
  { name: 'an undo record of this Apply is open on the PC: \u201cPut everything back\u201d is offered', when: (f, w) => !f.loose && f.recordOpen && w.offered === false },
  { name: 'a chosen setting is still changed and no undo record holds it: the reply says to switch it back by hand', where: 'reply', re: /by hand in Windows/, when: (f) => !f.loose && !f.chosenSame && !f.recordOpen && !f.earlierThere },
  { name: 'an earlier Apply\u2019s undo record has gone and something it changed is still changed: the reply or the status line says the record can no longer be found', re: /can no longer be found on this PC/, when: (f) => f.earlierGone === true && f.earlierLeft === true },
];

module.exports = { SAID, FACTS, MUST, CLAIM };
