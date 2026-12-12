'use strict';

// PC Builder reference data: games, uses, budget tiers and the performance
// tables behind the FPS estimates.
//
// FPS model (shown to customers as "about"):
//   fps = min( game.base1080High * gpuIndex/100 * settings[s] * res[r],
//              game.cpuCap * cpuIndex/100 )
//   gpuIndex: 1080p raster performance, RTX 5060 = 100 (integrated graphics on
//             the same scale). cpuIndex: gaming performance, Ryzen 7 9700X = 100.
// Figures come from published benchmarks (TechPowerUp, Tom's Hardware,
// Hardware Unboxed, notebookcheck); sources are listed in PERF_SOURCES.
(function (root) {
  const GAMES = {
  "fortnite": {
    "installGB": 100,
    "name": "Fortnite",
    "base1080High": 150,
    "cpuCap": 240,
    "settings": {
      "low": 1.6,
      "medium": 1.3,
      "high": 1,
      "ultra": 0.55
    },
    "res1440": 0.72,
    "res2160": 0.42,
    "minVramGB": 6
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
    "base1080High": 160,
    "cpuCap": 240,
    "settings": {
      "low": 1.5,
      "medium": 1.35,
      "high": 1,
      "ultra": 0.95
    },
    "res1440": 0.8,
    "res2160": 0.48,
    "minVramGB": 4
  },
  "cod": {
    "installGB": 250,
    "name": "Call of Duty",
    "base1080High": 120,
    "cpuCap": 250,
    "settings": {
      "low": 1.5,
      "medium": 1.3,
      "high": 1,
      "ultra": 0.9
    },
    "res1440": 0.71,
    "res2160": 0.42,
    "minVramGB": 8
  },
  "cs2": {
    "installGB": 60,
    "name": "Counter-Strike 2",
    "base1080High": 340,
    "cpuCap": 520,
    "settings": {
      "low": 1.35,
      "medium": 1.2,
      "high": 1,
      "ultra": 0.9
    },
    "res1440": 0.68,
    "res2160": 0.36,
    "minVramGB": 4
  },
  "valorant": {
    "installGB": 40,
    "name": "Valorant",
    "base1080High": 550,
    "cpuCap": 650,
    "settings": {
      "low": 1.25,
      "medium": 1.1,
      "high": 1,
      "ultra": 0.95
    },
    "res1440": 0.68,
    "res2160": 0.4,
    "minVramGB": 3
  },
  "lol": {
    "installGB": 25,
    "name": "League of Legends",
    "base1080High": 1200,
    "cpuCap": 450,
    "settings": {
      "low": 1.2,
      "medium": 1.1,
      "high": 1,
      "ultra": 0.95
    },
    "res1440": 0.8,
    "res2160": 0.55,
    "minVramGB": 2
  },
  "rocket": {
    "installGB": 30,
    "name": "Rocket League",
    "base1080High": 400,
    "cpuCap": 550,
    "settings": {
      "low": 1.6,
      "medium": 1.25,
      "high": 1,
      "ultra": 0.95
    },
    "res1440": 0.65,
    "res2160": 0.38,
    "minVramGB": 2
  },
  "gta": {
    "installGB": 120,
    "name": "GTA V",
    "base1080High": 150,
    "cpuCap": 170,
    "settings": {
      "low": 1.4,
      "medium": 1.2,
      "high": 1,
      "ultra": 0.85
    },
    "res1440": 0.68,
    "res2160": 0.35,
    "minVramGB": 6
  },
  "cyber": {
    "installGB": 90,
    "name": "Cyberpunk 2077",
    "base1080High": 100,
    "cpuCap": 170,
    "settings": {
      "low": 1.45,
      "medium": 1.2,
      "high": 1,
      "ultra": 0.89
    },
    "res1440": 0.6,
    "res2160": 0.27,
    "minVramGB": 6
  },
  "bg3": {
    "installGB": 150,
    "name": "Baldur's Gate 3",
    "base1080High": 130,
    "cpuCap": 150,
    "settings": {
      "low": 1.4,
      "medium": 1.15,
      "high": 1,
      "ultra": 0.97
    },
    "res1440": 0.7,
    "res2160": 0.36,
    "minVramGB": 6
  }
};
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
    "index": 240,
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
    "index": 63,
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
  "https://www.notebookcheck.net/EA-Sports-FC-25-review-Laptop-and-desktop-benchmarks.895607.0.html",
  "https://www.notebookcheck.net/League-of-Legends-LoL-Laptop-and-Desktop-Benchmarks.426961.0.html",
  "https://www.notebookcheck.net/NVIDIA-GeForce-RTX-5060-Benchmarks-and-Specs.935684.0.html",
  "https://www.notebookcheck.net/Nvidia-GeForce-RTX-5060-Low-Profile-from-Zotac-Powerful-Blackwell-mini-GPU-for-compact-desktop-PCs-review.1107439.0.html",
  "https://www.notebookcheck.net/Rocket-League-Notebook-and-Desktop-Benchmarks.226604.0.html",
  "https://www.notebookcheck.net/Valorant-laptop-and-desktop-benchmarks.492863.0.html",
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

  const api = { GAMES, GAME_ORDER, USES, TIERS, PLATFORM, GPUS, IGPUS, CPUS, PERF_SOURCES, PERF_PROVISIONAL };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TMPcbData = api;
})(typeof window !== 'undefined' ? window : globalThis);
