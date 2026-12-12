'use strict';

// PC Builder reference data: games, uses, budget tiers and the performance
// tables behind the FPS estimates.
//
// FPS model (shown to customers as "about"): see FPS_MODEL below.
//   gpuFps = game.base1080High * (gpuIndex/100)^(game.gpuExp + resExp[res]) * settings[s] * res[r]
//            (x game.igpu for built-in graphics)
//   cpuFps = game.cpuCap * cpuCapSet[s] * cpuIndex/100
//   fps    = soft minimum of the two (power FPS_MODEL.soft), capped at game.fpsCap
//   gpuIndex: 1080p raster performance, RTX 5060 = 100 (integrated graphics on
//             the same scale). cpuIndex: gaming performance, Ryzen 7 9700X = 100.
// Fitted in December 2026 to 500 published results; typical error about 7%
// (10% on cards left out of the fit). Sources are listed in PERF_SOURCES.
(function (root) {
  const GAMES = {
  "fortnite": {
    "installGB": 100,
    "name": "Fortnite",
    "base1080High": 95,
    "cpuCap": 131,
    "settings": {
      "low": 6.19,
      "medium": 2.44,
      "high": 1.0,
      "ultra": 0.55
    },
    "res1440": 0.7,
    "res2160": 0.39,
    "minVramGB": 6,
    "igpu": 0.66,
    "gpuExp": 0.86,
    "cpuCapSet": {
      "low": 2.6,
      "medium": 1.8
    }
  },
  "minecraft": {
    "installGB": 4,
    "name": "Minecraft",
    "base1080High": 600,
    "cpuCap": 240,
    "settings": {
      "low": 1.3,
      "medium": 1.15,
      "high": 1,
      "ultra": 0.85
    },
    "res1440": 0.8,
    "res2160": 0.55,
    "minVramGB": 2
  },
  "roblox": {
    "installGB": 4,
    "name": "Roblox",
    "base1080High": 240,
    "cpuCap": 220,
    "settings": {
      "low": 1.6,
      "medium": 1.3,
      "high": 1,
      "ultra": 0.85
    },
    "res1440": 0.8,
    "res2160": 0.5,
    "minVramGB": 3
  },
  "fc": {
    "installGB": 100,
    "name": "EA Sports FC",
    "base1080High": 255,
    "cpuCap": 318,
    "settings": {
      "low": 1.43,
      "medium": 1.29,
      "high": 1.0,
      "ultra": 0.85
    },
    "res1440": 0.8,
    "res2160": 0.49,
    "minVramGB": 4,
    "igpu": 1.03,
    "gpuExp": 0.79
  },
  "cod": {
    "installGB": 250,
    "name": "Call of Duty",
    "base1080High": 105,
    "cpuCap": 270,
    "settings": {
      "low": 1.23,
      "medium": 1.04,
      "high": 1.0,
      "ultra": 0.88
    },
    "res1440": 0.85,
    "res2160": 0.6,
    "minVramGB": 8,
    "igpu": 0.99,
    "gpuExp": 0.89
  },
  "cs2": {
    "installGB": 60,
    "name": "Counter-Strike 2",
    "base1080High": 276,
    "cpuCap": 460,
    "settings": {
      "low": 2.42,
      "medium": 1.87,
      "high": 1.0,
      "ultra": 0.72
    },
    "res1440": 0.65,
    "res2160": 0.33,
    "minVramGB": 4,
    "igpu": 0.86,
    "gpuExp": 1.01
  },
  "valorant": {
    "installGB": 40,
    "name": "Valorant",
    "base1080High": 599,
    "cpuCap": 805,
    "settings": {
      "low": 1.38,
      "medium": 1.38,
      "high": 1.0,
      "ultra": 0.95
    },
    "res1440": 0.92,
    "res2160": 0.39,
    "minVramGB": 3,
    "igpu": 0.68,
    "gpuExp": 0.79
  },
  "lol": {
    "installGB": 25,
    "name": "League of Legends",
    "base1080High": 305,
    "cpuCap": 450,
    "settings": {
      "low": 1.2,
      "medium": 1.1,
      "high": 1.0,
      "ultra": 0.98
    },
    "res1440": 1.0,
    "res2160": 0.99,
    "minVramGB": 2,
    "igpu": 0.87,
    "gpuExp": 0.26
  },
  "rocket": {
    "installGB": 30,
    "name": "Rocket League",
    "base1080High": 408,
    "cpuCap": 550,
    "settings": {
      "low": 1.6,
      "medium": 1.41,
      "high": 1.0,
      "ultra": 0.95
    },
    "res1440": 0.78,
    "res2160": 0.54,
    "minVramGB": 2,
    "igpu": 0.84,
    "gpuExp": 0.81
  },
  "gta": {
    "installGB": 120,
    "name": "GTA V",
    "base1080High": 212,
    "cpuCap": 192,
    "settings": {
      "low": 3.01,
      "medium": 1.2,
      "high": 1.0,
      "ultra": 0.52
    },
    "res1440": 0.86,
    "res2160": 0.61,
    "minVramGB": 6,
    "igpu": 0.87,
    "gpuExp": 0.74,
    "fpsCap": 175
  },
  "cyber": {
    "installGB": 90,
    "name": "Cyberpunk 2077",
    "base1080High": 117,
    "cpuCap": 162,
    "settings": {
      "low": 1.85,
      "medium": 1.36,
      "high": 1.0,
      "ultra": 0.74
    },
    "res1440": 0.66,
    "res2160": 0.36,
    "minVramGB": 6,
    "igpu": 1.08,
    "gpuExp": 1.17
  },
  "bg3": {
    "installGB": 150,
    "name": "Baldur's Gate 3",
    "base1080High": 125,
    "cpuCap": 167,
    "settings": {
      "low": 1.4,
      "medium": 1.15,
      "high": 1.0,
      "ultra": 0.84
    },
    "res1440": 0.85,
    "res2160": 0.48,
    "minVramGB": 6,
    "igpu": 0.87,
    "gpuExp": 1.06
  }
};
  // Fitted (December 2026) to 500 published benchmark results (TechPowerUp, Tom's
  // Hardware, ComputerBase, notebookcheck and others). Per game: fps = min-ish of
  //   base1080High x (gpuIndex/100)^(gpuExp + resExp) x settings x res x (igpu for built-in graphics)
  //   cpuCap x cpuCapSet[setting] x cpuIndex/100
  // blended with a soft minimum (power 6). Fortnite Low/Medium come from the DX11 /
  // no-Lumen results; High uses Lumen + Nanite High as in Tom's Hardware's 2026 tests.
  // Per-game igpu replaces the shared one; fpsCap is an engine frame limit (GTA V ~170-187).
  // Minecraft and Roblox have no benchmark data and keep their earlier figures.
  const FPS_MODEL = {"gpuExp": 0.86, "resExp": {"1440": 0.1, "2160": 0.23}, "igpu": 0.87, "soft": 6, "vram": 0.8};
  const GAME_ORDER = ['fortnite', 'minecraft', 'roblox', 'fc', 'cod', 'cs2', 'valorant', 'lol', 'rocket', 'gta', 'cyber', 'bg3'];

  const USES = {
    office: { name: 'Office & web' },
    school: { name: 'Homework & school' },
    photo: { name: 'Photo editing', ram: 32, cores: 6 },
    video: { name: 'Video editing', ram: 32, cores: 8, ssd: 1, gpu: true, gpuMin: 50 },
    stream: { name: 'Streaming', cores: 8, gpu: true, gpuMin: 50 },
    cad: { name: 'CAD & 3D', ram: 32, gpu: true, gpuMin: 40 },
  };

  const TIERS = {
    budget: { name: 'Budget', why: 'Cheapest build that does everything picked', head: 1, ram: 16, ssd: 0.5, psuQ: 0, upgWeight: 15, minCpu: 0, minCores: 4 },
    mid: { name: 'Mid-range', why: '20% frame-rate headroom, a 6-core or better processor, 1TB, branded PSU', head: 1.2, ram: 16, ssd: 1, psuQ: 1, upgWeight: 40, minCpu: 60, minCores: 6 },
    high: { name: 'High-end', why: 'Fastest sensible parts in stock, 32GB, 2TB, Gold PSU, tower cooler, full-size case', head: 1, ram: 32, ssd: 2, psuQ: 2, cool: true, max: true, upgWeight: 40, minCpu: 85, minCores: 8, atxCase: true },
  };

  // Socket outlook for the upgradability score (December 2026).
  const PLATFORM = {
    AM5: [2, 'AM5 socket: AMD has said newer processors will keep coming for it'],
    '1851': [1, 'Intel LGA1851: a limited range of newer processors'],
    '1700': [0, 'Intel 12th to 14th gen socket: no newer processors are coming'],
    AM4: [0, 'AM4 socket: no newer processors are coming'],
    '1200': [0, 'Intel 10th/11th gen socket: no newer processors are coming'],
  };

  // Performance tables. `match` is a case-insensitive regex tested against the
  // Target product title; order matters (more specific patterns first).
  const GPUS = [
  {
    "key": "GT 710",
    "match": "\\bGT\\s*710(?!\\d)",
    "index": 2,
    "boardPowerW": 19,
    "vramGB": 2
  },
  {
    "key": "GT 730",
    "match": "\\bGT\\s*730(?!\\d)",
    "index": 3,
    "boardPowerW": 25,
    "vramGB": 2
  },
  {
    "key": "GT 1030",
    "match": "\\bGT\\s*1030(?!\\d)(?![^,;+|/]*\\bDDR4\\b)",
    "index": 8,
    "boardPowerW": 30,
    "vramGB": 2
  },
  {
    "key": "GT 1030 DDR4",
    "match": "\\bGT\\s*1030(?!\\d)(?=[^,;+|/]*\\bDDR4\\b)",
    "index": 4,
    "boardPowerW": 20,
    "vramGB": 2
  },
  {
    "key": "GTX 1650",
    "match": "\\bGTX\\s*1650(?!\\d)(?!\\s*(?:Super|Ti))",
    "index": 26,
    "boardPowerW": 75,
    "vramGB": 4
  },
  {
    "key": "RTX 3050 6GB",
    "match": "(?:\\bRTX|GeForce)\\s*3050(?!\\d)(?!\\s*Ti)(?=.*(?<![\\d.])6\\s*GB?\\b)",
    "index": 40,
    "boardPowerW": 70,
    "vramGB": 6
  },
  {
    "key": "RTX 3050 8GB",
    "match": "(?:\\bRTX|GeForce)\\s*3050(?!\\d)(?!\\s*Ti)(?!.*(?<![\\d.])6\\s*GB?\\b)",
    "index": 50,
    "boardPowerW": 130,
    "vramGB": 8
  },
  {
    "key": "RTX 3060 12GB",
    "match": "(?:\\bRTX|GeForce)\\s*3060(?!\\d)(?!\\s*Ti)(?![^,;+|/]*(?<![\\d.])8\\s*GB?\\b)",
    "index": 70,
    "boardPowerW": 170,
    "vramGB": 12
  },
  {
    "key": "RTX 3060 8GB",
    "match": "(?:\\bRTX|GeForce)\\s*3060(?!\\d)(?!\\s*Ti)(?=[^,;+|/]*(?<![\\d.])8\\s*GB?\\b)",
    "index": 60,
    "boardPowerW": 170,
    "vramGB": 8
  },
  {
    "key": "RTX 4060",
    "match": "(?:\\bRTX|GeForce)\\s*4060(?!\\d)(?!\\s*Ti)",
    "index": 81,
    "boardPowerW": 115,
    "vramGB": 8
  },
  {
    "key": "RTX 4060 Ti 8GB",
    "match": "(?:\\bRTX|GeForce)\\s*4060\\s*Ti(?!.*(?<![\\d.])16\\s*GB?\\b)",
    "index": 98,
    "boardPowerW": 160,
    "vramGB": 8
  },
  {
    "key": "RTX 4060 Ti 16GB",
    "match": "(?:\\bRTX|GeForce)\\s*4060\\s*Ti(?=.*(?<![\\d.])16\\s*GB?\\b)",
    "index": 101,
    "boardPowerW": 165,
    "vramGB": 16
  },
  {
    "key": "RTX 5050",
    "match": "(?:\\bRTX|GeForce)\\s*5050(?!\\d)",
    "index": 78,
    "boardPowerW": 130,
    "vramGB": 8
  },
  {
    "key": "RTX 5060",
    "match": "(?:\\bRTX|GeForce)\\s*5060(?!\\d)(?!\\s*Ti)",
    "index": 100,
    "boardPowerW": 145,
    "vramGB": 8
  },
  {
    "key": "RTX 5060 Ti 8GB",
    "match": "(?:\\bRTX|GeForce)\\s*5060\\s*Ti(?![^,;+|/]*(?<![\\d.])16\\s*GB?\\b)",
    "index": 114,
    "boardPowerW": 180,
    "vramGB": 8
  },
  {
    "key": "RTX 5060 Ti 16GB",
    "match": "(?:\\bRTX|GeForce)\\s*5060\\s*Ti(?=[^,;+|/]*(?<![\\d.])16\\s*GB?\\b)",
    "index": 119,
    "boardPowerW": 180,
    "vramGB": 16
  },
  {
    "key": "RTX 5070",
    "match": "(?:\\bRTX|GeForce)\\s*5070(?!\\d)(?!\\s*(?:Ti|Super))",
    "index": 150,
    "boardPowerW": 250,
    "vramGB": 12
  },
  {
    "key": "RTX 5070 Ti",
    "match": "(?:\\bRTX|GeForce)\\s*5070\\s*Ti(?!\\s*Super)",
    "index": 178,
    "boardPowerW": 300,
    "vramGB": 16
  },
  {
    "key": "RTX 5080",
    "match": "(?:\\bRTX|GeForce)\\s*5080(?!\\d)(?!\\s*Super)",
    "index": 192,
    "boardPowerW": 360,
    "vramGB": 16
  },
  {
    "key": "RTX 5090",
    "match": "(?:\\bRTX|GeForce)\\s*5090(?!\\d)(?!\\s*D\\b)",
    "index": 230,
    "boardPowerW": 575,
    "vramGB": 32
  },
  {
    "key": "RX 6500 XT",
    "match": "(?:\\bRX|Radeon)\\s*6500\\s*XT",
    "index": 32,
    "boardPowerW": 107,
    "vramGB": 4
  },
  {
    "key": "RX 6600",
    "match": "(?:\\bRX|Radeon)\\s*6600(?!\\d)(?!\\s*XT)",
    "index": 59,
    "boardPowerW": 132,
    "vramGB": 8
  },
  {
    "key": "RX 7600",
    "match": "(?:\\bRX|Radeon)\\s*7600(?!\\d)(?!\\s*XT)",
    "index": 79,
    "boardPowerW": 165,
    "vramGB": 8
  },
  {
    "key": "RX 7600 XT",
    "match": "(?:\\bRX|Radeon)\\s*7600\\s*XT",
    "index": 86,
    "boardPowerW": 190,
    "vramGB": 16
  },
  {
    "key": "RX 7700 XT",
    "match": "(?:\\bRX|Radeon)\\s*7700\\s*XT",
    "index": 115,
    "boardPowerW": 245,
    "vramGB": 12
  },
  {
    "key": "RX 7800 XT",
    "match": "(?:\\bRX|Radeon)\\s*7800\\s*XT",
    "index": 132,
    "boardPowerW": 263,
    "vramGB": 16
  },
  {
    "key": "RX 9060 XT 8GB",
    "match": "(?:\\bRX|Radeon)\\s*9060\\s*XT(?!.*(?<![\\d.])16\\s*GB?\\b)",
    "index": 105,
    "boardPowerW": 150,
    "vramGB": 8
  },
  {
    "key": "RX 9060 XT 16GB",
    "match": "(?:\\bRX|Radeon)\\s*9060\\s*XT(?=.*(?<![\\d.])16\\s*GB?\\b)",
    "index": 111,
    "boardPowerW": 160,
    "vramGB": 16
  },
  {
    "key": "RX 9070",
    "match": "(?:\\bRX|Radeon)\\s*9070(?!\\d)(?!\\s*(?:XT|GRE))",
    "index": 160,
    "boardPowerW": 220,
    "vramGB": 16
  },
  {
    "key": "RX 9070 XT",
    "match": "(?:\\bRX|Radeon)\\s*9070\\s*XT",
    "index": 178,
    "boardPowerW": 304,
    "vramGB": 16
  },
  {
    "key": "Arc A380",
    "match": "\\bA380(?!\\d)",
    "index": 28,
    "boardPowerW": 75,
    "vramGB": 6
  },
  {
    "key": "Arc A580",
    "match": "\\bA580(?!\\d)",
    "index": 60,
    "boardPowerW": 185,
    "vramGB": 8
  },
  {
    "key": "Arc B570",
    "match": "\\bB570(?!\\d)",
    "index": 72,
    "boardPowerW": 150,
    "vramGB": 10
  },
  {
    "key": "Arc B580",
    "match": "\\bB580(?!\\d)",
    "index": 82,
    "boardPowerW": 190,
    "vramGB": 12
  },
  {
    "key": "RTX A400",
    "match": "\\bRTX\\s*A400(?!\\d)",
    "index": 17,
    "boardPowerW": 50,
    "vramGB": 4
  },
  {
    "key": "RTX A1000",
    "match": "\\bRTX\\s*A1000(?!\\d)",
    "index": 38,
    "boardPowerW": 50,
    "vramGB": 8
  },
  {
    "key": "RTX A2000",
    "match": "\\bRTX\\s*A2000(?!\\d)",
    "index": 46,
    "boardPowerW": 70,
    "vramGB": 12
  },
  {
    "key": "Radeon PRO W7600",
    "match": "\\bW7600(?!\\d)",
    "index": 70,
    "boardPowerW": 130,
    "vramGB": 8
  },
  {
    "key": "RX 9070 GRE",
    "match": "(?:\\bRX|Radeon)\\s*9070\\s*GRE",
    "index": 136,
    "boardPowerW": 220,
    "vramGB": 12
  },
  {
    "key": "RTX 3060 Ti",
    "match": "(?:\\bRTX|GeForce)\\s*3060\\s*Ti",
    "index": 84,
    "boardPowerW": 200,
    "vramGB": 8
  },
  {
    "key": "RTX 4070",
    "match": "(?:\\bRTX|GeForce)\\s*4070(?!\\d)(?!\\s*(?:Ti|Super))",
    "index": 126,
    "boardPowerW": 200,
    "vramGB": 12
  },
  {
    "key": "RX 6700 XT",
    "match": "(?:\\bRX|Radeon)\\s*6700\\s*XT",
    "index": 89,
    "boardPowerW": 230,
    "vramGB": 12
  },
  {
    "key": "RX 6750 XT",
    "match": "(?:\\bRX|Radeon)\\s*6750\\s*XT",
    "index": 94,
    "boardPowerW": 250,
    "vramGB": 12
  }
];
  const IGPUS = [
  {
    "key": "Intel UHD 730",
    "cpuMatch": "\\bi3[-\\s]?1[234]\\d{3}(?!\\d)(?!K?F)|\\bi5[-\\s]?1[234]4\\d0(?!\\d)(?!K?F)",
    "index": 5
  },
  {
    "key": "Intel UHD 770",
    "cpuMatch": "\\bi5[-\\s]?1[234][56]\\d0(?!\\d)(?!K?F)|\\bi[79][-\\s]?1[234]\\d{3}(?!\\d)(?!K?F)",
    "index": 8
  },
  {
    "key": "Intel Graphics (Core Ultra 200S, 4 Xe)",
    "cpuMatch": "Ultra\\s*[579]\\s*2[4-9]\\d(?!\\d)(?!K?F)",
    "index": 13
  },
  {
    "key": "AMD Radeon 2CU (Ryzen 7000/9000)",
    "cpuMatch": "Ryzen\\s*[3579]\\s*[79]\\d{2}0(?:X3D|X|E)?(?!\\d)(?![A-Z0-9]*F)",
    "index": 5
  },
  {
    "key": "Radeon Vega 7",
    "cpuMatch": "Ryzen\\s*5\\s*5[56]00\\s*G",
    "index": 10
  },
  {
    "key": "Radeon Vega 8",
    "cpuMatch": "Ryzen\\s*7\\s*5700\\s*G",
    "index": 11
  },
  {
    "key": "Radeon 740M",
    "cpuMatch": "Ryzen\\s*[35]\\s*8[35]00\\s*G",
    "index": 11
  },
  {
    "key": "Radeon 760M",
    "cpuMatch": "Ryzen\\s*5\\s*8600\\s*G",
    "index": 19
  },
  {
    "key": "Radeon 780M",
    "cpuMatch": "Ryzen\\s*7\\s*8700\\s*G",
    "index": 22
  },
  {
    "key": "Intel Graphics (Core Ultra 200S, 2 Xe)",
    "cpuMatch": "Ultra\\s*[35]\\s*2[02]5(?!\\d)(?!K?F)",
    "index": 7
  },
  {
    "key": "Radeon Vega 8 (Ryzen 3000G)",
    "cpuMatch": "Ryzen\\s*3\\s*3200\\s*G(?![0-9A-Za-z])",
    "index": 6
  }
];
  // A few newer chips Target lists (7700X3D, 9950X3D2, i7-14700F) are interpolated from their nearest benchmarked siblings.
  const CPUS = [
  {
    "key": "ryzen7-7700x3d",
    "match": "Ryzen\\s*7\\s*7700X3D(?![0-9A-Za-z])",
    "index": 108,
    "cores": 8
  },
  {
    "key": "ryzen9-9950x3d2",
    "match": "Ryzen\\s*9\\s*9950X3D2(?![0-9A-Za-z])",
    "index": 126,
    "cores": 16
  },
  {
    "key": "i7-14700",
    "match": "i7[-\\s]?14700F?(?![0-9A-Za-z])",
    "index": 96,
    "cores": 20
  },
  {
    "key": "ryzen3-3200g",
    "match": "Ryzen\\s*3\\s*3200G(?![0-9A-Za-z])",
    "index": 32,
    "cores": 4
  },
  {
    "key": "ryzen3-4100",
    "match": "Ryzen\\s*3\\s*4100(?![0-9A-Za-z])",
    "index": 42,
    "cores": 4
  },
  {
    "key": "ryzen5-5500",
    "match": "Ryzen\\s*5\\s*5500(?![0-9A-Za-z])",
    "index": 61,
    "cores": 6
  },
  {
    "key": "ryzen5-5500gt",
    "match": "Ryzen\\s*5\\s*5500GT(?![0-9A-Za-z])",
    "index": 62,
    "cores": 6
  },
  {
    "key": "ryzen5-5600",
    "match": "Ryzen\\s*5\\s*5600(?![0-9A-Za-z])",
    "index": 69,
    "cores": 6
  },
  {
    "key": "ryzen5-5600g",
    "match": "Ryzen\\s*5\\s*5600G(?![0-9A-Za-z])",
    "index": 62,
    "cores": 6
  },
  {
    "key": "ryzen5-5600gt",
    "match": "Ryzen\\s*5\\s*5600GT(?![0-9A-Za-z])",
    "index": 63,
    "cores": 6
  },
  {
    "key": "ryzen5-5600x",
    "match": "Ryzen\\s*5\\s*5600X(?![0-9A-Za-z])",
    "index": 70,
    "cores": 6
  },
  {
    "key": "ryzen7-5700x",
    "match": "Ryzen\\s*7\\s*5700X(?![0-9A-Za-z])",
    "index": 70,
    "cores": 8
  },
  {
    "key": "ryzen7-5800x",
    "match": "Ryzen\\s*7\\s*5800X(?![0-9A-Za-z])",
    "index": 71,
    "cores": 8
  },
  {
    "key": "ryzen7-5800x3d",
    "match": "Ryzen\\s*7\\s*5800X3D(?![0-9A-Za-z])",
    "index": 90,
    "cores": 8
  },
  {
    "key": "ryzen7-5700x3d",
    "match": "Ryzen\\s*7\\s*5700X3D(?![0-9A-Za-z])",
    "index": 86,
    "cores": 8
  },
  {
    "key": "ryzen5-7500f",
    "match": "Ryzen\\s*5\\s*7500F(?![0-9A-Za-z])",
    "index": 85,
    "cores": 6
  },
  {
    "key": "ryzen5-7600",
    "match": "Ryzen\\s*5\\s*7600(?![0-9A-Za-z])",
    "index": 86,
    "cores": 6
  },
  {
    "key": "ryzen5-7600x",
    "match": "Ryzen\\s*5\\s*7600X(?![0-9A-Za-z])",
    "index": 89,
    "cores": 6
  },
  {
    "key": "ryzen7-7700",
    "match": "Ryzen\\s*7\\s*7700(?![0-9A-Za-z])",
    "index": 91,
    "cores": 8
  },
  {
    "key": "ryzen7-7700x",
    "match": "Ryzen\\s*7\\s*7700X(?![0-9A-Za-z])",
    "index": 93,
    "cores": 8
  },
  {
    "key": "ryzen7-7800x3d",
    "match": "Ryzen\\s*7\\s*7800X3D(?![0-9A-Za-z])",
    "index": 113,
    "cores": 8
  },
  {
    "key": "ryzen9-7900",
    "match": "Ryzen\\s*9\\s*7900(?![0-9A-Za-z])",
    "index": 89,
    "cores": 12
  },
  {
    "key": "ryzen9-7900x",
    "match": "Ryzen\\s*9\\s*7900X(?![0-9A-Za-z])",
    "index": 91,
    "cores": 12
  },
  {
    "key": "ryzen9-7950x",
    "match": "Ryzen\\s*9\\s*7950X(?![0-9A-Za-z])",
    "index": 94,
    "cores": 16
  },
  {
    "key": "ryzen9-7950x3d",
    "match": "Ryzen\\s*9\\s*7950X3D(?![0-9A-Za-z])",
    "index": 111,
    "cores": 16
  },
  {
    "key": "ryzen5-8500g",
    "match": "Ryzen\\s*5\\s*8500G(?![0-9A-Za-z])",
    "index": 69,
    "cores": 6
  },
  {
    "key": "ryzen5-8600g",
    "match": "Ryzen\\s*5\\s*8600G(?![0-9A-Za-z])",
    "index": 77,
    "cores": 6
  },
  {
    "key": "ryzen7-8700g",
    "match": "Ryzen\\s*7\\s*8700G(?![0-9A-Za-z])",
    "index": 80,
    "cores": 8
  },
  {
    "key": "ryzen5-9600",
    "match": "Ryzen\\s*5\\s*9600(?![0-9A-Za-z])",
    "index": 93,
    "cores": 6
  },
  {
    "key": "ryzen5-9600x",
    "match": "Ryzen\\s*5\\s*9600X(?![0-9A-Za-z])",
    "index": 96,
    "cores": 6
  },
  {
    "key": "ryzen7-9700x",
    "match": "Ryzen\\s*7\\s*9700X(?![0-9A-Za-z])",
    "index": 100,
    "cores": 8
  },
  {
    "key": "ryzen7-9800x3d",
    "match": "Ryzen\\s*7\\s*9800X3D(?![0-9A-Za-z])",
    "index": 128,
    "cores": 8
  },
  {
    "key": "ryzen9-9900x",
    "match": "Ryzen\\s*9\\s*9900X(?![0-9A-Za-z])",
    "index": 98,
    "cores": 12
  },
  {
    "key": "ryzen9-9950x",
    "match": "Ryzen\\s*9\\s*9950X(?![0-9A-Za-z])",
    "index": 102,
    "cores": 16
  },
  {
    "key": "ryzen9-9950x3d",
    "match": "Ryzen\\s*9\\s*9950X3D(?![0-9A-Za-z])",
    "index": 126,
    "cores": 16
  },
  {
    "key": "i3-12100",
    "match": "(?:Core\\s*)?i3[\\s-]*12100(?![0-9A-Za-z])",
    "index": 63,
    "cores": 4
  },
  {
    "key": "i3-12100f",
    "match": "(?:Core\\s*)?i3[\\s-]*12100F(?![0-9A-Za-z])",
    "index": 63,
    "cores": 4
  },
  {
    "key": "i3-13100",
    "match": "(?:Core\\s*)?i3[\\s-]*13100(?![0-9A-Za-z])",
    "index": 65,
    "cores": 4
  },
  {
    "key": "i3-14100",
    "match": "(?:Core\\s*)?i3[\\s-]*14100(?![0-9A-Za-z])",
    "index": 68,
    "cores": 4
  },
  {
    "key": "i3-14100f",
    "match": "(?:Core\\s*)?i3[\\s-]*14100F(?![0-9A-Za-z])",
    "index": 68,
    "cores": 4
  },
  {
    "key": "i5-12400",
    "match": "(?:Core\\s*)?i5[\\s-]*12400(?![0-9A-Za-z])",
    "index": 73,
    "cores": 6
  },
  {
    "key": "i5-12400f",
    "match": "(?:Core\\s*)?i5[\\s-]*12400F(?![0-9A-Za-z])",
    "index": 73,
    "cores": 6
  },
  {
    "key": "i5-13400",
    "match": "(?:Core\\s*)?i5[\\s-]*13400(?![0-9A-Za-z])",
    "index": 75,
    "cores": 10
  },
  {
    "key": "i5-13400f",
    "match": "(?:Core\\s*)?i5[\\s-]*13400F(?![0-9A-Za-z])",
    "index": 75,
    "cores": 10
  },
  {
    "key": "i5-14400",
    "match": "(?:Core\\s*)?i5[\\s-]*14400(?![0-9A-Za-z])",
    "index": 77,
    "cores": 10
  },
  {
    "key": "i5-14400f",
    "match": "(?:Core\\s*)?i5[\\s-]*14400F(?![0-9A-Za-z])",
    "index": 77,
    "cores": 10
  },
  {
    "key": "i5-14600k",
    "match": "(?:Core\\s*)?i5[\\s-]*14600K(?![0-9A-Za-z])",
    "index": 96,
    "cores": 14
  },
  {
    "key": "i5-14600kf",
    "match": "(?:Core\\s*)?i5[\\s-]*14600KF(?![0-9A-Za-z])",
    "index": 96,
    "cores": 14
  },
  {
    "key": "i7-12700",
    "match": "(?:Core\\s*)?i7[\\s-]*12700(?![0-9A-Za-z])",
    "index": 84,
    "cores": 12
  },
  {
    "key": "i7-13700",
    "match": "(?:Core\\s*)?i7[\\s-]*13700(?![0-9A-Za-z])",
    "index": 95,
    "cores": 16
  },
  {
    "key": "i7-14700k",
    "match": "(?:Core\\s*)?i7[\\s-]*14700K(?![0-9A-Za-z])",
    "index": 101,
    "cores": 20
  },
  {
    "key": "i7-14700kf",
    "match": "(?:Core\\s*)?i7[\\s-]*14700KF(?![0-9A-Za-z])",
    "index": 101,
    "cores": 20
  },
  {
    "key": "i9-14900k",
    "match": "(?:Core\\s*)?i9[\\s-]*14900K(?![0-9A-Za-z])",
    "index": 103,
    "cores": 24
  },
  {
    "key": "i9-14900kf",
    "match": "(?:Core\\s*)?i9[\\s-]*14900KF(?![0-9A-Za-z])",
    "index": 103,
    "cores": 24
  },
  {
    "key": "ultra5-225",
    "match": "(?:Core\\s*)?Ultra\\s*5\\s*225(?![0-9A-Za-z])",
    "index": 83,
    "cores": 10
  },
  {
    "key": "ultra5-225f",
    "match": "(?:Core\\s*)?Ultra\\s*5\\s*225F(?![0-9A-Za-z])",
    "index": 83,
    "cores": 10
  },
  {
    "key": "ultra5-245k",
    "match": "(?:Core\\s*)?Ultra\\s*5\\s*245K(?![0-9A-Za-z])",
    "index": 89,
    "cores": 14
  },
  {
    "key": "ultra5-245kf",
    "match": "(?:Core\\s*)?Ultra\\s*5\\s*245KF(?![0-9A-Za-z])",
    "index": 89,
    "cores": 14
  },
  {
    "key": "ultra5-250k-plus",
    "match": "(?:Core\\s*)?Ultra\\s*5\\s*250K\\s*(?:Plus|PLUS|plus|\\+)",
    "index": 97,
    "cores": 18
  },
  {
    "key": "ultra7-265",
    "match": "(?:Core\\s*)?Ultra\\s*7\\s*265(?![0-9A-Za-z])",
    "index": 90,
    "cores": 20
  },
  {
    "key": "ultra7-265f",
    "match": "(?:Core\\s*)?Ultra\\s*7\\s*265F(?![0-9A-Za-z])",
    "index": 90,
    "cores": 20
  },
  {
    "key": "ultra7-265k",
    "match": "(?:Core\\s*)?Ultra\\s*7\\s*265K(?![0-9A-Za-z])",
    "index": 93,
    "cores": 20
  },
  {
    "key": "ultra7-265kf",
    "match": "(?:Core\\s*)?Ultra\\s*7\\s*265KF(?![0-9A-Za-z])",
    "index": 93,
    "cores": 20
  },
  {
    "key": "ultra7-270k-plus",
    "match": "(?:Core\\s*)?Ultra\\s*7\\s*270K\\s*(?:Plus|PLUS|plus|\\+)",
    "index": 102,
    "cores": 24
  },
  {
    "key": "ultra9-285k",
    "match": "(?:Core\\s*)?Ultra\\s*9\\s*285K(?![0-9A-Za-z])",
    "index": 95,
    "cores": 24
  },
  {
    "key": "ryzen7-9850x3d",
    "match": "Ryzen\\s*7\\s*9850X3D(?![0-9A-Za-z])",
    "index": 132,
    "cores": 8
  },
  {
    "key": "ryzen5-7600x3d",
    "match": "Ryzen\\s*5\\s*7600X3D(?![0-9A-Za-z])",
    "index": 106,
    "cores": 6
  },
  {
    "key": "ryzen9-9900x3d",
    "match": "Ryzen\\s*9\\s*9900X3D(?![0-9A-Za-z])",
    "index": 115,
    "cores": 12
  },
  {
    "key": "i5-13600k",
    "match": "i5[-\\s]?13600KF?(?![0-9A-Za-z])",
    "index": 94,
    "cores": 14
  },
  {
    "key": "i5-12600k",
    "match": "i5[-\\s]?12600KF?(?![0-9A-Za-z])",
    "index": 80,
    "cores": 10
  },
  {
    "key": "i7-12700k",
    "match": "i7[-\\s]?12700KF?(?![0-9A-Za-z])",
    "index": 87,
    "cores": 12
  },
  {
    "key": "i7-13700k",
    "match": "i7[-\\s]?13700KF?(?![0-9A-Za-z])",
    "index": 100,
    "cores": 16
  },
  {
    "key": "i9-13900k",
    "match": "i9[-\\s]?13900KF?(?![0-9A-Za-z])",
    "index": 101,
    "cores": 24
  },
  {
    "key": "ryzen7-5700",
    "match": "Ryzen\\s*7\\s*5700(?![0-9A-Za-z])",
    "index": 63,
    "cores": 8
  },
  {
    "key": "ryzen5-8400f",
    "match": "Ryzen\\s*5\\s*8400F(?![0-9A-Za-z])",
    "index": 75,
    "cores": 6
  },
  {
    "key": "ryzen9-5900xt",
    "match": "Ryzen\\s*9\\s*59[05]0XT?(?![0-9A-Za-z])",
    "index": 74,
    "cores": 16
  },
  {
    "key": "ryzen5-7400",
    "match": "Ryzen\\s*5\\s*7400F?(?![0-9A-Za-z])",
    "index": 82,
    "cores": 6
  },
  {
    "key": "ryzen7-8700f",
    "match": "Ryzen\\s*7\\s*8700F(?![0-9A-Za-z])",
    "index": 78,
    "cores": 8
  },
  {
    "key": "ryzen5-7500x3d",
    "match": "Ryzen\\s*5\\s*7500X3D(?![0-9A-Za-z])",
    "index": 104,
    "cores": 6
  },
  {
    "key": "i5-14500",
    "match": "i5[-\\s]?1[34]500(?![0-9A-Za-z])",
    "index": 84,
    "cores": 14
  },
  {
    "key": "i7-12700",
    "match": "i7[-\\s]?12700F?(?![0-9A-Za-z])",
    "index": 82,
    "cores": 12
  },
  {
    "key": "i9-12900k",
    "match": "i9[-\\s]?12900KF?(?![0-9A-Za-z])",
    "index": 88,
    "cores": 16
  }
];
  const PERF_SOURCES = [
  "https://gamersnexus.net/cpus/intel-ultra-5-250k-plus-cpu-review-benchmarks-gaming-production-power-consumption",
  "https://pc.watch.impress.co.jp/docs/column/gpu_performance_check/1426662.html",
  "https://www.computerbase.de/2020-02/fortnite-benchmark-test/",
  "https://www.computerbase.de/2020-03/gta-v-benchmark-test/",
  "https://www.computerbase.de/2020-06/valorant-benchmark-test/2/",
  "https://www.computerbase.de/2023-08/baldurs-gate-3-benchmark-test/3/",
  "https://www.computerbase.de/2023-09/counter-strike-2-cs2-benchmark-test/",
  "https://www.computerbase.de/2023-09/counter-strike-2-cs2-benchmark-test/2/",
  "https://www.computerbase.de/2023-09/cyberpunk-2077-phantom-liberty-benchmark-test/2/",
  "https://www.computerbase.de/2024-02/geforce-rtx-3050-6-gb-test/2/",
  "https://www.computerbase.de/2024-04/counter-strike-2-benchmark-test-2024/",
  "https://www.computerbase.de/artikel/gaming/cod-modern-warfare-iii-2023-benchmark-test.86069/seite-2",
  "https://www.computerbase.de/artikel/grafikkarten/nvidia-geforce-amd-radeon-benchmark-test-2025.90695/seite-3",
  "https://www.notebookcheck.com/AMD-Radeon-RX-6500-XT-Grafikkarte-Benchmarks-und-Spezifikationen.614519.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-760M-GPU-Benchmarks-and-Specs.680920.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-780M-GPU-Benchmarks-and-Specs.680539.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-RX-460-Desktop.171187.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-RX-5700-XT-Review-Known-issues-of-the-reference-design.428218.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-RX-590-Desktop-GPU-Benchmarks-and-Specs.400721.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-RX-6500-XT-GPU-Benchmarks-and-Specs.665752.0.html",
  "https://www.notebookcheck.net/AMD-Radeon-RX-Vega-11-GPU.278628.0.html",
  "https://www.notebookcheck.net/Acer-Nitro-Radeon-RX-9070-OC-review-AMD-s-answer-to-the-Nvidia-GeForce-RTX-5070-in-a-mid-range-duel.1042439.0.html",
  "https://www.notebookcheck.net/Acer-Predator-BiFrost-Arc-A750-OC-desktop-GPU-review-Intel-s-second-strongest-gaming-graphics-card-has-only-been-given-8-GB-VRAM.770653.0.html",
  "https://www.notebookcheck.net/EA-Sports-FC-24-tech-review-Laptop-and-desktop-benchmarks.759762.0.html",
  "https://www.notebookcheck.net/EA-Sports-FC-24-tech-review-Laptop-and-desktop-benchmarks.762553.0.html",
  "https://www.notebookcheck.net/EA-Sports-FC-25-review-Laptop-and-desktop-benchmarks.895607.0.html",
  "https://www.notebookcheck.net/Gigabyte-Aorus-GeForce-RTX-4070-Ti-Master-12G-Review-RTX-3090-Ti-challenger-with-added-bling-for-US-1-000.680496.0.html",
  "https://www.notebookcheck.net/Gigabyte-GeForce-RTX-4070-Super-Gaming-OC-12G-Review-Beats-the-RTX-3090-and-RX-7800-XT-for-a-50-premium-over-the-Founders-Edition.801757.0.html",
  "https://www.notebookcheck.net/Intel-Arc-A310-Benchmarks-and-Specs.816033.0.html",
  "https://www.notebookcheck.net/Intel-Arc-A380-Desktop-GPU-Benchmarks-and-Specs.937585.0.html",
  "https://www.notebookcheck.net/Intel-Arc-B580-Benchmarks-and-Specs.954008.0.html",
  "https://www.notebookcheck.net/Intel-Arc-B580-Limited-Edition-desktop-GPU-review-Intel-s-answer-to-AMD-Radeon-RX-and-Nvidia-GeForce-RTX.939607.0.html",
  "https://www.notebookcheck.net/Intel-UHD-Graphics-630-GPU-Benchmarks-and-Specs.257928.0.html",
  "https://www.notebookcheck.net/Intel-UHD-Graphics-770-Alder-Lake-GPU-Benchmarks-and-Specs.633858.0.html",
  "https://www.notebookcheck.net/Intel-UHD-Graphics-Xe-750-32EUs-Rocket-Lake-GPU-Benchmarks-and-Specs.577569.0.html",
  "https://www.notebookcheck.net/KFA2-GeForce-RTX-4070-EX-Gamer-desktop-graphics-card-review-A-quiet-cool-and-frugal-GPU-for-WQHD-gaming.717072.0.html",
  "https://www.notebookcheck.net/League-of-Legends-LoL-Laptop-and-Desktop-Benchmarks.426961.0.html",
  "https://www.notebookcheck.net/Lenovo-IdeaPad-Pro-5-14AHP9-laptop-review-The-powerful-ultraportable-with-Ryzen-8000-and-120-Hz-OLED.815456.0.html",
  "https://www.notebookcheck.net/Lenovo-Yoga-7-2-in-1-laptop-review-Sleek-14-inch-convertible-with-an-OLED-screen.976431.0.html",
  "https://www.notebookcheck.net/MSI-GeForce-GT-1030-2GH-OC-Review.236720.0.html",
  "https://www.notebookcheck.net/Minisforum-EliteMini-UM890-Pro-review-A-powerful-mini-PC-with-AMD-Ryzen-9-and-whisper-quiet-cooling.982755.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GT-1030-Desktop-Graphics-Card.189780.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GT-1030-Desktop.223522.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GT-710-GPU-Benchmarks-and-Specs.508416.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1050-Ti-Desktop.181032.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1060.167603.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1070-Ti-Desktop-GPU-Benchmarks-and-Specs.262056.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1650-Desktop-GPU-Benchmarks-and-Specs.421420.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1650-Super-Desktop-graphics-card-review.518027.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1660-Desktop-GPU-Benchmarks-and-Specs.448672.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-GTX-1660-Super-Desktop-GPU-Benchmarks-and-Specs.448675.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-2060-Super-Desktop-GPU-Benchmarks-and-Specs.426823.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-2080-Ti-Desktop-Graphics-Card.386296.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-3060-Desktop-GPU-Benchmarks-and-Specs.579000.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-3060-Ti-GPU-Benchmarks-and-Specs.513792.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-4060-GPU-Benchmarks-and-Specs.741899.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-4070-Desktop-GPU-Benchmarks-and-Specs.742254.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-5060-Benchmarks-and-Specs.935684.0.html",
  "https://www.notebookcheck.net/Nvidia-GeForce-GTX-1080-Desktop-Review-Pascal-has-arrived.165500.0.html",
  "https://www.notebookcheck.net/Nvidia-GeForce-RTX-4080-Founders-Edition-Review-4K-performance-and-efficiency-champ-that-deserves-sub-US-1-000-pricing.668635.0.html",
  "https://www.notebookcheck.net/Nvidia-GeForce-RTX-5060-Low-Profile-from-Zotac-Powerful-Blackwell-mini-GPU-for-compact-desktop-PCs-review.1107439.0.html",
  "https://www.notebookcheck.net/Rocket-League-Notebook-and-Desktop-Benchmarks.226604.0.html",
  "https://www.notebookcheck.net/Sparkle-Intel-Arc-A380-Elf-desktop-graphics-card-review-What-can-you-expect-from-Intel-s-129-Euro-budget-GPU.815691.0.html",
  "https://www.notebookcheck.net/Valorant-laptop-and-desktop-benchmarks.492863.0.html",
  "https://www.notebookcheck.net/Zotac-Gaming-GeForce-RTX-4070-AMP-Airo-Review-RTX-3080-ish-performance-for-US-200-markup-over-RTX-3070.707067.0.html",
  "https://www.purepc.pl/gta-v-enhanced-test-wydajnosc-wymagania-sprzetowe-ray-tracing-opinia-recenzja?page=0,10",
  "https://www.purepc.pl/gta-v-enhanced-test-wydajnosc-wymagania-sprzetowe-ray-tracing-opinia-recenzja?page=0,6",
  "https://www.purepc.pl/gta-v-enhanced-test-wydajnosc-wymagania-sprzetowe-ray-tracing-opinia-recenzja?page=0,8",
  "https://www.purepc.pl/test-wydajnosci-call-of-duty-modern-warfare-iii-wymagania-sprzetowe-po-staremu-zagracie-na-slabszych-maszynach?page=0,5",
  "https://www.purepc.pl/test-wydajnosci-call-of-duty-modern-warfare-iii-wymagania-sprzetowe-po-staremu-zagracie-na-slabszych-maszynach?page=0,6",
  "https://www.purepc.pl/test-wydajnosci-cyberpunk-2077-phantom-liberty-pc-jak-bardzo-cyberpunk-2077-patch-2-0-podnosi-wymagania-sprzetowe?page=0,7",
  "https://www.tomshardware.com/pc-components/cpus/amd-ryzen-5-5500f-review/2",
  "https://www.tomshardware.com/pc-components/cpus/amd-ryzen-5-7600x3d-review/2",
  "https://www.tomshardware.com/pc-components/cpus/amd-ryzen-7-8700g-cpu-review/3",
  "https://www.tomshardware.com/pc-components/cpus/intel-core-ultra-5-225-review/2",
  "https://www.tomshardware.com/pc-components/cpus/intel-core-ultra-5-250k-plus-review/2",
  "https://www.tomshardware.com/pc-components/cpus/intel-core-ultra-7-270k-plus-vs-ryzen-7-9700x-cpu-faceoff",
  "https://www.tomshardware.com/reviews/best-cheap-cpus,5668.html",
  "https://www.tomshardware.com/reviews/cpu-hierarchy,4312.html",
  "https://www.tomshardware.com/reviews/gpu-hierarchy,4388-2.html",
  "https://www.tomshardware.com/reviews/gpu-hierarchy,4388.html"
];
  const PERF_PROVISIONAL = false;  // researched figures (December 2026), checked against cited sources

  const api = { GAMES, FPS_MODEL, GAME_ORDER, USES, TIERS, PLATFORM, GPUS, IGPUS, CPUS, PERF_SOURCES, PERF_PROVISIONAL };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TMPcbData = api;
})(typeof window !== 'undefined' ? window : globalThis);
