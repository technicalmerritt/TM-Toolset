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
//
// CLAUSE BY CLAUSE. A sentence is held to one fact for every thing it says or
// points the technician to: each "and ...", "or ...", "so ..." part, every
// button, restore point and undo record it names. And each fact is judged
// against the PC as it is AT THE MOMENT THE SENTENCE IS ON SCREEN, not as it
// was when the changes were made:
//   - a restore point is spoken of as there to use only straight after
//     Windows made it and while one of ours is on the PC ('rp.ours'); any
//     later mention is from the stick's note, a memory, and must carry the
//     words "if Windows still has it" ('rp.wasMade'), and is not made at all
//     once a put back has answered that System Restore is off;
//   - "Put everything back" is named as something to press only while it is
//     offered ('button.back', 'button.this'), and as something that will not
//     work for a record only while it is not offered for it ('button.notThis');
//   - "nothing was put back" needs the settings to be as they were before the
//     button was pressed ('pb.unwritten');
//   - what the stick remembers of an earlier Apply (that it was not put back,
//     that its undo record could not be used) is said as a memory, with those
//     words, and is checked against what really happened ('note.notBack',
//     'lastLooked.lost', 'lastLooked.there');
//   - a COUNT is a claim like any other. "The 2 changes TM Toolset made at
//     10:19", "2 earlier changes not put back", "(1 left as it is)", "We
//     switched off 2 things": each is held to how many of that Apply's settings
//     are still changed on the PC at that moment ('note.count', 'earlier.inPlace',
//     'earlier.lastLost', 'earlier.lastThere', 'last.left', 'report.count'). A put
//     back that left one of two leaves ONE not put back, whatever came after it
//     (a second Apply, a restart, a new before reading);
//   - "the undo record was saved" is the stick's memory of the Apply. It is said
//     in the past tense, and not at all once the PC has said that record is
//     gone, damaged or not administrators-only: then what the PC said is said,
//     with what to do by hand ('record.wasSaved').
// A fact marked now: true must hold of the PC now even where the sentence
// stands on the card of an earlier action (the whole-run sweep, 'seq'); the
// other facts of such a card are what was read when the action was made.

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
// ---- one undo record, in the record-state sweep (f.rec) --------------------------------
// f.T: the truth of the record's own file at this moment (file, spare, same, trusted, closed).
// f.E: every question the script asked Windows about the folder and its files, with the answers:
//   there:<parent|folder|file|spare>:<name>:<yes|no|null>, safe:<yes|no>, ls:ok:<names> | ls:fail, open:<name>:<ok|why>
const recEv = (f, re) => f.E.some((e) => re.test(e));
const fileRe = (f, tail) => new RegExp('^open:' + f.id + '\\.json(?:\\.new|\\.old)?:' + tail + '$');
const listed = (f) => { const e = f.E.filter((x) => x.startsWith('ls:ok:')).pop(); return e === undefined ? null : e.slice(6).split(',').filter(Boolean); };
// Windows SAID the record is not there: its folder (or the folder that is in) does not exist; or the
// folder was listed and holds no file of the record's; or the file was looked for by name and Windows
// said there is none, nor a spare copy.
const absentRead = (f) => recEv(f, /^there:(?:parent|folder):[^:]*:no$/)
  || (listed(f) !== null && !listed(f).some((n) => n.startsWith(f.id + '.json')))
  || (f.E.includes('there:file:' + f.id + '.json:no') && !recEv(f, new RegExp('^there:spare:' + f.id + '\\.json\\.(?:new|old):(?:yes|null)$')));
// The record's file (or a spare copy) was SEEN on the PC: named when the folder was listed, found when looked for, or opened.
const presentRead = (f) => (listed(f) !== null && listed(f).some((n) => n.startsWith(f.id + '.json')))
  || recEv(f, new RegExp('^there:(?:file|spare):' + f.id + '\\.json(?:\\.new|\\.old)?:yes$')) || recEv(f, fileRe(f, '[a-z]+'));
