'use strict';
// Low-spec PC: every number the feature judges by, in one place.
//
//   BANDS    where "Low" and "Borderline" start (the owner-approved Notes)
//   READING  how an idle reading is timed, and what counts as quiet or busy
//   SAME     how small a gap is called "about the same". PROVISIONAL: a first
//            guess, not yet measured on real PCs. Change them here only.
//
// Nothing here is read from the page or from a file on the customer's PC.

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

const BANDS = Object.freeze({
  // Low-spec if any one is true.
  lowMemGB: 4,               // memory of 4 GB or less
  lowThreads: 2,             // a processor with 2 threads or fewer
  lowEmmcGB: 64,             // Windows on eMMC or SD-card storage of 64 GB or less (maker's GB)
  lowFreePct: 10,            // the Windows drive under 10% free
  lowFreeGB: 10,             // ... or under 10 GB free
  // Borderline if none of those, but any one of these.
  borderMemGB: 8,            // memory over 4 GB and up to 8 GB
  borderCores: 2,            // a 2-core processor
  slowThreads: 4,            // up to 4 threads on a slow or low-power chip
  slowMHz: 2000,             // slower than 2.0 GHz
  smallDriveGB: 128,         // a Windows drive under 128 GB (maker's GB)
  borderFreePct: 15,         // under 15% free
  borderFreeGB: 20,          // ... or under 20 GB free
  // A "128 GB" drive is a little over or under 128,000,000,000 bytes: half a
  // GB of slack, so a drive sold as 128 GB is never called "under 128 GB".
  sizeSlackGB: 0.5,
});

const READING = Object.freeze({
  tickMs: 2000,              // one processor and memory reading every 2 seconds
  settleMs: 10 * 60 * 1000,  // 10 minutes from sign-in
  quietMs: 60 * 1000,        // then quiet for 60 seconds
  windowMs: 3 * 60 * 1000,   // then 3 minutes with the keyboard and mouse untouched
  limitMs: 30 * 60 * 1000,   // 30 minutes after sign-in it stops and shows no figure
  startGapMs: 30 * 60 * 1000, // Windows must have started no more than this long before sign-in
  // "Quiet": the averages over the last quietMs. PROVISIONAL.
  quietCpuPct: 25,
  quietDiskPct: 60,
  // A known Windows job counts as busy from this share of the processor,
  // averaged over the last quietMs. PROVISIONAL.
  busyUpdatesPct: 3,
  busyAntivirusPct: 5,
  busyIndexerPct: 3,
  listFreshMs: 15000,        // a program list older than this is not trusted
  gapMs: 30000,              // no reading for this long: the PC slept or stalled, start the wait again
  minCpuSamples: 60,         // a 3-minute window needs at least this many processor readings
  minDiskSamples: 30,        // ... and this many disk readings (the reader ticks every 3 seconds)
  fairEveryMs: 30000,        // while a PowerShell-read cause blocks, look again this often
  inputSlackMs: 1500,
});

// PROVISIONAL: a first guess, not yet proven. They will be set from real PCs.
const SAME = Object.freeze({
  provisional: true,
  memGB: 0.2,
  cpuPoints: 3,
  diskPoints: 10,
  processes: 10,
  startSec: 15,
  muchDiskPoints: 20,        // a disk gap this big reads "Much less busy"
  memChangedGB: 0.5,         // usable memory differs by this much: memory was fitted or removed
});

module.exports = { BANDS, READING, SAME, GIB, MIB };
