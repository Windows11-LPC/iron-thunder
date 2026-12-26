/**
 * Data-driven vehicle catalogue.
 * Every gameplay-relevant value lives here so new vehicles can be added
 * without touching the simulation code.
 */
export const VEHICLES = [
  {
    id: "t34-85",
    name: "T-34-85",
    code: "OBJECT 135",
    nation: "SOVIET UNION",
    nationZh: "苏联",
    br: "5.7",
    role: "中型坦克",
    type: "tank",
    desc: "可靠的中型坦克，兼顾火力、机动与生产性。利用地形侧翼包抄，避免正面硬换。",
    stats: { firepower: 78, protection: 62, mobility: 82 },
    structure: 980,
    crew: ["commander", "gunner", "driver", "loader"],
    armor: {
      hullFront: 90, hullSide: 45, hullRear: 45,
      turretFront: 90, turretSide: 75, turretRear: 52,
      top: 20, tracks: 20
    },
    gun: {
      name: "85 mm ZiS-S-53",
      short: "85 mm APHE",
      caliber: 85,
      pen: 148,
      damage: 360,
      velocity: 792,
      reload: 7.1,
      dispersion: 0.0016,
      traverse: 24,
      elevationMin: -5,
      elevationMax: 22,
      ammo: 56,
      shell: "BR-365",
      ammoTypes: [
        { id: "aphe", name: "BR-365", kind: "APHE", count: 60, pen: 148, damage: 360, velocity: 792, explosive: true, he: false },
        { id: "apcr", name: "BR-365P", kind: "APCR", count: 20, pen: 210, damage: 230, velocity: 1050, explosive: false, he: false },
        { id: "he", name: "O-365", kind: "HE", count: 12, pen: 18, damage: 190, velocity: 792, explosive: true, he: true }
      ]
    },
    mobility: {
      maxSpeed: 14.5,
      reverseSpeed: 4.2,
      accel: 4.6,
      turnRate: 0.68,
      neutralTurn: 0.9
    },
    dims: { length: 6.6, width: 3.0, hullHeight: 1.55, turretHeight: 0.85 },
    visual: {
      base: 0x596647, accent: 0x2c3725, track: 0x24251f, metal: 0x4b4f45,
      style: "t34", turretScale: [1.0, 1.0, 1.18]
    },
    specs: {
      weapon: "85 mm ZiS-S-53",
      speed: "52 km/h",
      armor: "90 / 45 / 45 mm",
      reload: "7.1 s",
      turret: "24 °/s",
      crew: "4 人",
      loadout: "85 mm BR-365 · 56 发",
      armorFront: 90
    }
  },
  {
    id: "tiger-h1",
    name: "Tiger H1",
    code: "PZ.KPFW. VI",
    nation: "GERMANY",
    nationZh: "德国",
    br: "5.7",
    role: "重型坦克",
    type: "tank",
    desc: "装甲厚重、火炮精准的钢铁堡垒。车体方正、侧面脆弱，摆角与距离控制是生存关键。",
    stats: { firepower: 88, protection: 88, mobility: 54 },
    structure: 1180,
    crew: ["commander", "gunner", "driver", "loader", "radio"],
    armor: {
      hullFront: 102, hullSide: 82, hullRear: 82,
      turretFront: 120, turretSide: 80, turretRear: 80,
      top: 26, tracks: 30
    },
    gun: {
      name: "88 mm KwK 36",
      short: "88 mm APHE",
      caliber: 88,
      pen: 165,
      damage: 410,
      velocity: 773,
      reload: 7.8,
      dispersion: 0.0013,
      traverse: 14,
      elevationMin: -8,
      elevationMax: 17,
      ammo: 92,
      shell: "PzGr 39",
      ammoTypes: [
        { id: "aphe", name: "PzGr 39", kind: "APHE", count: 80, pen: 165, damage: 410, velocity: 773, explosive: true, he: false },
        { id: "apcr", name: "PzGr 40", kind: "APCR", count: 30, pen: 211, damage: 300, velocity: 930, explosive: false, he: false },
        { id: "he", name: "SprGr 39", kind: "HE", count: 16, pen: 15, damage: 220, velocity: 820, explosive: true, he: true }
      ]
    },
    mobility: {
      maxSpeed: 11.5,
      reverseSpeed: 3.5,
      accel: 3.1,
      turnRate: 0.5,
      neutralTurn: 0.65
    },
    dims: { length: 7.3, width: 3.62, hullHeight: 1.68, turretHeight: 0.92 },
    visual: {
      base: 0x77745e, accent: 0x464939, track: 0x252621, metal: 0x55574b,
      style: "tiger", turretScale: [1.12, 1.0, 1.05]
    },
    specs: {
      weapon: "88 mm KwK 36",
      speed: "41 km/h",
      armor: "102 / 82 / 82 mm",
      reload: "7.8 s",
      turret: "14 °/s",
      crew: "5 人",
      loadout: "88 mm PzGr 39 · 92 发",
      armorFront: 102
    }
  },
  {
    id: "p51d",
    name: "P-51D-30",
    code: "MUSTANG",
    nation: "UNITED STATES",
    nationZh: "美国",
    br: "6.0",
    role: "战斗机 · 对地支援",
    type: "plane",
    desc: "高速远程战斗机，六挺 .50 机枪适合压制轻型目标，两枚 500 磅炸弹可对地面装甲实施精确打击。",
    stats: { firepower: 72, protection: 46, mobility: 92 },
    structure: 340,
    crew: ["pilot"],
    armor: {
      hullFront: 12, hullSide: 8, hullRear: 8,
      turretFront: 0, turretSide: 0, turretRear: 0,
      top: 8, tracks: 0
    },
    plane: {
      maxSpeed: 196,
      minSpeed: 68,
      accel: 21,
      pitchRate: 1.25,
      rollRate: 2.45,
      yawRate: 0.55,
      throttle: 0.78,
      maxG: 9,
      gunName: "6 × 12.7 mm M2 Browning",
      gunCaliber: 12.7,
      gunDamage: 17,
      gunPen: 32,
      gunVelocity: 890,
      fireRate: 12,
      ammo: 1880,
      bombs: 2,
      bombName: "AN-M64 500 lb",
      bombRadius: 17,
      bombDamage: 900,
      wingspan: 11.3,
      length: 9.8
    },
    visual: {
      base: 0xb9bdb7, accent: 0xd9b244, track: 0x2a2b28, metal: 0x767c78,
      style: "p51"
    },
    specs: {
      weapon: "6 × 12.7 mm M2",
      speed: "703 km/h",
      armor: "全金属半硬壳",
      reload: "—",
      turret: "—",
      crew: "1 人",
      loadout: "12.7 mm × 1880 · 2 × 500 lb",
      armorFront: 12
    }
  },
  {
    id: "bf109f4",
    name: "Bf 109 F-4",
    code: "FRIEDRICH",
    nation: "GERMANY",
    nationZh: "德国",
    br: "5.7",
    role: "战斗机 · 制空",
    type: "plane",
    desc: "轻巧敏捷的德式战斗机，20 mm 机炮对空对地均有威胁。爬升与滚转优异，但高速俯冲时需注意机体强度。",
    stats: { firepower: 80, protection: 42, mobility: 96 },
    structure: 300,
    crew: ["pilot"],
    armor: {
      hullFront: 10, hullSide: 6, hullRear: 6,
      turretFront: 0, turretSide: 0, turretRear: 0,
      top: 6, tracks: 0
    },
    plane: {
      maxSpeed: 178,
      minSpeed: 62,
      accel: 23,
      pitchRate: 1.45,
      rollRate: 2.8,
      yawRate: 0.7,
      throttle: 0.8,
      maxG: 10,
      gunName: "20 mm MG 151 + 2 × 7.92 mm",
      gunCaliber: 20,
      gunDamage: 26,
      gunPen: 38,
      gunVelocity: 820,
      fireRate: 10,
      ammo: 620,
      bombs: 1,
      bombName: "SC 250",
      bombRadius: 15,
      bombDamage: 820,
      wingspan: 9.9,
      length: 8.9
    },
    visual: {
      base: 0x777d7a, accent: 0xd6ab3f, track: 0x2a2b28, metal: 0x555b58,
      style: "bf109"
    },
    specs: {
      weapon: "20 mm MG 151",
      speed: "635 km/h",
      armor: "全金属半硬壳",
      reload: "—",
      turret: "—",
      crew: "1 人",
      loadout: "20 mm × 200 · 7.92 mm × 1000",
      armorFront: 10
    }
  },
  {
    id: "ztz99a",
    name: "ZTZ-99A",
    code: "TYPE 99A · 陆战之王",
    nation: "CHINA",
    nationZh: "中国",
    br: "12.0",
    role: "主战坦克",
    type: "tank",
    desc: "中国第三代主战坦克改进型。楔形复合装甲、125 mm 滑膛炮与自动装弹机，正面防护与火力都极为突出；侧面和顶部仍是弱点。",
    stats: { firepower: 96, protection: 92, mobility: 78 },
    structure: 1500,
    crew: ["commander", "gunner", "driver"],
    armor: {
      hullFront: 680, hullSide: 180, hullRear: 120,
      turretFront: 780, turretSide: 250, turretRear: 150,
      top: 40, tracks: 60
    },
    gun: {
      name: "125 mm ZPT-98",
      short: "125 mm APFSDS",
      caliber: 125,
      pen: 580,
      damage: 520,
      velocity: 1740,
      reload: 7.1,
      dispersion: 0.001,
      traverse: 40,
      elevationMin: -6,
      elevationMax: 14,
      ammo: 38,
      shell: "DTW-125",
      ammoTypes: [
        { id: "apfsds", name: "DTW-125", kind: "APFSDS", count: 40, pen: 580, damage: 520, velocity: 1740, explosive: false, he: false },
        { id: "heat", name: "DTB-125", kind: "HEAT", count: 18, pen: 480, damage: 610, velocity: 920, explosive: true, he: false },
        { id: "he", name: "DTP-125", kind: "HE", count: 10, pen: 30, damage: 300, velocity: 850, explosive: true, he: true }
      ]
    },
    mobility: {
      maxSpeed: 18.5,
      reverseSpeed: 8.0,
      accel: 6.2,
      turnRate: 0.85,
      neutralTurn: 1.1
    },
    dims: { length: 7.6, width: 3.5, hullHeight: 1.7, turretHeight: 0.8 },
    visual: {
      base: 0x5d6651, accent: 0x373d2e, track: 0x20221e, metal: 0x4a4d43,
      style: "99a", turretScale: [1.15, 1.0, 1.08]
    },
    specs: {
      weapon: "125 mm ZPT-98",
      speed: "67 km/h",
      armor: "680 / 180 / 120 mm",
      reload: "7.1 s · 自动装弹",
      turret: "40 °/s",
      crew: "3 人",
      loadout: "125 mm DTW-125 · 38 发",
      armorFront: 780
    }
  },
  {
    id: "hq19",
    name: "红旗-19",
    code: "HQ-19 · 区域反导",
    nation: "CHINA",
    nationZh: "中国",
    br: "12.7",
    role: "区域防空 · 反导拦截",
    type: "spaag",
    desc: "机动式区域防空/反导系统，相控阵雷达加垂直冷发射，能拦飞机也能拦导弹；车体装甲薄，别和主战坦克对射。",
    stats: { firepower: 88, protection: 38, mobility: 76 },
    structure: 900,
    crew: ["commander", "driver", "operator"],
    armor: {
      hullFront: 40, hullSide: 25, hullRear: 20,
      turretFront: 30, turretSide: 20, turretRear: 20,
      top: 15, tracks: 30
    },
    gun: {
      name: "HQ-19 拦截弹",
      short: "HQ-19 SAM",
      caliber: 0,
      pen: 0,
      damage: 320,
      velocity: 780,
      reload: 11,
      traverse: 70,
      elevationMin: -5,
      elevationMax: 82,
      ammoTypes: [
        { id: "sam", name: "HQ-19", kind: "SAM", count: 6, pen: 0, damage: 800, velocity: 950, explosive: true, he: true }
      ]
    },
    mobility: {
      maxSpeed: 19,
      reverseSpeed: 9,
      accel: 6.8,
      turnRate: 0.95,
      neutralTurn: 1.2
    },
    dims: { length: 11.0, width: 3.4, hullHeight: 2.4, turretHeight: 1.9 },
    visual: {
      base: 0x5b6350, accent: 0x33382c, track: 0x1d1f1b, metal: 0x525750,
      style: "hq19"
    },
    specs: {
      weapon: "HQ-19 拦截弹",
      speed: "68 km/h",
      armor: "40 / 25 / 20 mm",
      reload: "7.5 s",
      turret: "70 °/s",
      crew: "3 人",
      loadout: "HQ-19 ×6 · 相控阵制导",
      armorFront: 40
    }
  },
  {
    id: "j16",
    name: "J-16",
    code: "SHENYANG · 重型多用途",
    nation: "CHINA",
    nationZh: "中国",
    br: "13.0",
    role: "多用途战斗机 · 超视距",
    type: "plane",
    desc: "双发双座重型多用途战斗机，可挂载 PL-15 / PL-16 / PL-17 空空导弹执行超视距拦截，同时保留 30 mm 机炮与对地航弹。",
    stats: { firepower: 96, protection: 56, mobility: 86 },
    structure: 480,
    crew: ["pilot"],
    armor: {
      hullFront: 18, hullSide: 12, hullRear: 12,
      turretFront: 0, turretSide: 0, turretRear: 0,
      top: 12, tracks: 0
    },
    plane: {
      maxSpeed: 230,
      minSpeed: 80,
      accel: 31,
      pitchRate: 1.08,
      rollRate: 2.05,
      yawRate: 0.58,
      throttle: 0.82,
      maxG: 10,
      gunName: "30 mm GSh-30-1",
      gunCaliber: 30,
      gunDamage: 48,
      gunPen: 65,
      gunVelocity: 950,
      fireRate: 10,
      ammo: 180,
      bombs: 2,
      bombName: "250 kg 航弹",
      bombRadius: 20,
      bombDamage: 1080,
      wingspan: 14.7,
      length: 21.9,
      chaseDistance: 27,
      hitRadius: 7,
      flares: 30
    },
    missileLoadout: { pl15: 2, pl16: 2, pl17: 2, pl10: 2 },
    hardpoints: [
      { label: "左内", kind: "external", types: ["pl15", "pl16", "pl17", "empty"], default: "pl15", mount: [-2.6, -0.89, -2.6] },
      { label: "右内", kind: "external", types: ["pl15", "pl16", "pl17", "empty"], default: "pl15", mount: [2.6, -0.89, -2.6] },
      { label: "左中", kind: "external", types: ["pl15", "pl16", "pl17", "empty"], default: "pl15", mount: [-4.3, -0.89, -3.3] },
      { label: "右中", kind: "external", types: ["pl15", "pl16", "pl17", "empty"], default: "pl15", mount: [4.3, -0.89, -3.3] },
      { label: "左外", kind: "external", types: ["pl10", "pl15", "bomb", "empty"], default: "pl10", mount: [-6.0, -0.89, -4.0] },
      { label: "右外", kind: "external", types: ["pl10", "pl15", "bomb", "empty"], default: "pl10", mount: [6.0, -0.89, -4.0] }
    ],
    visual: {
      base: 0x68736f, accent: 0xb94a3f, track: 0x292b28, metal: 0x414946,
      style: "j16"
    },
    specs: {
      weapon: "30 mm GSh-30-1",
      speed: "828 km/h（游戏内）",
      armor: "全金属半硬壳",
      reload: "—",
      turret: "—",
      crew: "1 人",
      loadout: "30 mm ×180 · PL-15/16/17 ×6",
      armorFront: 18
    }
  },
  {
    id: "q5",
    name: "强五D",
    code: "NANCHANG · 强击机",
    nation: "CHINA",
    nationZh: "中国",
    br: "9.7",
    role: "强击机 · 战术核打击",
    type: "plane",
    desc: "强五D 强击机，翼下可挂 1 枚战术核弹执行对地核打击；投放后必须立刻脱离，冲击波对自机同样致命。",
    stats: { firepower: 99, protection: 48, mobility: 68 },
    structure: 420,
    crew: ["pilot"],
    armor: {
      hullFront: 16, hullSide: 12, hullRear: 12,
      turretFront: 0, turretSide: 0, turretRear: 0,
      top: 10, tracks: 0
    },
    plane: {
      maxSpeed: 208,
      minSpeed: 74,
      accel: 26,
      pitchRate: 1.02,
      rollRate: 2.0,
      yawRate: 0.55,
      throttle: 0.8,
      maxG: 8,
      gunName: "2 × 23 mm 23-1 航炮",
      gunCaliber: 23,
      gunDamage: 36,
      gunPen: 48,
      gunVelocity: 880,
      fireRate: 11,
      ammo: 200,
      bombs: 0,
      bombName: "250 kg 航弹",
      bombRadius: 20,
      bombDamage: 1080,
      wingspan: 9.7,
      length: 16.7,
      chaseDistance: 25,
      hitRadius: 5.5,
      flares: 16
    },
    missileLoadout: {},
    hardpoints: [
      { types: ["nuke", "bomb"], default: "nuke" },
      { types: ["bomb", "nuke"], default: "bomb" }
    ],
    visual: { base: 0x5a6a5c, accent: 0x2c332c, track: 0x1d1f1b, metal: 0x525750, style: "q5" },
    specs: {
      weapon: "2 × 23 mm 航炮 · 核弹挂点",
      speed: "748 km/h（游戏内）",
      structure: "全金属半硬壳",
      reload: "—",
      turret: "—",
      crew: "1 人",
      loadout: "战术核弹 ×1 · 250 kg 航弹 ×1",
      armorFront: 16
    }
  },
  {
    id: "j20",
    name: "J-20",
    code: "CHENGDU · 隐身制空",
    nation: "CHINA",
    nationZh: "中国",
    br: "13.7",
    role: "隐身战斗机 · 超视距",
    type: "plane",
    desc: "第五代隐身战斗机，雷达特征小，侧重超视距拦截与先敌发射；没有航炮，全靠 PL-15 / PL-17 / PL-10 作战，近距离缠斗不如 J-16 灵活。",
    stats: { firepower: 98, protection: 58, mobility: 80 },
    structure: 460,
    crew: ["pilot"],
    armor: {
      hullFront: 18, hullSide: 12, hullRear: 12,
      turretFront: 0, turretSide: 0, turretRear: 0,
      top: 12, tracks: 0
    },
    plane: {
      maxSpeed: 248,
      minSpeed: 82,
      accel: 34,
      pitchRate: 1.0,
      rollRate: 1.9,
      yawRate: 0.55,
      throttle: 0.82,
      maxG: 9,
      gunName: "无航炮",
      gunCaliber: 0,
      gunDamage: 0,
      gunPen: 0,
      gunVelocity: 1,
      fireRate: 1,
      ammo: 0,
      bombs: 2,
      bombName: "250 kg 航弹",
      bombRadius: 20,
      bombDamage: 1080,
      wingspan: 13.0,
      length: 20.3,
      chaseDistance: 26,
      hitRadius: 6.4,
      flares: 30,
      stealth: 0.42
    },
    // 内舱：主弹舱 4 发 + 左右侧弹舱各 1 发 = 6 发；其余 12 发全在 6 个翼下双联外挂上。
    missileLoadout: { pl15: 16, pl10: 2, pl16: 0, pl17: 0 },
    hardpoints: [
      { label: "主弹舱", kind: "internal", count: 4, types: ["pl15", "pl16", "pl17"], default: "pl15", mount: [0, -1.82, -1.0] },
      { label: "侧弹舱 左", kind: "internal", count: 1, types: ["pl10", "pl15"], default: "pl10", mount: [-1.15, -1.82, -0.3] },
      { label: "侧弹舱 右", kind: "internal", count: 1, types: ["pl10", "pl15"], default: "pl10", mount: [1.15, -1.82, -0.3] },
      { label: "外挂 左内", kind: "external", count: 2, types: ["pl15", "pl16", "pl17", "pl10", "empty"], default: "pl15", mount: [-2.5, -1.06, -4.4] },
      { label: "外挂 左中", kind: "external", count: 2, types: ["pl15", "pl16", "pl17", "pl10", "empty"], default: "pl15", mount: [-4.0, -1.12, -5.4] },
      { label: "外挂 左外", kind: "external", count: 2, types: ["pl15", "pl16", "pl17", "pl10", "empty"], default: "pl15", mount: [-5.3, -1.17, -6.2] },
      { label: "外挂 右内", kind: "external", count: 2, types: ["pl15", "pl16", "pl17", "pl10", "empty"], default: "pl15", mount: [2.5, -1.06, -4.4] },
      { label: "外挂 右中", kind: "external", count: 2, types: ["pl15", "pl16", "pl17", "pl10", "empty"], default: "pl15", mount: [4.0, -1.12, -5.4] },
      { label: "外挂 右外", kind: "external", count: 2, types: ["pl15", "pl16", "pl17", "pl10", "empty"], default: "pl15", mount: [5.3, -1.17, -6.2] }
    ],
    visual: {
      base: 0x8a9490, accent: 0xb94a3f, track: 0x292b28, metal: 0x414946,
      style: "j20"
    },
    specs: {
      weapon: "无航炮 · 纯导弹",
      speed: "893 km/h（游戏内）",
      armor: "隐身涂层 / 复合材料",
      reload: "—",
      turret: "—",
      crew: "1 人",
      loadout: "内舱 6 发（主舱 4 + 侧舱 2）+ 外挂 12 发 = 18 发",
      armorFront: 18
    }
  },
  {
    id: "su35",
    name: "Su-35S",
    code: "FLANKER-E",
    nation: "RUSSIA",
    nationZh: "俄罗斯",
    br: "13.0",
    role: "制空战斗机 · 敌机",
    type: "plane",
    desc: "高机动双发重型战斗机。作为红队空中巡逻力量出现，会主动追击玩家战机并用机炮攻击。",
    stats: { firepower: 90, protection: 55, mobility: 92 },
    structure: 500,
    crew: ["pilot"],
    armor: {
      hullFront: 18, hullSide: 12, hullRear: 12,
      turretFront: 0, turretSide: 0, turretRear: 0,
      top: 12, tracks: 0
    },
    plane: {
      maxSpeed: 225,
      minSpeed: 78,
      accel: 30,
      pitchRate: 1.15,
      rollRate: 2.25,
      yawRate: 0.62,
      throttle: 0.82,
      maxG: 10,
      gunName: "30 mm GSh-30-1",
      gunCaliber: 30,
      gunDamage: 26,
      gunPen: 62,
      gunVelocity: 940,
      fireRate: 11,
      ammo: 150,
      bombs: 0,
      bombName: "",
      bombRadius: 0,
      bombDamage: 0,
      wingspan: 14.75,
      length: 21.9,
      chaseDistance: 19.5,
      hitRadius: 7,
      flares: 24
    },
    visual: {
      base: 0x707c82, accent: 0xb54a3f, track: 0x292b28, metal: 0x414946,
      style: "j16"
    },
    specs: {
      weapon: "30 mm GSh-30-1",
      speed: "810 km/h（游戏内）",
      armor: "全金属半硬壳",
      reload: "—",
      turret: "—",
      crew: "1 人",
      loadout: "30 mm ×150",
      armorFront: 18
    }
  }
];