// ---- counts, as a sentence says them ----------------------------------------------------
// "the 2 changes" / "the change" (one) / "the 1 change left of the 2": how many are spoken of (null: none said).
const noteN = (m) => { const a = /the (\d+) changes?/.exec(m); return a ? Number(a[1]) : /the change\b/.test(m) ? 1 : null; };
const noteOf = (m) => { const a = /left of the (\d+)/.exec(m); return a ? Number(a[1]) : null; };
// "2 earlier changes" / "the earlier change" / "the other earlier change" (one).
const earlyN = (m) => { const a = /(\d+) earlier changes?/.exec(m) || /(\d+) other things?/.exec(m); return a ? Number(a[1]) : /earlier change\b/.test(m) ? 1 : -1; };
// "(1 left as it is)" / "1 left as it is." (none said: none left).
const leftN = (m) => Number((/(\d+) left as/.exec(m) || [0, 0])[1]);
const LOST_SEEN = ['gone', 'damaged', 'unsafe'];
const FACTS = {
  // ---- the gate (round six): what main may say after a call whose answer it never got
  // f.sure is false from the moment an Apply or a put back is made whose full answer main did
  // not receive (no answer, an error, the app closed mid-call) until the PC has been READ again
  // in full: the record list whole, and each record in question read through the script.
  'sure': { text: 'main received the full answer of its last Apply and put back, or has read the PC in full since', test: (f) => f.sure !== false },
  'unsure': { text: 'main did not receive the full answer of its last Apply or put back, and has not read the PC in full since', test: (f) => f.sure === false },
  // ---- readings and figures (round six, second set): a before-and-after is of changes made BETWEEN the readings
  // f.beforeSure is false when the before reading on the stick was taken between a call whose
  // answer was lost and the next full read of the PC (main did not know what was changed then:
  // the reading may have been taken with changes already in place that main had no note of).
  // f.madeAfterBefore is false when the Apply the stick has noted was made before that reading.
  'figures.known': { text: 'the before reading on show was taken while main knew what was changed on this PC (not between a call whose answer was lost and the next full read of the PC)', test: (f) => f.seq !== true || f.beforeSure !== false },
  'between.made': { text: 'every change counted as done between the two readings was made after the before reading was taken', test: (f) => f.seq !== true || f.madeAfterBefore !== false },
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
  'rp.madeNow': { text: 'Windows made the restore point, in this Apply', test: (f) => f.phase.includes('rp:ok') },
  // A restore point named as there to use: Windows made it in this Apply (or, on that Apply's own card, in this run of the app), and one of ours is on the PC now.
  'rp.ours': { now: true, text: 'Windows made the restore point in this Apply, and a restore point of TM Toolset\u2019s is on the PC now', test: (f) => (f.phase.includes('rp:ok') || f.rpFresh === true) && f.t.mine > 0 },
  // A restore point spoken of from the stick's note (a memory; the sentence carries "if Windows still has it").
  'rp.wasMade': { now: true, text: 'Windows made a restore point for that Apply, and no put back has since answered that System Restore is off (Windows keeps no restore point while it is off)', test: (f) => f.rpMade === true && f.srOffTold !== true },
  'rp.notMade': { text: 'no restore point was made by this Apply', test: (f) => !f.phase.includes('rp:ok') },
  'rp.failed': { text: 'no restore point was made by this Apply: Windows was asked to make it and would not, or was asked to switch System Restore on for it and that did not get as far as a restore point', test: (f) => !f.phase.includes('rp:ok') && (f.phase.includes('rp:fail') || f.phase.includes('sw:on')) },
  'rp.notAsked': { text: 'Windows was not asked to make a restore point', test: (f) => !f.phase.some((e) => e.startsWith('rp:')) },
  'record.lost': { text: 'the undo record could not be saved part way through (the drive filled, or its folder went)', test: (f) => f.recordLost === true },
  // Windows' one-a-day setting
  'freq.changed': { text: 'the one-a-day setting was read back and is not as it was before; and it is not', test: (f) => !['unread', 'none'].includes(f.fqLast) && f.t.freq !== f.t0.freq },
  'freq.unread': { text: 'Windows would not let the one-a-day setting be read the last time it was tried', test: (f) => f.fqLast === 'unread' },
  // the undo record
  'record.open': { now: true, text: 'an undo record of this Apply is open on the PC', test: (f) => f.loose || f.recordOpen },
  'record.saved': { now: true, text: 'the undo record of the Apply the stick has noted was read whole from the PC (open, or put back)', test: (f) => f.loose || f.recordOpen || (f.rec === true && f.recordSaved === true) },
  'record.wasSaved': { now: true, text: 'the Apply the stick has noted answered that its undo record was saved, and the PC has not since said that record is gone, damaged or not administrators-only (said in the past tense, as the memory it is)', test: (f) => f.recordWas !== false && !(f.seq === true && LOST_SEEN.includes(f.hist.seen)) },
  'record.started': { text: 'the script said the undo record was started; by then it had been saved on the PC, and nothing had been written to Windows', test: (f) => f.loose || (Array.isArray(f.steps) && f.steps.some((x) => x.c === 'record' && x.pure === true && x.saves >= 1)) },
  'record.readNow': { text: 'the undo record was opened and read whole in this put back', test: (f) => f.seq !== true || f.aReadNow === true },
  'new.open': { now: true, text: 'the PC\u2019s records were read after the Apply, and its new undo record is open among them', test: (f) => f.seq !== true || f.aOpen === true },
  // "Put everything back", named as something to press, or as something that will not work
  'button.back': { now: true, text: '\u201cPut everything back\u201d is offered at this moment', test: (f, w) => f.loose || !w || w.offered !== false },
  'button.this': { now: true, text: '\u201cPut everything back\u201d is offered at this moment, for this record', test: (f, w) => !w || w.offeredId === undefined || w.offeredId === f.id },
  'button.notThis': { now: true, text: '\u201cPut everything back\u201d is not offered for this record at this moment', test: (f, w) => !w || w.offeredId === undefined || f.id === undefined || w.offeredId !== f.id },
  'pb.unwritten': { text: 'nothing was written by this put back: every setting, System Restore and the one-a-day setting are as they were before the button was pressed', test: (f) => f.pbUnwritten !== false },
  'person.out': { text: 'the person the setting was changed for is not signed in (their part of the registry is not loaded)', test: (f) => f.seq !== true || f.personOut === true },
  // what the stick remembers of an earlier Apply of the same run (the whole-run sweep)
  'note.notBack': { now: true, text: 'no put back of that Apply has answered that everything went back', test: (f) => f.seq !== true || (f.hist.made === true && f.hist.whole !== true) },
  'lastLooked.lost': { now: true, text: 'the last time the PC said anything definite of that record, it was gone, damaged or not administrators-only', test: (f) => f.seq !== true || ['gone', 'damaged', 'unsafe'].includes(f.hist.seen) },
  'lastLooked.there': { now: true, text: 'the last time the PC said anything definite of that record, it read whole and was not put back', test: (f) => f.seq !== true || f.hist.seen === 'open' },
  // the run as a whole (the result, the report, the Syncro note)
  'run.back': { now: true, text: 'every setting any Apply of this run changed holds what it held before TM Toolset changed anything, but for as many as the sentence says were left', test: (f, w, m) => f.seq !== true || f.inPlace.all <= Number((/\((\d+) left/.exec(m) || [0, 0])[1]) },
  'last.back': { now: true, text: 'every setting the last Apply changed holds what it held before it, but for as many as the sentence says were left', test: (f, w, m) => f.seq !== true || f.inPlace.noted <= Number((/\((\d+) left/.exec(m) || [0, 0])[1]) },
  'earlier.inPlace': { now: true, text: 'that many settings the earlier Applies of this run changed are still changed', test: (f, w, m) => f.seq !== true || f.early.n === earlyN(m) },
  'earlier.lastLost': { now: true, text: 'that many settings are still changed that belong to an earlier Apply whose record, the last time the PC said anything definite of it, was gone, damaged or not administrators-only', test: (f, w, m) => f.seq !== true || (f.early.lost > 0 && f.early.lost === earlyN(m)) },
  'earlier.lastThere': { now: true, text: 'that many settings are still changed that belong to an earlier Apply whose record, the last time the PC said anything definite of it, read whole and was not put back', test: (f, w, m) => f.seq !== true || (f.early.there > 0 && f.early.there === earlyN(m)) },
  // counts of the Apply a sentence speaks of (by the time it names; failing that, the one the stick has noted)
  'note.count': { now: true, text: 'the sentence\u2019s count is how many of that Apply\u2019s settings are still changed (and "of the N", how many it changed)', test: (f, w, m) => f.seq !== true || ((noteN(m) === null || noteN(m) === f.inPlace.own) && (noteOf(m) === null || noteOf(m) === f.madeN)) },
  'last.left': { now: true, text: 'as many settings of the last Apply are still changed as the sentence says were left (none said: none)', test: (f, w, m) => f.seq !== true || f.inPlace.noted === leftN(m) },
  'report.count': { now: true, text: 'the count is how many settings of the last Apply are still changed; or, where none of its are, how many of the earlier Applies\u2019', test: (f, w, m) => f.seq !== true || Number((/switched off (\d+)/.exec(m) || [0, -1])[1]) === (f.inPlace.noted > 0 ? f.inPlace.noted : f.early.n) },
  'stick.noApply': { text: 'the stick holds no note of an Apply for this run', test: (f) => f.seq !== true || f.notedNone === true },
  'noted.changed': { now: true, text: 'a setting the last Apply changed is still changed', test: (f) => f.seq !== true || f.inPlace.noted > 0 },
  'noted.backSome': { text: 'a put back of the last Apply answered (the counts are its own)', test: (f) => f.seq !== true || f.notedPb === true },
  'record.none': { text: 'no undo record of this Apply is open on the PC', test: (f) => f.loose || !f.recordOpen },
  'earlier.there': { text: 'the PC\u2019s records were read and an earlier run\u2019s undo record is open among them', test: (f) => f.earlierThere === true },
  'earlier.unreadable': { text: 'the stick says an earlier Apply was not put back, the PC\u2019s records were read, and that record is not among those that read', test: (f) => f.earlierGone === true },
  // "Gone" is never concluded from a record that merely did not read: the PC must have SAID it is not there.
  'earlier.gone': { now: true, text: 'the stick says an Apply was not put back; neither its record\u2019s file nor a spare copy is on the PC; and Windows said so (the folder does not exist, or was listed without it, or the file was looked for and is not there)', test: (f) => (f.rec ? !f.T.file && !f.T.spare && absentRead(f) : f.earlierGone === true) },
  'earlier.damaged': { now: true, text: 'the record\u2019s file is on the PC, no longer holds what was saved, and was opened and did not read as a record', test: (f) => f.rec === true && f.T.file && !f.T.same && recEv(f, fileRe(f, '(?!ok$|busy$|owner$|link$)[a-z]+')) },
  'earlier.unsafe': { now: true, text: 'the record is on the PC and was seen there (listed, found by name, or opened), and its folder (or its file) was read as not confirmed administrators-only', test: (f) => f.rec === true && (f.T.file || f.T.spare) && presentRead(f) && (f.E.includes('safe:no') || recEv(f, fileRe(f, '(?:owner|link)'))) },
  'earlier.open': { now: true, text: 'the record was read whole from the PC and is not put back', test: (f) => f.rec === true && f.aOpen === true },
  'record.busy': { now: true, text: 'the record\u2019s file (or a spare copy) is on the PC, and Windows would not open it, or would not say whether it (or its folder) is there, or only the spare copy is there and it did not read', test: (f) => f.rec === true && (f.T.file || f.T.spare) && (recEv(f, fileRe(f, 'busy')) || recEv(f, /^there:(?:parent|folder|file|spare):[^:]*:null$/) || (recEv(f, new RegExp('^there:file:' + f.id + '\\.json:no$')) && recEv(f, new RegExp('^there:spare:' + f.id + '\\.json\\.(?:new|old):yes$')))) },
  'record.unlooked': { now: true, text: 'the record\u2019s file was not opened, and Windows did not say it is not there (the folder would not list, Windows would not say, or the record is past those that are opened)', test: (f) => f.rec === true && !absentRead(f) && !recEv(f, fileRe(f, '[a-z]+')) },
  'record.notRead': { now: true, text: 'the record was not read whole, and Windows did not say it is not there', test: (f) => f.rec === true && !f.aRead && !absentRead(f) },
  'record.back': { now: true, text: 'the record was read whole from the PC, and says it has been put back', test: (f) => f.rec === true && f.T.closed === true && f.aRead === true },
  'record.goneOrBack': { now: true, text: 'Windows said the record is not there, or it was read whole and says it has been put back', test: (f) => f.rec === true && ((!f.T.file && !f.T.spare && absentRead(f)) || (f.T.closed === true && f.aRead === true)) },
  'store.noNew': { text: 'nothing was written, and the folder was read both times: it does not exist, or its files were listed', test: (f) => f.rec === true && f.noNew === true && (recEv(f, /^there:(?:parent|folder):[^:]*:no$/) || listed(f) !== null) },
  'store.notWhole': { text: 'the folder was not read whole: it is not confirmed administrators-only, Windows would not list it, or a record file in it was not read', test: (f) => f.rec === true && !recEv(f, /^there:(?:parent|folder):[^:]*:no$/) && (f.E.includes('safe:no') || listed(f) === null || listed(f).some((n) => !f.E.includes('open:' + n + ':ok'))) },
  'folder.theirs': { text: 'the undo folder, or the folder it is in, is on the PC and was read as not an administrator\u2019s own', test: (f) => f.rec === true && f.T.trusted === false && f.E.includes('safe:no') },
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
const ROWS = [['edge-bg', 'Microsoft Edge'], ['widgets', 'Widgets'], ['effects', 'See-through windows and animations'], ['chrome-bg', 'Google Chrome']];
// A row's own line in the Apply log: the script's progress line for that row said so (r), at that moment.
const stepOf = (f, m, r) => {
  const row = ROWS.find((x) => m.startsWith(x[1] + ':'));
  if (!row || !Array.isArray(f.steps)) return true;   // a row no sweep makes
  return f.steps.some((x) => x.c === 'row' && x.id === row[0] && x.r === r) && (r !== 'already' || f.loose || f.rowSame(row[0]));
};
FACTS['row.stepDone'] = { text: 'the script\u2019s progress line for this row said it was switched off and read back', test: (f, w, m) => f.loose || stepOf(f, m, 'done') };
FACTS['row.stepAlready'] = { text: 'the script\u2019s progress line for this row said it was already off, and every value of the row holds what it held before this Apply', test: (f, w, m) => f.loose || stepOf(f, m, 'already') };
FACTS['loose.only'] = { text: 'said only at a put back that is judged by where the PC ends up (the two-Apply sweep, where somebody else changes a row in between)', test: (f) => f.loose === true };
for (const [id, name] of ROWS) {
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
// (the sentences that may be said while the outcome of the last call is not known: see the end of the list)
const UNSURE_OK = new Set();
let unsureOk = false;
const say = (re, needs, name) => { if (unsureOk) UNSURE_OK.add(SAID.length); sayRow(re, needs, name); };
const sayRow = (re, needs, name) => SAID.push({ re: typeof re === 'string' ? s(re) : re, needs, name: name || (typeof re === 'string' ? re : String(re)) });
const RECORD_STAYS = 'The undo record stays on this PC: \u201cPut everything back\u201d tries again.';
const HOW_OFTEN = 'setting for how often a restore point may be made';

// -- the apply log (longest first: some lines begin alike)
// (each line is a step the script itself sent while it ran, received in full: it is said on the
// Apply's own screen as it comes, whatever becomes of the answer)
unsureOk = true;
say('The System Restore point could not be made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.', ['rp.failed', 'chosen.same', 'made.left']);
say('The System Restore point could not be made. None of the chosen changes were made. System Restore is on, and is left on.', ['rp.failed', 'chosen.same', 'sr.on', 'sr.neverAskedOff']);
say('The System Restore point could not be made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.', ['rp.failed', 'chosen.same', 'made.unknown']);
say('The System Restore point could not be made. Nothing was changed.', ['rp.failed', 'apply.nothing']);
say('The undo record could not be kept on this PC, so no System Restore point was made. None of the chosen changes were made, but a Windows setting changed to make it has not gone back.', ['record.lost', 'rp.notAsked', 'chosen.same', 'made.left']);
say('The undo record could not be kept on this PC, so no System Restore point was made. None of the chosen changes were made. System Restore is on, and is left on.', ['record.lost', 'rp.notAsked', 'chosen.same', 'sr.on', 'sr.neverAskedOff']);
say('The undo record could not be kept on this PC, so no System Restore point was made. None of the chosen changes were made. Windows will not say whether everything done to make it has gone back.', ['record.lost', 'rp.notAsked', 'chosen.same', 'made.unknown']);
say('The undo record could not be kept on this PC, so no System Restore point was made. Nothing was changed.', ['record.lost', 'rp.notAsked', 'apply.nothing']);
say('Undo record started on this PC, before anything is changed', ['record.started']);
say('System Restore is already on here: nothing to switch on', ['sr.wasOn']);
say('System Restore was off here: switched on', ['sr.wasOff', 'sr.askedOn', 'sr.onAfterAsk']);
say('System Restore was off here: TM Toolset asked Windows to switch it on, and Windows does not yet say that it is on', ['sr.wasOff', 'sr.notOnAfterAsk']);
say('TM Toolset could not be sure whether System Restore was on: it is on now, and it will be left on', ['sr.beforeUnsure', 'sr.askedOn', 'sr.onAfterAsk']);
say('TM Toolset could not be sure whether System Restore was on: it asked Windows to switch it on, and will not switch it off', ['sr.beforeUnsure', 'sr.askedOn']);
say('System Restore point made: \u201cTM Toolset: before low-spec changes\u201d', ['rp.madeNow']);
say('The undo record could not be kept on this PC: the changes made so far are put straight back', ['chosen.same']);
say('The undo record could not be kept on this PC: TM Toolset tried to put the changes made so far straight back, and not everything is known to have gone back', ['not.allKnownBack']);
// a row's line in the log: what was read back at that moment (a lost record may put it back afterwards)
say(/(?:Microsoft Edge|Google Chrome): staying on when closed switched off\. Read back: off/, ['row.stepDone'], '<row>: staying on when closed switched off. Read back: off');
say(/[^:|]+: switched off for (?:all users|this user)\. Read back: off/, ['row.stepDone'], '<row>: switched off for all users / this user. Read back: off');
say(/[^:|]+: start-up switched off\. Read back: off/, ['row.stepDone'], '<row>: start-up switched off. Read back: off');
say(/[^:|]+: already switched off\. Nothing to do\./, ['row.stepAlready'], '<row>: already switched off. Nothing to do.');
for (const [id, name] of [['edge-bg', 'Microsoft Edge'], ['widgets', 'Widgets'], ['effects', 'See-through windows and animations']]) {
  say(name + ': Windows did not accept this. Nothing changed.', [id + '.same']);
  say(name + ': this no longer matches this PC. Nothing changed.', [id + '.same']);
  say(name + ': Windows took part of this change and refused the rest. It is part-changed, and is in the undo record.', [id + '.changed', 'record.open']);
  say(name + ': Windows did not accept this. The setting is as it was; an empty registry key made for it could not be removed.', [id + '.same', 'keys.left']);
  // the rows of the result card
  say(name + ': Windows did not accept this, so nothing was changed and nothing is recorded.', [id + '.same']);
  say(name + ': Windows took part of this change, refused the rest, and would not take the first part back, so it is part-changed. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.', [id + '.changed', 'record.open', 'button.back']);
  say(name + ': Windows did not accept this, so the setting is as it was. An empty registry key that TM Toolset made for it could not be removed; it holds nothing and changes nothing. It is in the undo record on this PC: \u201cPut everything back\u201d tries again.', [id + '.same', 'keys.left', 'record.open', 'button.back']);
  say(name + ': Already switched off, so there was nothing to do.', [id + '.same']);
  // put back: left, because the person it was changed for is signed out
  say(name + ': This was changed for one person, and they are not signed in now. Sign in as that person, open TM Toolset and put it back again.', [id + '.changed', 'person.out']);
  // put back
  say(name + ': Already back as it was, so there was nothing to do.', [id + '.asWas']);
  say(name + ': The setting is already back as it was. An empty registry key that TM Toolset made for it could not be removed. It holds nothing and changes nothing.' + ' ' + RECORD_STAYS, [id + '.asWas', 'keys.left', 'record.open', 'button.back']);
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
say(/[^:|]+: Changed since we set it, by Windows or by someone else\. That is not ours to undo, so it was left alone\./, ['loose.only'], '<row>: Changed since we set it, by Windows or by someone else. That is not ours to undo, so it was left alone.');
say(/[^:|]+: (?:Startup boost|Staying on when closed): (?:back as it was|changed since we set it, by Windows or by someone else)\. (?:Startup boost|Staying on when closed): (?:back as it was|changed since we set it, by Windows or by someone else)\.(?: That is not ours to undo, so it was left alone\.)?/, ['loose.only'], '<row>: Startup boost: ... Staying on when closed: ... (each part of a setting, as read back)');

unsureOk = false;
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
say(RECORD_STAYS, ['record.open', 'button.back']);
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

// -- the result, the report and the Syncro note (result.js), where they speak of what was put back
// "The low-spec changes have been put back" is said of the whole run: never while an earlier Apply's changes are in place.
say(/The low-spec changes have been put back(?: \(\d+ left as (?:it is|they are)\))?, so no before-and-after figures are shown\./, ['run.back'], 'The low-spec changes have been put back[ ({n} left as it is / they are)], so no before-and-after figures are shown.');
say(/The low-spec changes made last have been put back(?: \(\d+ left as (?:it is|they are)\))?, but \d+ earlier changes? could not be put back, so no before-and-after figures are shown\./, ['last.back', 'earlier.inPlace', 'earlier.lastLost'], 'The low-spec changes made last have been put back[ ({n} left as it is / they are)], but {n} earlier change(s) could not be put back, so no before-and-after figures are shown.');
say(/The low-spec changes made last have been put back(?: \(\d+ left as (?:it is|they are)\))?, but \d+ earlier changes? ha(?:s|ve) not been put back, so no before-and-after figures are shown\./, ['last.back', 'earlier.inPlace'], 'The low-spec changes made last have been put back[ ({n} left as it is / they are)], but {n} earlier change(s) has / have not been put back, so no before-and-after figures are shown.');
say(/TM Toolset could not use the undo record for the (?:earlier change|\d+ earlier changes) when it last looked, so \u201cPut everything back\u201d does not undo (?:it|them)\. To undo (?:it|them), switch each setting back on by hand in Windows\./, ['earlier.lastLost'], 'TM Toolset could not use the undo record for the {n} earlier changes when it last looked, so \u201cPut everything back\u201d does not undo them. To undo them, switch each setting back on by hand in Windows.');
// (the same of the LAST Apply's own record, once the PC has said it cannot be used; after a put back, of what that put back left)
say(/TM Toolset could not use the undo record for (?:the change|the \d+ changes|the change that was left|the \d+ changes that were left|what was changed) when it last looked, so \u201cPut everything back\u201d does not undo (?:it|them)\. To undo (?:it|them), switch each setting back on by hand in Windows\./, ['lastLooked.lost', 'note.count', 'noted.changed', 'button.notThis'], 'TM Toolset could not use the undo record for the {n} changes [that were left] when it last looked, so \u201cPut everything back\u201d does not undo them. To undo them, switch each setting back on by hand in Windows.');
say(/The undo record for the (?:(?:other )?earlier change|(?:other )?\d+ earlier changes) was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo (?:it|them)\./, ['earlier.lastThere'], 'The undo record for the {n} earlier changes was on this PC when TM Toolset last looked: open Low-spec PC, press Refresh, then \u201cPut everything back\u201d to undo them.');
say('The readings were taken while the changes were in place, so they no longer describe this PC. For new figures, start again with a new before reading.', ['noted.backSome']);
say('The report lists what was changed and shows no before-and-after figures. It never fills the gap with a guess.', ['nothing']);
say(/\d+ low-spec changes? made, then put back(?: \(\d+ left as (?:it is|they are)\))?/, ['noted.backSome', 'last.left'], '{n} low-spec change(s) made, then put back[ ({n} left as it is / they are)] (the list of what was done)');
say(/\d+ earlier changes? that could not be put back/, ['earlier.inPlace', 'earlier.lastLost'], '{n} earlier change(s) that could not be put back (the list of what was done)');
say(/\d+ earlier changes? could not be put back: the undo record could not be used when TM Toolset last looked\. Switch (?:it|them) back by hand in Windows if (?:it is|they are) not wanted\./, ['earlier.inPlace', 'earlier.lastLost'], '{n} earlier change(s) could not be put back: the undo record could not be used when TM Toolset last looked. Switch them back by hand in Windows if they are not wanted. (the Syncro note)');
say(/\d+ earlier changes? not put back: the undo record was on the PC when TM Toolset last looked\./, ['earlier.inPlace', 'earlier.lastThere'], '{n} earlier change(s) not put back: the undo record was on the PC when TM Toolset last looked. (the Syncro note)');
say(/\d+ earlier changes? not put back/, ['earlier.inPlace'], '{n} earlier change(s) not put back (the list of what was done)');
say(/Later put back: \d+ put back(?:, \d+ already back as (?:it was|they were))?, \d+ left as (?:it is|they are)\./, ['noted.backSome', 'last.left'], 'Later put back: {n} put back[, {n} already back as it was / they were], {n} left as it is / they are. (the Syncro note; the counts are the put back\u2019s own)');
say(/Later put back: (?:all )?\d+ put back(?:, \d+ already back as (?:it was|they were))?\./, ['noted.backSome'], 'Later put back: [all] {n} put back[, {n} already back as it was / they were]. (the Syncro note, where the put back left nothing as it is)');
// (the record on the PC says it is put back, and main never got the list of what went back)
say('Later put back (how many went back was not recorded).', ['noted.backSome']);
say('No before-and-after figures: the changes were put back after the readings.', ['noted.backSome']);
// (the stick's memory of the Apply, in the past tense; never once the PC has said the record cannot be used)
say('Undo record was saved on the PC when the changes were made.', ['record.wasSaved']);
// (what the PC last said of the last Apply's record, as a memory, with what to do)
say(/The undo record for (?:it|them|what was left|what was changed) could not be used when TM Toolset last looked\. Switch (?:it|them) back by hand in Windows if (?:it is|they are) not wanted\./, ['lastLooked.lost', 'noted.changed'], 'The undo record for them / what was left could not be used when TM Toolset last looked. Switch them back by hand in Windows if they are not wanted. (the Syncro note, of the last Apply)');
// -- the lines the customer's report takes (result.js report.whatWeDid): counts of what is still switched off
say(/We switched off \d+ things? this computer does not need\./, ['report.count'], 'We switched off {n} thing(s) this computer does not need.');
say(/Earlier in this visit we switched off \d+ other things? this computer does not need\./, ['earlier.inPlace'], 'Earlier in this visit we switched off {n} other thing(s) this computer does not need.');
say('Microsoft Edge now says \u201cManaged by your organisation\u201d in its settings. That is the setting we made, not a fault.', ['edge-bg.changed']);
say('System Restore point made first.', ['rp.wasMade']);
say(/Low-spec PC: \d+ changes? made(?:, \d+ could not be made)?\./, ['nothing'], 'Low-spec PC: {n} change(s) made[, {n} could not be made]. (the Syncro note; counts from the stick)');
say(/Done on this PC: (?!not known)(?:\d+ low-spec changes?)?/, ['nothing'], 'Done on this PC: [{n} low-spec change(s)] (the list of what was done; counts from the stick)');

say(/nothing that TM Toolset recorded\./, ['stick.noApply'], 'Done on this PC: nothing that TM Toolset recorded. (the stick holds no Apply for this run)');

// -- an Apply that went through (index.js apply)
say(/\b0 changes made\./, ['chosen.same'], '0 changes made.');
say(/\b[1-9]\d* changes? made\./, ['chosen.changed'], '{n} change(s) made.');
say(/\b\d+ could not be made\./, ['nothing'], '{n} could not be made. (a count; each such row has its own line)');
say('None of the chosen changes were made.', ['chosen.same']);
// (the Apply's own reply: the restore point has only just been made)
say('The undo record is saved on this PC, and a System Restore point was made at {time}.', ['record.saved', 'rp.ours']);
say('The undo record is saved on this PC.', ['record.saved']);
// (the stick's own note of the Apply, where the PC's records have not been read: said in the past tense)
say('The undo record was saved on this PC when the changes were made.', ['record.wasSaved']);
// (any later line: the restore point is known only from the stick's note, so it is there to use only "if Windows still has it")
say('A System Restore point was made at {time}. It can be used only if Windows still has it.', ['rp.wasMade']);
say('A System Restore point was made at {time}.', ['rp.ours']);

// -- a lost undo record (index.js lostRecord)
say('The undo record could not be kept on this PC part way through: the Windows drive may be full, or the folder C:\\ProgramData\\TM Toolset was removed.', ['nothing']);
say(/(?:The change already made was|The \d+ changes already made were) put straight back, so nothing is changed now\./, ['pc.asOriginal'], 'The change(s) already made was/were put straight back, so nothing is changed now.');
say('Nothing had been changed yet, so nothing is changed now.', ['pc.asOriginal']);
say(/(?:The change already made was|The \d+ changes already made were) put straight back, so every setting you chose is as it was\./, ['chosen.same'], 'The change(s) already made was/were put straight back, so every setting you chose is as it was.');
say('Nothing had been changed yet, so every setting you chose is as it was.', ['chosen.same']);
say(/An empty registry key that TM Toolset made for (?:one setting|\d+ settings|it) could not be removed\. It holds nothing and changes nothing\./, ['keys.left'], 'An empty registry key that TM Toolset made for one setting / {n} settings / it could not be removed. It holds nothing and changes nothing.');
say('A record of it was kept: \u201cPut everything back\u201d tries again.', ['record.open', 'button.back']);
say('The System Restore point had already been made.', ['rp.ours']);
// (System Restore was asked to go off again afterwards, and Windows will not say whether it did: the restore point may have gone with it)
say('A System Restore point had already been made. It can be used only if Windows still has it.', ['rp.madeNow', 'sr.askedOffNow', 'sr.wontSay']);
say(/(?:One setting|\d+ settings) switched off by an earlier run (?:was|were) put back as well, because TM Toolset could no longer read the undo record for (?:it|them) on this PC\./, ['earlier.unreadable'], 'One setting / {n} settings switched off by an earlier run was/were put back as well, because TM Toolset could no longer read the undo record for it/them on this PC.');
say('An undo record from an earlier run is still on this PC: \u201cPut everything back\u201d undoes what that run changed.', ['earlier.there', 'button.back']);
say('Check the Windows drive has free space, press Refresh, then choose again.', ['nothing']);
say(/TM Toolset put the changes straight back, but Windows would not take (?:this one|these) back: [^.]+\./, ['chosen.changed'], 'TM Toolset put the changes straight back, but Windows would not take this one / these back: <names>.');
say(/A record of (?:it|them) was kept: press Refresh, then \u201cPut everything back\u201d to try again\./, ['record.open', 'button.back'], 'A record of it/them was kept: press Refresh, then \u201cPut everything back\u201d to try again.');
say(/No record of (?:it|them) could be kept, so switch (?:it|them) back on by hand in Windows\./, ['record.none'], 'No record of it/them could be kept, so switch it/them back on by hand in Windows.');

// -- changes the stick notes as not put back, whose undo record this PC no longer offers (index.js lostText)
// Each sentence comes twice: without a restore point, and with the one the stick has noted for those
// changes, which is offered only "if Windows still has it" and never once a put back has answered
// that System Restore is off. "Put everything back cannot / will not" is said only while the button
// is not offered for that record.
// Which changes: all that Apply made ("the 2 changes TM Toolset made"), or, after a put back that
// left some, only those ("the 1 change left of the 2 TM Toolset made"). The count is a claim ('note.count').
const WHAT = (who) => '(?:the change ' + who + ' made|the \\d+ changes ' + who + ' made|the \\d+ changes? left of the \\d+ ' + who + ' made|what ' + who + ' changed)';
const WHEN = ' on this PC at \\d\\d:\\d\\d on \\d{1,2} [A-Z][a-z]{2} \\d{4}';
const NOTED = 'The undo record for ' + WHAT('TM Toolset') + WHEN;
const BY_HAND = ' To undo (?:it|them), switch each setting back on by hand in Windows';
const RP_NOTED = ', or use the System Restore point made (?:at \\d\\d:\\d\\d|before the changes), if Windows still has it';
for (const [mid, fact, name] of [
  [' can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo (?:it|them), and TM Toolset cannot tell what is still switched off\\.', 'earlier.gone', 'can no longer be found on this PC, so \u201cPut everything back\u201d cannot undo them, and TM Toolset cannot tell what is still switched off.'],
  [' is still on this PC, but it has been changed and can no longer be trusted, so \u201cPut everything back\u201d will not use it\\.', 'earlier.damaged', 'is still on this PC, but it has been changed and can no longer be trusted, so \u201cPut everything back\u201d will not use it.'],
  [' is still on this PC, but it could have been written by someone other than an administrator, so \u201cPut everything back\u201d will not use it\\.', 'earlier.unsafe', 'is still on this PC, but it could have been written by someone other than an administrator, so \u201cPut everything back\u201d will not use it.'],
]) {
  const full = 'The undo record for the {n} changes TM Toolset made on this PC at {time} on {date} ' + name + ' To undo them, switch each setting back on by hand in Windows';
  say(new RegExp(NOTED + mid + BY_HAND + RP_NOTED + '\\.'), [fact, 'note.count', 'button.notThis', 'rp.wasMade'], full + ', or use the System Restore point made at {time}, if Windows still has it.');
  say(new RegExp(NOTED + mid + BY_HAND + '\\.'), [fact, 'note.count', 'button.notThis'], full + '.');
}
// -- an earlier Apply of the same run that TM Toolset has no note of putting back (index.js earlierSaid)
say(new RegExp(NOTED + ' is on this PC, and (?:they have|it has) not been put back: press \u201cPut everything back\u201d again to undo (?:it|them)\\.'),
  ['earlier.open', 'note.notBack', 'note.count', 'button.this'], 'The undo record for the {n} changes TM Toolset made on this PC at {time} on {date} is on this PC, and they have not been put back: press \u201cPut everything back\u201d again to undo them.');
const NO_NOTE = 'TM Toolset has no note of putting back ' + WHAT('it') + WHEN;
const LAST_LOOK = ', and when it last looked the undo record for (?:it|them) could not be used\\. Press Refresh to look again\\.';
say(new RegExp(NO_NOTE + LAST_LOOK + BY_HAND + RP_NOTED + '\\.'), ['note.notBack', 'note.count', 'lastLooked.lost', 'rp.wasMade'],
  'TM Toolset has no note of putting back the {n} changes it made on this PC at {time} on {date}, and when it last looked the undo record for them could not be used. Press Refresh to look again. To undo them, switch each setting back on by hand in Windows, or use the System Restore point made at {time}, if Windows still has it.');
say(new RegExp(NO_NOTE + LAST_LOOK + BY_HAND + '\\.'), ['note.notBack', 'note.count', 'lastLooked.lost'],
  'TM Toolset has no note of putting back the {n} changes it made on this PC at {time} on {date}, and when it last looked the undo record for them could not be used. Press Refresh to look again. To undo them, switch each setting back on by hand in Windows.');
say(new RegExp(NO_NOTE + '\\. Press Refresh: if the undo record for (?:it|them) can be read, \u201cPut everything back\u201d undoes (?:it|them)\\.'), ['note.notBack', 'note.count'],
  'TM Toolset has no note of putting back the {n} changes it made on this PC at {time} on {date}. Press Refresh: if the undo record for them can be read, \u201cPut everything back\u201d undoes them.');
// -- the status line, where the record is there and did not read, or could not be looked for (index.js applyLine)
say('TM Toolset could not read it just now (another program may have it open). Press Refresh in a moment.', ['record.busy']);
say('TM Toolset could not check that it is still there just now. Press Refresh to try again.', ['record.unlooked']);

// -- put back refused before anything is written (index.js putBack: lowspec.ps1 checks the record first)
say('The undo record can no longer be found on this PC, so TM Toolset cannot put these changes back, and cannot tell what is still switched off. Nothing was put back. To undo them, switch each setting back on by hand in Windows, or use a System Restore point from before the changes, if Windows has one.', ['earlier.gone', 'pb.unwritten']);
say('TM Toolset could not read the undo record on this PC just now (another program may have it open), so nothing was put back. Wait a moment, then press \u201cPut everything back\u201d again.', ['record.busy', 'pb.unwritten', 'button.back']);
say('The undo record on this PC could have been written by someone other than an administrator, so TM Toolset will not act on it. Nothing was put back. The settings can be switched back by hand in Windows.', ['earlier.unsafe', 'pb.unwritten']);
say('The undo record on this PC has been changed and can no longer be trusted, so nothing was put back. The settings can be switched back by hand in Windows.', ['earlier.damaged', 'pb.unwritten']);
say('That undo record has already been put back, so nothing was changed. Anything switched since then is the customer\u2019s own choice. Press Refresh to see how things are now.', ['record.back', 'pb.unwritten']);
say('That undo record was not found on this PC, or has already been put back. Open Low-spec PC again, then try once more.', ['record.goneOrBack']);
// -- put back that never answered, or stopped part way (index.js backNoAnswer): what the list read afterwards showed
// (these are what is said INSTEAD of counts: they say that the outcome is not known, and what to do)
unsureOk = true;
const HEARD = '(?:TM Toolset did not hear back from Windows|Putting back stopped with an error part way)';
say(new RegExp(HEARD + ', so some of the settings may have been put back and some not\\. The undo record is still on this PC: press \u201cPut everything back\u201d again to finish\\. Anything already back is left alone\\.'), ['earlier.open', 'button.back'], '<no answer / an error>, so some of the settings may have been put back and some not. The undo record is still on this PC: press \u201cPut everything back\u201d again to finish. Anything already back is left alone.');
say(new RegExp(HEARD + ', but the undo record on this PC now says it has been put back\\. TM Toolset did not get the list of what went back, so check it: restart the PC, then press Refresh to see what is switched off now\\.'), ['record.back'], '<no answer / an error>, but the undo record on this PC now says it has been put back. TM Toolset did not get the list of what went back, so check it: restart the PC, then press Refresh to see what is switched off now.');
say(new RegExp(HEARD + ', and the undo record is no longer on this PC, so TM Toolset cannot tell what was put back\\. Press Refresh to see what is switched off now; anything still off can be switched on by hand in Windows\\.'), ['earlier.gone'], '<no answer / an error>, and the undo record is no longer on this PC, so TM Toolset cannot tell what was put back. Press Refresh to see what is switched off now; anything still off can be switched on by hand in Windows.');
say(new RegExp(HEARD + ', and TM Toolset could not read the undo record on this PC just now, so it cannot tell what was put back\\. Press Refresh to look again; anything still off can be switched on by hand in Windows\\.'), ['record.notRead'], '<no answer / an error>, and TM Toolset could not read the undo record on this PC just now, so it cannot tell what was put back. Press Refresh to look again; anything still off can be switched on by hand in Windows.');
unsureOk = false;
// -- the check after a restart (index.js startEffects)
say('The undo record can no longer be found on this PC, so this was not checked, and who is signed in was not checked either. The changes cannot be put back from here: to undo them, switch each setting back on by hand in Windows, or use a System Restore point from before the changes, if Windows has one.', ['earlier.gone']);
say('The undo record on this PC could not be read, so this was not checked, and who is signed in was not checked either.', ['record.notRead']);
// -- an Apply that never answered, or stopped with an error (index.js noAnswer): what the list read afterwards showed
unsureOk = true;
say(/(?:TM Toolset did not hear back from Windows\. It|The changes stopped with an error\. TM Toolset) looked again: there is no new undo record on this PC, and TM Toolset changes no setting before that record is saved\./, ['store.noNew'], '<no answer / an error>. It looked again: there is no new undo record on this PC, and TM Toolset changes no setting before that record is saved.');
say(/(?:TM Toolset did not hear back from Windows|The changes stopped with an error), and TM Toolset could not read the undo records on this PC just now, so it cannot tell whether any of the changes were made\. Press Refresh to look again: if an undo record was started and can be read, Low-spec PC offers \u201cPut everything back\u201d\./, ['store.notWhole'], '<no answer / an error>, and TM Toolset could not read the undo records on this PC just now, so it cannot tell whether any of the changes were made. Press Refresh to look again: if an undo record was started and can be read, Low-spec PC offers \u201cPut everything back\u201d.');
say('Press Refresh to see how each setting is now, then choose again.', ['nothing']);
say(/(?:The changes stopped with an error part way, so some of them may have been made\.|TM Toolset did not hear back from Windows, so some of the changes may have been made\.) The undo record is on this PC\. Press Refresh to see what is switched off now, or \u201cPut everything back\u201d to undo it\./, ['new.open', 'button.back'], '<no answer / an error>, so some of the changes may have been made. The undo record is on this PC. Press Refresh to see what is switched off now, or \u201cPut everything back\u201d to undo it.');
say('Whether a System Restore point was made, or System Restore switched on for one, is not known: look in Control Panel, System, System protection.', ['nothing']);
unsureOk = false;
// -- an Apply refused at its first save because of whose the folder is (nothing is ever written before the record)
say('The folder C:\\ProgramData\\TM Toolset on this PC was not made by an administrator, or is a link to somewhere else, so TM Toolset will not keep undo records in it. Nothing was changed. Look at what is in that folder; if nothing in it is wanted, delete the folder, then try again.', ['folder.theirs', 'apply.nothing']);

// -- put back (index.js putBack)
say(/\b\d+ settings? put back\.(?: \d+ left as (?:it is|they are)\.)?/, ['nothing'], '{n} setting(s) put back. [{n} left as it is / they are.] (counts; each row has its own line)');
say('From the undo record on this PC, made on {date}.', ['record.readNow']);
say('From the undo record on this PC.', ['record.readNow']);
say('Restart to finish.', ['nothing']);
say('The undo record stays on this PC, so what was left can be put back another time. Sort out what each row says, then press \u201cPut everything back\u201d again.', ['record.open', 'button.back']);

// -- the gate (round six): the outcome of the last Apply or put back is not known (result.js unsureText; index.js gated, GATE_FIRST)
// Said in place of every count, per-setting line, "made", "put back" and "nothing was changed",
// on the page, in the result, the customer's report, the Syncro note and the job step note.
unsureOk = true;
say('TM Toolset does not know what is changed on this PC. No before-and-after figures are shown.', ['unsure']);
say('TM Toolset does not know what is changed on this PC.', ['unsure']);
say(/It did not get Windows\u2019 full answer when the changes were being (?:made|put back), and has not read this PC in full since\. In Low-spec PC, press Refresh to read this PC again\. If \u201cPut everything back\u201d is offered, press it (?:to undo what was changed|again to finish)\./, ['unsure'], 'It did not get Windows\u2019 full answer when the changes were being made / put back, and has not read this PC in full since. In Low-spec PC, press Refresh to read this PC again. If \u201cPut everything back\u201d is offered, press it to undo what was changed / again to finish.');
say(/Low-spec PC: what is changed on this PC is not known\. TM Toolset did not get Windows\u2019 full answer when the changes were being (?:made|put back), and has not read the PC in full since\. Read it again in Low-spec PC \(Refresh\) before relying on this job\u2019s notes\./, ['unsure'], 'Low-spec PC: what is changed on this PC is not known. TM Toolset did not get Windows\u2019 full answer when the changes were being made / put back, and has not read the PC in full since. Read it again in Low-spec PC (Refresh) before relying on this job\u2019s notes. (the Syncro note)');
say('We may have changed some settings on this computer to help it run better. Our tool could not confirm which of them are in place when this report was made, so no figures are shown.', ['unsure']);
say('Done on this PC: not known until TM Toolset has read this PC again.', ['unsure']);
say('TM Toolset does not yet know what its last attempt changed on this PC, so it will not change anything more. Press Refresh to read this PC again, then choose again.', ['unsure']);
// (a before or an after reading asked for while that is so: index.js GATE_READING)
say('TM Toolset does not yet know what its last attempt changed on this PC, so a reading taken now could not be used as a before or an after reading. Press Refresh in Low-spec PC to read this PC again, then take the reading.', ['unsure']);
unsureOk = false;
// -- before-and-after figures (result.js, with both readings fair): the before reading was taken while
// main knew what was changed, and what is counted as done between the readings was made after it
say(/Done between the two readings: /, ['figures.known', 'between.made'], 'Done between the two readings: (the list of what was done, where both readings are on show)');
say(/At idle, before and after: (?:[^.]|\.\d)*\./, ['figures.known'], 'At idle, before and after: {figures}. (the Syncro note)');
say(/Since (?:the before reading|it came in)(?: \(the whole [^)]*\))?: /, ['figures.known'], 'Since the before reading / it came in: (the result\u2019s headline, where both readings are on show)');
say('Both readings were fair, and no gap was bigger than you get from reading the same PC twice.', ['figures.known']);
say('Both readings were fair.', ['figures.known']);
say(/Switched off \d+ background extras? this computer can do without: [^.]+\. (?:It|All of them) can be switched back on; just ask\./, ['figures.known', 'noted.changed'], 'Switched off {n} background extra(s) this computer can do without: {names}. It / All of them can be switched back on; just ask. (the customer\u2019s lines, where both readings are on show)');
// -- changes of an earlier Apply that are not put back, on the page after a new before reading (index.js status)
say(/\b\d+ earlier changes? not put back\./, ['earlier.inPlace'], '{n} earlier change(s) not put back. (the card on the page, after a new before reading)');
say('No more changes were chosen this time. The after reading will show what the rest of the work did.', ['nothing']);

// Everything else in this table states something about the PC (a count, a setting, "made", "put
// back", "nothing was changed", what the undo record is): none of it may be said while the
// outcome of the last call is not known.
// (nor a step line that says "nothing was changed", "none were made" or "put straight back")
const STATES = /Nothing was changed|None of the chosen changes were made|nothing is changed now|put straight back/;
SAID.forEach((row, i) => { if ((!UNSURE_OK.has(i) || STATES.test(row.name)) && !row.needs.includes('sure') && !row.needs.includes('unsure')) row.needs = row.needs.concat(['sure']); });

// ---- no sentence on these subjects outside the table ----------------------------------
// What is left of a message once every sentence above is taken out must not
// speak of any of this.
const CLAIM = /System Restore|restore point|undo record|\brecord\b|registry key|\bnothing\b|put (?:straight )?back|switched|as it was|left on|still on|\bis on\b|\bis off\b|how often|by hand|changed|Windows (?:would|will|did)|no longer|trusted|administrator|could not (?:read|check)|just now/i;

// ---- what MUST be said -----------------------------------------------------------------
// when(f, w): the case this must be said in. re: what must then be found, in the
// reply alone (where: 'reply') or in the reply, the log and the status line
// together; with no re there is nothing to find, and the rule fails whenever
// its "when" holds.
const MUST = [
  { act: true, sr: true, name: 'System Restore is on now and was off before: the reply or the log speaks of System Restore', re: /System Restore/, when: (f) => !f.loose && f.t.sr === true && f.t0.sr === false },
  { act: true, sr: true, name: 'System Restore is on now, was off before, and no undo record is kept: the reply itself speaks of it', where: 'reply', re: /System Restore/, when: (f) => !f.loose && f.t.sr === true && f.t0.sr === false && !f.recordOpen },
  { act: true, sr: true, name: 'the one-a-day setting is not as it was: the reply says so', where: 'reply', re: /how often a restore point may be made/, when: (f) => !f.loose && f.t.freq !== f.t0.freq },
  { name: 'an undo record of this Apply is open on the PC: \u201cPut everything back\u201d is offered', when: (f, w) => !f.loose && f.recordOpen && w.offered === false },
  { act: true, name: 'a chosen setting is still changed and no undo record holds it: the reply says to switch it back by hand', where: 'reply', re: /by hand in Windows/, when: (f) => !f.loose && !f.chosenSame && !f.recordOpen && !f.earlierThere },
  { name: 'an earlier Apply\u2019s undo record has gone and something it changed is still changed: the reply or the status line says the record can no longer be found', re: /can no longer be found on this PC/, when: (f) => f.earlierGone === true && f.earlierLeft === true },
  // ---- the record-state sweep: one undo record, as the stick's note of changes not put back
  { name: 'the record is whole on the PC and not put back: \u201cPut everything back\u201d is offered', when: (f, w) => f.rec === true && w.offered === false && (f.T.file || f.T.spare) && f.T.same && f.T.trusted && !f.T.held && !f.T.closed },
  { name: 'the record\u2019s file (or a spare copy) is on the PC and not put back: pressing \u201cPut everything back\u201d asks the script, which checks it again', when: (f, w) => f.rec === true && w.asked === false && (f.T.file || f.T.spare) && !f.T.closed },
  { name: 'Windows said the record is not there: the line the status keeps says it can no longer be found, and put back is not offered for it', re: /can no longer be found on this PC/, when: (f, w) => f.rec === true && !w.noteIsB && w.status.length > 0 && !f.T.file && !f.T.spare && absentRead(f) },
  { name: 'the record is there and does not read as a record: the line the status keeps says it can no longer be trusted', re: /can no longer be trusted/, when: (f, w) => f.rec === true && !w.noteIsB && w.status.length > 0 && FACTS['earlier.damaged'].test(f) },
  { name: 'the record is there and its folder or file is not confirmed administrators-only: the line the status keeps says so', re: /other than an administrator/, when: (f, w) => f.rec === true && !w.noteIsB && w.status.length > 0 && !f.aRead && FACTS['earlier.unsafe'].test(f) },
  // ---- the whole-run sweep: what may never be said, and what must be, at every moment of a run
  // (never: a rule that fails when its "when" holds and the words are found, anywhere on screen)
  { name: 'a put back has answered that System Restore is off (so Windows holds no restore point): nothing on screen names a restore point as made or as there to use', never: /System Restore point (?:was )?made|restore point made at|System Restore point made first/, when: (f) => f.seq === true && f.srOffTold === true },
  { name: 'no restore point of TM Toolset\u2019s is on the PC: none is named without \u201cif Windows still has it\u201d', never: /System Restore point made (?:at \d\d:\d\d|before the changes)(?!, if Windows still has it)|and a System Restore point was made at/, when: (f) => f.seq === true && f.t.mine === 0 },
  { name: 'a setting an earlier Apply of this run changed is still changed: \u201cThe low-spec changes have been put back\u201d is not said of the run', never: /The low-spec changes have been put back/, when: (f) => f.seq === true && f.inPlace.earlier > 0 },
  { name: 'a setting an earlier Apply of this run changed is still changed: the result (headline, list of what was done, Syncro note) says how many earlier changes are not put back', where: 'result', re: /\d+ earlier changes? (?:that could not be put back|could not be put back|not put back|ha(?:s|ve) not been put back)/, when: (f, w) => f.seq === true && f.sure !== false && f.inPlace.earlier > 0 && !!(w.extra && w.extra.result && w.extra.result.length) },
  { name: 'a setting an earlier Apply of this run changed is still changed, and the last Apply is put back or the earlier record cannot be used: the status line (or the card) speaks of the earlier changes', where: 'screen', re: /(?:TM Toolset|it) (?:made|changed) on this PC at \d\d:\d\d/, when: (f, w) => f.seq === true && f.sure !== false && f.inPlace.earlier > 0 && w.status.length > 0 && (f.notedWhole === true || f.early.lost > 0) },
  // ---- the last Apply's own record, once the PC has said it cannot be used
  { name: 'the PC last said the last Apply\u2019s undo record is gone, damaged or not administrators-only: nothing on screen says that record was saved', never: /Undo record (?:was )?saved on the PC|The undo record (?:is|was) saved on this PC/, when: (f) => f.seq === true && LOST_SEEN.includes(f.notedSeen) },
  { name: 'the PC last said the last Apply\u2019s undo record is gone, damaged or not administrators-only, and a setting it changed is still changed: the Syncro note says so, and to switch it back by hand', where: 'result', re: /could not be used when TM Toolset last looked\. Switch (?:it|them) back by hand in Windows/, when: (f, w) => f.seq === true && f.sure !== false && LOST_SEEN.includes(f.notedSeen) && f.inPlace.noted > 0 && !!(w.extra && w.extra.result && w.extra.result.length) },
  { name: 'the PC last said the last Apply\u2019s undo record is gone, damaged or not administrators-only, and a setting it changed is still changed: the result tells the technician \u201cPut everything back\u201d does not undo it, and what to do', where: 'result', re: /so \u201cPut everything back\u201d does not undo (?:it|them)\. To undo (?:it|them), switch each setting back on by hand in Windows/, when: (f, w) => f.seq === true && f.sure !== false && LOST_SEEN.includes(f.notedSeen) && f.inPlace.noted > 0 && !!(w.extra && w.extra.result && w.extra.result.length) },
  // ---- counts: what is still switched off is counted wherever the run is summed up
  { name: 'a setting TM Toolset changed in this run is still changed: the lines for the customer\u2019s report say how many things were switched off', where: 'report', re: /switched off \d+ (?:other )?things? this computer does not need|Switched off \d+ background extras? this computer can do without/, when: (f, w) => f.seq === true && f.sure !== false && f.inPlace.noted + f.early.n > 0 && !!(w.extra && w.extra.result && w.extra.result.length) },
  { name: 'a put back of the last Apply left a setting changed: nothing says its changes were put back without saying how many were left', never: /low-spec changes? made, then put back(?! \()|The low-spec changes(?: made last)? have been put back(?! \()/, when: (f) => f.seq === true && f.notedPb === true && f.inPlace.noted > 0 },
  // ---- the gate (round six): after a call whose answer main never got, until the PC has been read in full
  { name: 'the outcome of the last Apply or put back is not known: nothing on screen states a count, a setting, \u201cmade\u201d, \u201cput back\u201d or \u201cnothing was changed\u201d as fact', never: /\d+ (?:low-spec |earlier )?changes? (?:made|not put back|that could not|could not be put back)|switched off \d+|\d+ settings? put back|\d+ put back|The low-spec changes(?: made last)? have been put back|Nothing was changed|nothing is changed now|No changes were made|Managed by your organisation|\d+ left as|nothing that TM Toolset recorded/, when: (f) => f.seq === true && f.sure === false },
  { name: 'the outcome of the last Apply or put back is not known: the page says so, and what to do', where: 'screen', re: /TM Toolset does not know what is changed on this PC\.[^]*press Refresh to read this PC again/, when: (f, w) => f.seq === true && f.sure === false && w.gated !== undefined },
  { name: 'the outcome of the last Apply or put back is not known: the result says so, shows no figures, and the Syncro note says so', where: 'result', re: /TM Toolset does not know what is changed on this PC\. No before-and-after figures are shown\.[^]*Low-spec PC: what is changed on this PC is not known\./, when: (f) => f.seq === true && f.sure === false },
  { name: 'the outcome of the last Apply or put back is not known: the lines for the customer\u2019s report say only that it could not be confirmed', where: 'report', re: /^We may have changed some settings on this computer to help it run better\. Our tool could not confirm which of them are in place when this report was made, so no figures are shown\.$/, when: (f, w) => f.seq === true && f.sure === false && !!(w.extra && w.extra.report) },
  { name: 'the PC has been read in full since the last call (or its full answer came): nothing on screen still says the outcome is not known', never: /does not know what is changed on this PC|what is changed on this PC is not known|could not confirm which of them are in place|does not yet know what its last attempt changed/, when: (f) => f.seq === true && f.sure === true }
,
  // ---- round six, second set: held to the PC itself, whatever main has noted
  // (f.inPlace.truth: how many settings that any Apply of this run wrote, answered or not, do not hold what they held before TM Toolset changed anything)
  { name: 'a setting an Apply of this run changed is still changed, and main knows what is changed (it got the full answer, or has read the PC since): \u201cnothing that TM Toolset recorded\u201d is not said', never: /nothing that TM Toolset recorded/, when: (f) => f.seq === true && f.sure !== false && !!f.inPlace && f.inPlace.truth > 0 },
  { name: 'a setting an Apply of this run changed is still changed, and main knows what is changed: the lines for the customer\u2019s report say that something was switched off', where: 'report', re: /[Ss]witched off \d+/, when: (f, w) => f.seq === true && f.sure !== false && !!f.inPlace && f.inPlace.truth > 0 && !!(w.extra && w.extra.result && w.extra.result.length) },
  { name: 'the before reading was taken while TM Toolset did not know what was changed on this PC: no before-and-after figure is shown from it', never: /Done between the two readings|At idle, before and after|Since the before reading|Both readings were fair/, when: (f) => f.seq === true && f.beforeSure === false }
];

module.exports = { SAID, FACTS, MUST, CLAIM };
