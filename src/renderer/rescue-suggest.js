'use strict';

// TM Rescue home: which job tile gets the "Suggested first" tag, from the
// ticket's subject. A plain keyword match, nothing clever: it only suggests,
// every tile still works. Pure function, no DOM, no IPC.
//
// Loaded by a <script> tag before rescue-ui.js as window.TMRescueSuggest; the
// tests require the same file.
//
// Order matters: a subject such as "Laptop won't start, save files first"
// suggests getting the files off before repairing start-up, because a repair
// can make files harder to get back.
(function (root) {
  const RULES = [
    { job: 'files', re: /\b(files?|data|photos?|pictures?|documents?|docs|recover\w*|back ?up|save|copy|transfer|migrat\w*)\b/ },
    { job: 'virus', re: /\b(virus\w*|malware|infect\w*|ransom\w*|scam\w*|hack\w*|pop-?ups?|trojan|spyware|adware)\b/ },
    { job: 'wipe', re: /\b(wipe|wiping|erase|erasing|recycl\w*|dispos\w*|selling|sell|scrap\w*|data destruction)\b/ },
    { job: 'password', re: /\b(password|passcode|locked out|forgot\w*|can'?t log ?in|cannot log ?in|pin)\b/ },
    { job: 'boot', re: /\b(won'?t (start|boot|load)|will not (start|boot|load)|not (starting|booting|loading)|doesn'?t (start|boot)|no boot|boot\w*|start-?up|startup|bsod|blue screen|stuck on|automatic repair|black screen|inaccessible)\b/ },
    { job: 'drive', re: /\b(drive|disk|ssd|hdd|nvme|clicking|smart|bad sectors?)\b/ },
    { job: 'hardware', re: /\b(slow|overheat\w*|hot|freez\w*|crash\w*|shuts? (down|off)|turns? off|noise|noisy|fan|memory|ram|test|diagnos\w*|random(ly)? restart\w*)\b/ },
  ];
  const JOBS = RULES.map((r) => r.job);

  // The one job to suggest first, or '' when nothing matches.
  function suggest(subject) {
    const s = String(subject == null ? '' : subject).toLowerCase().replace(/[’`]/g, "'").slice(0, 500);
    if (!s.trim()) return '';
    for (const r of RULES) if (r.re.test(s)) return r.job;
    return '';
  }

  const api = Object.freeze({ suggest, JOBS });
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.TMRescueSuggest = api;
})(typeof window !== 'undefined' ? window : null);