export const MISSILES = {
  pl15: {
    id: "pl15", name: "PL-15", code: "PL-15E", range: 50000,
    speed: 1450, turnRate: 2.3, damage: 780, radius: 30, life: 45,
    seeker: "ARH",
    desc: "主动雷达制导中远距空空导弹，射程 50 km，干扰弹无法欺骗。"
  },
  pl16: {
    id: "pl16", name: "PL-16", code: "PL-16", range: 80000,
    speed: 1650, turnRate: 2.0, damage: 860, radius: 34, life: 60,
    seeker: "ARH",
    desc: "增程型主动雷达空空导弹，射程 80 km。"
  },
  pl17: {
    id: "pl17", name: "PL-17", code: "PL-17", range: 120000,
    speed: 1850, turnRate: 1.8, damage: 980, radius: 38, life: 80,
    seeker: "ARH",
    desc: "超远程空空导弹，真实射程约 200 km，游戏内压缩到 120 km。"
  },
  pl10: {
    id: "pl10", name: "PL-10", code: "PL-10E", range: 20000,
    speed: 1100, turnRate: 3.4, damage: 620, radius: 16, life: 25,
    seeker: "IR", flareResistance: 0.55,
    desc: "红外成像格斗弹，会被干扰弹诱骗。"
  },
  r73: {
    id: "r73", name: "R-73", code: "R-73", range: 200,
    speed: 370, turnRate: 2.0, damage: 340, radius: 12, life: 6,
    seeker: "IR", flareResistance: 0.55,
    desc: "红外格斗弹，可以被干扰弹骗走。"
  },
  hq19: {
    // Balance pass: slower, far less agile and no longer a one-shot kill;
    // C chaff/flares can now seduce it, matching the "C 干扰弹" HUD warning.
    id: "hq19", name: "HQ-19", code: "HQ-19", range: 1000,
    speed: 500, turnRate: 1.15, damage: 320, radius: 14, life: 11,
    seeker: "ARH", chaffVulnerable: true, flareResistance: 0.5,
    desc: "区域防空/反导拦截弹，雷达制导；C 干扰弹（箔条）可诱骗，急转/贴地也能甩掉。"
  }
};

