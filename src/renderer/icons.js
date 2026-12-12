'use strict';

// Shared line icons in the same style as the sidebar nav (24px grid, 2px
// stroke, round caps). Replaces the colour emoji the app used to show.
// Built with createElementNS from static path data, so it is CSP-safe and
// never parses markup.
//
//   TMIcon('drive')                -> <svg class="tm-ico">
//   TMIcon('bug', 'tm-ico--sm')    -> extra class (14px)
//   TMIcon.label('pin', 'Saved…')  -> <span class="tm-ico-label"> icon + text
(function () {
  // Each icon: list of [tag, {attrs}].
  const L = (x1, y1, x2, y2) => ['line', { x1, y1, x2, y2 }];
  const Pth = (d) => ['path', { d }];
  const ICONS = {
    drive: [L(22, 12, 2, 12), Pth('M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'), L(6, 16, 6.01, 16), L(10, 16, 10.01, 16)],
    memory: [Pth('M6 19v-3'), Pth('M10 19v-3'), Pth('M14 19v-3'), Pth('M18 19v-3'), Pth('M8 11V9'), Pth('M16 11V9'), Pth('M12 11V9'), Pth('M2 15h20'), Pth('M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.837V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.1a2 2 0 0 0 0-3.837Z')],
    puzzle: [Pth('M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z')],
    chip: [['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }], ['rect', { x: 9, y: 9, width: 6, height: 6 }], Pth('M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2')],
    lock: [['rect', { x: 3, y: 11, width: 18, height: 11, rx: 2 }], Pth('M7 11V7a5 5 0 0 1 10 0v4')],
    zap: [['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]],
    octagon: [['polygon', { points: '7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2' }], L(12, 8, 12, 12), L(12, 16, 12.01, 16)],
    wrench: [Pth('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z')],
    bug: [Pth('m8 2 1.88 1.88'), Pth('M14.12 3.88 16 2'), Pth('M9 7.13v-1a3.003 3.003 0 1 1 6 0v1'), Pth('M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6'), Pth('M12 20v-9'), Pth('M6.53 9C4.6 8.8 3 7.1 3 5'), Pth('M6 13H2'), Pth('M3 21c0-2.1 1.7-3.9 3.8-4'), Pth('M20.97 5c0 2.1-1.6 3.8-3.5 4'), Pth('M22 13h-4'), Pth('M17.2 17c2.1.1 3.8 1.9 3.8 4')],
    info: [['circle', { cx: 12, cy: 12, r: 10 }], L(12, 16, 12, 12), L(12, 8, 12.01, 8)],
    search: [['circle', { cx: 11, cy: 11, r: 8 }], L(21, 21, 16.65, 16.65)],
    zoomIn: [['circle', { cx: 11, cy: 11, r: 8 }], L(21, 21, 16.65, 16.65), L(11, 8, 11, 14), L(8, 11, 14, 11)],
    unlock: [['rect', { x: 3, y: 11, width: 18, height: 11, rx: 2 }], Pth('M7 11V7a5 5 0 0 1 9.9-1')],
    copy: [['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }], Pth('M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1')],
    history: [['circle', { cx: 12, cy: 12, r: 10 }], Pth('M12 6v6l4 2')],
    pin: [L(12, 17, 12, 22), Pth('M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z')],
    sliders: [L(4, 21, 4, 14), L(4, 10, 4, 3), L(12, 21, 12, 12), L(12, 8, 12, 3), L(20, 21, 20, 16), L(20, 12, 20, 3), L(1, 14, 7, 14), L(9, 8, 15, 8), L(17, 16, 23, 16)],
    clipboard: [['rect', { x: 8, y: 2, width: 8, height: 4, rx: 1 }], Pth('M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2'), Pth('M12 11h4'), Pth('M12 16h4'), Pth('M8 11h.01'), Pth('M8 16h.01')],
    laptop: [Pth('M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16')],
    pound: [Pth('M18 7c0-5.333-8-5.333-8 0'), Pth('M10 7v14'), Pth('M6 21h12'), Pth('M6 13h10')],
    package: [Pth('M16.5 9.4 7.55 4.24'), Pth('M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z'), ['polyline', { points: '3.29 7 12 12 20.71 7' }], L(12, 22, 12, 12)],
    star: [['polygon', { points: '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2' }]],
    bulb: [Pth('M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5'), Pth('M9 18h6'), Pth('M10 22h4')],
    mic: [Pth('M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z'), Pth('M19 10v2a7 7 0 0 1-14 0v-2'), L(12, 19, 12, 22)],
    stop: [['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor', stroke: 'none' }]],
    file: [Pth('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'), Pth('M14 2v4a2 2 0 0 0 2 2h4'), Pth('M10 9H8'), Pth('M16 13H8'), Pth('M16 17H8')],
    folder: [Pth('M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z')],
    board: [['rect', { x: 3, y: 3, width: 18, height: 18, rx: 2 }], Pth('M11 9h4a2 2 0 0 0 2-2V3'), ['circle', { cx: 9, cy: 9, r: 2 }], Pth('M7 21v-4a2 2 0 0 1 2-2h4'), ['circle', { cx: 15, cy: 15, r: 2 }]],
    gpu: [['rect', { x: 2, y: 6, width: 20, height: 12, rx: 2 }], ['circle', { cx: 9, cy: 12, r: 3 }], Pth('M16 10h2M16 14h2')],
    tower: [['rect', { x: 6, y: 2, width: 12, height: 20, rx: 2 }], ['circle', { cx: 12, cy: 16, r: 2 }], Pth('M9 6h6M9 9h6')],
    fan: [['circle', { cx: 12, cy: 12, r: 2 }], Pth('M12 10c0-4 1-7 4-7 2 0 3 2 2 4l-4 3M14 12c4 0 7 1 7 4 0 2-2 3-4 2l-3-4M12 14c0 4-1 7-4 7-2 0-3-2-2-4l4-3M10 12c-4 0-7-1-7-4 0-2 2-3 4-2l3 4')],
    monitor: [['rect', { x: 3, y: 4, width: 18, height: 13, rx: 2 }], Pth('M8 21h8M12 17v4')],
    refresh: [Pth('M21 12a9 9 0 1 1-2.64-6.36'), ['polyline', { points: '21 3 21 9 15 9' }]],
    xCircle: [['circle', { cx: 12, cy: 12, r: 10 }], L(15, 9, 9, 15), L(9, 9, 15, 15)],
    alert: [Pth('M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'), L(12, 9, 12, 13), L(12, 17, 12.01, 17)],
    checkCircle: [Pth('M22 11.08V12a10 10 0 1 1-5.93-9.14'), ['polyline', { points: '22 4 12 14.01 9 11.01' }]],
    eye: [Pth('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z'), ['circle', { cx: 12, cy: 12, r: 3 }]],
    eyeOff: [Pth('M9.88 9.88a3 3 0 1 0 4.24 4.24'), Pth('M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68'), Pth('M6.61 6.61A13.53 13.53 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61'), L(2, 2, 22, 22)],
  };
  const NS = 'http://www.w3.org/2000/svg';

  function TMIcon(name, extraCls) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'tm-ico' + (extraCls ? ' ' + extraCls : ''));
    for (const [tag, attrs] of (ICONS[name] || ICONS.info)) {
      const n = document.createElementNS(NS, tag);
      for (const k in attrs) n.setAttribute(k, String(attrs[k]));
      svg.appendChild(n);
    }
    return svg;
  }
  // Icon followed by text, for buttons/summaries/headings: keeps the text
  // node separate so textContent reads cleanly.
  TMIcon.label = function (name, text, extraCls) {
    const frag = document.createDocumentFragment();
    frag.appendChild(TMIcon(name, extraCls));
    frag.appendChild(document.createTextNode(' ' + text));
    return frag;
  };
  // Fill an existing element with icon + text (replaces its children).
  TMIcon.set = function (target, name, text, extraCls) {
    if (!target) return target;
    target.textContent = '';
    target.appendChild(TMIcon.label(name, text, extraCls));
    return target;
  };
  TMIcon.names = Object.keys(ICONS);
  window.TMIcon = TMIcon;

  // Static markup: <span data-icon="bug"></span> is filled in once on load.
  function hydrate(root) {
    (root || document).querySelectorAll('[data-icon]').forEach((slot) => {
      if (slot.firstChild) return;
      slot.appendChild(TMIcon(slot.getAttribute('data-icon'), slot.getAttribute('data-icon-cls') || 'tm-ico--sm'));
    });
  }
  TMIcon.hydrate = hydrate;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => hydrate());
  else hydrate();
})();