export const MISSILE_ORDER = ["pl15", "pl16", "pl17", "pl10"];

export const VEHICLE_MAP = new Map(VEHICLES.map(v => [v.id, v]));

export function getVehicle(id) {
  return VEHICLE_MAP.get(id) || VEHICLES[0];
}

export const BOT_NAMES = {
  blue: ["铁砧", "游隼", "白桦", "远山", "北风", "渡鸦", "熔炉", "灯塔"],
  red: ["猎犬", "灰狼", "黑隼", "峭壁", "赤狐", "雷暴", "铁十字", "暗河"]
};

// Friendly AWACS: never fires, but its radar can guide friendly missiles.
export const AWACS_DEF = {
  id: "awacs",
  name: "空警-500",
  code: "KJ-500 · 预警机",
  nation: "CHINA",
  nationZh: "中国",
  type: "awacs",
  structure: 900,
  crew: ["crew"],
  armor: { hullFront: 40, hullSide: 40, hullRear: 40, turretFront: 40, turretSide: 40, turretRear: 40, top: 40, tracks: 40 },
  dims: { length: 34, width: 46, hullHeight: 4, turretHeight: 2 },
  visual: { base: 0xa9b2b6, accent: 0x272d31, track: 0x1d1f1b, metal: 0x525750, style: "awacs" },
  specs: { weapon: "无武装 · 雷达中继", crew: "12 人" }
};

export const MAP = {
  name: "河湾前哨",
  subtitle: "BELARUS · RIVER OUTPOST",
  size: 7000,
  boundary: 60000,
  cap: { x: 4, z: -4, radius: 30, name: "A" },
  spawns: {
    blue: { x: -20, z: -1080 },
    red: { x: 20, z: 1080 }
  },
  airSpawns: {
    blue: { x: -40, z: -1240, y: 280, heading: 0 },
    // Red CAP starts as a real BVR contact ~25 km out, not on top of you.
    red: { x: 10, z: 25000, y: 2500, heading: Math.PI }
  },
  timeLimit: 900
};

/** Bot lineups: light on data, easy to customise per match. */
export const BOT_LINEUP = {
  blue: [
    { vehicle: "t34-85", skill: 0.66 },
    { vehicle: "t34-85", skill: 0.58 },
    { vehicle: "tiger-h1", skill: 0.62 }
  ],
  red: [
    { vehicle: "hq19", skill: 0.75 },
    { vehicle: "t34-85", skill: 0.62 },
    { vehicle: "tiger-h1", skill: 0.7 },
    { vehicle: "t34-85", skill: 0.54 },
    { vehicle: "tiger-h1", skill: 0.6 }
  ]
};
