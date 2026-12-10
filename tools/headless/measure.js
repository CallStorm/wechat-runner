/**
 * 手感测量：把「按住多久跳多高」跑成实测数字。
 *
 * 这是文档里所有手感数字的**唯一来源**。
 * 改了物理参数就跑一次 `node tools/headless/measure.js`，
 * 把输出贴回 README.md 和 docs/GAMEPLAY.md；
 * CI（tools/headless/check-docs.js）会校验文档里的数字跟实测一致。
 *
 * 为什么要这么较真：
 *   v1 的真实缺陷是「判定框参数 / 文档数字 / 无头测试假数据」三处各抄各的，
 *   改了一处另外两处没跟着改 —— 玩家能视觉撞进出租车三分之一却不掉血，而 CI 是绿的。
 *
 * 关键点：**跳跃高度不是用公式推的，是走玩家真正的手势路径测出来的** ——
 * wx.onTouchStart → onTouchMove（上滑触发）→ 按住 N 帧 → onTouchEnd。
 * 所以「轻点是跳、滑动是跳、手指还按着就跳得更高」这些规则本身都在被测，
 * 公式推出来的数只能用来做**交叉验证**（见 selfCheck）。
 *
 * 用法：node tools/headless/measure.js
 */

const path = require('path');
const runtime = require('./runtime');
const ROOT = runtime.ROOT;

// 假的 wx 运行时跟冒烟测试共用（tools/headless/runtime.js）：
// 贴图尺寸运行时读 assets/img/ 下真实 PNG 的 IHDR，两边必须一致。
const { touchHandlers } = runtime.installFakeWx();

const Game = require(path.join(ROOT, 'src', 'game'));
const cfg = require(path.join(ROOT, 'src', 'config'));
const World = require(path.join(ROOT, 'src', 'entities'));

const DT = 1 / 60;

/**
 * 测量档位。
 *   gesture = 'tap'   按下抬手在同一帧（轻点）
 *   gesture = 'swipe' 按下 → 上滑（触发跳跃）→ 按住 hold 帧 → 松手
 *   hold = -1 时表示一直按住到落地为止（满按）
 */
const TIERS = [
  { key: 'tap', label: '轻点', gesture: 'tap', hold: 0 },
  { key: '6', label: '短按（0.10 秒）', gesture: 'swipe', hold: 6 },
  { key: '12', label: '中按（0.20 秒）', gesture: 'swipe', hold: 12 },
  { key: 'max', label: '满按', gesture: 'swipe', hold: -1 },
];

// ------------------------------------------------------------------
// 跑一次跳跃
// ------------------------------------------------------------------

/** 一个干净的游戏实例：测量期间不生成障碍，避免被撞到打断跳跃。 */
function makeGame() {
  const canvas = wx.createCanvas();
  const game = new Game(canvas);
  game.bindInput();
  runtime.loadFakeAssets();
  game.state = 'playing';
  game.resetRun();
  // 障碍会让人「被顶一下」弹起来，高度就测不准了 —— 测量时世界是空的
  game.world.update = function () {};
  game.world.items.length = 0;
  return game;
}

/**
 * 跑一次完整的跳跃手势，返回高度/滞空采样。
 * @returns {{peak:number, airTime:number, samples:Array}}
 */
function runJump(tier) {
  const game = makeGame();
  const p = game.player;
  const pt0 = { clientX: 400, clientY: 300 };
  const pt1 = { clientX: 400, clientY: 210 };      // 上滑 90 像素 = 166 设计单位

  let released = false;
  touchHandlers.start({ touches: [pt0] });
  if (tier.gesture === 'tap') {
    // 轻点：按下抬手在同一帧 —— 走 onTouchEnd 里的「轻点 = 跳」分支
    touchHandlers.end({ changedTouches: [pt0] });
    released = true;
  } else {
    // 上滑：走 onTouchMove 里的「上滑 = 跳」分支
    touchHandlers.move({ touches: [pt1] });
  }

  const samples = [];
  let launchFrame = -1;
  let landFrame = -1;
  let t = 0;

  for (let i = 0; i < 600; i++) {
    // 固定按住帧数的档位：到点就松手
    if (!released && tier.gesture === 'swipe' && tier.hold >= 0 && i === tier.hold) {
      touchHandlers.end({ changedTouches: [pt1] });
      released = true;
    }
    game.update(DT);
    t += DT;
    samples.push({ t: t, y: p.y });

    if (p.y > 0.0001 && launchFrame < 0) launchFrame = i;
    if (launchFrame >= 0 && p.y <= 0.0001 && p.onGround) {
      // 落地（满按档位到这里才松手）
      if (!released) {
        touchHandlers.end({ changedTouches: [pt1] });
        released = true;
      }
      landFrame = i;
      break;
    }
  }

  let peak = 0;
  samples.forEach(function (s) { if (s.y > peak) peak = s.y; });

  return {
    peak: peak,
    airTime: launchFrame >= 0 && landFrame >= 0 ? (landFrame - launchFrame) * DT : 0,
    samples: samples,
  };
}

/**
 * 玩家**连续**高于 h 的那段时间（秒），穿越点做线性插值。
 *
 * 为什么用「高于的时间」而不是「最高点」来判断能不能过：
 *   碰撞判定是「只要有一帧脚底低于障碍高度就算撞」，
 *   所以能不能过取决于「高于障碍的这段时间够不够长」，
 *   而不只是峰值够不够高。峰值高但窗口短，同样会撞。
 */
function aboveWindow(samples, h) {
  let enter = null;
  let exit = null;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const ya = a.y - h;
    const yb = b.y - h;
    if (ya <= 0 && yb > 0) {
      const k = ya / (ya - yb);
      const tc = a.t + (b.t - a.t) * k;
      if (enter === null) enter = tc;
    } else if (ya > 0 && yb <= 0) {
      const k = ya / (ya - yb);
      exit = a.t + (b.t - a.t) * k;
    }
  }
  if (enter === null || exit === null) return 0;
  return exit - enter;
}

// ------------------------------------------------------------------
// 测所有档位
// ------------------------------------------------------------------

/** 障碍在一个速度下穿过命中窗口需要的时间（秒）。 */
function passTime(speed) {
  return (2 * cfg.collision.hitZ) / speed;
}

/** 最坏情况：起步速度最慢，窗口最长，最难覆盖。 */
const WORST_PASS = passTime(cfg.speed.start);

function measureAll() {
  const tiers = TIERS.map(function (tier) {
    const r = runJump(tier);
    return {
      key: tier.key,
      label: tier.label,
      peak: r.peak,
      airTime: r.airTime,
      samples: r.samples,
      clears: [],
    };
  });

  // 障碍表：能不能过 = 「高于障碍的时间」≥「穿过判定窗口的时间」（最坏速度）
  const obstacles = World.OBSTACLES.map(function (def) {
    const o = {
      key: def.key,
      name: def.name,
      vh: def.vh,
      hw: def.hw,
      h: def.h,
      clear: {},
      margin: {},
    };
    tiers.forEach(function (tier) {
      const above = aboveWindow(tier.samples, def.h);
      const ok = above >= WORST_PASS;
      o.clear[tier.key] = ok;
      o.margin[tier.key] = above - WORST_PASS;
      if (ok) tier.clears.push(def.name);
    });
    return o;
  });

  const byKey = {};
  tiers.forEach(function (t) { byKey[t.key] = t; });

  const maxTier = byKey.max;
  const jumpables = obstacles.filter(function (o) { return o.clear.max; });
  const taxi = obstacles.filter(function (o) { return !o.clear.max && o.vh >= 1.5; })[0] ||
               obstacles[0];

  const m = {
    tiers: tiers,
    byKey: byKey,
    obstacles: obstacles,
    jumpables: jumpables,
    taxi: taxi,
    maxJump: { height: maxTier.peak, airTime: maxTier.airTime },
    passTime: {
      worst: WORST_PASS,
      start: passTime(cfg.speed.start),
      max: passTime(cfg.speed.max),
    },
    minGap: cfg.difficulty.gapTimeMin,
    maxGap: cfg.difficulty.gapTimeStart,
  };

  m.problems = selfCheck(m);
  return m;
}

// ------------------------------------------------------------------
// 自查：实测值跟 config.js 的推导关系对不对得上
// ------------------------------------------------------------------

/**
 * 离散积分下的跳跃峰值（跟 Player.updateJump 完全同一种积分顺序）。
 *
 * 为什么要按帧算而不是用闭式公式 H = v²/(2g)：
 *   连续公式比实测高 4~9%（帧数越少差得越多）——
 *   因为游戏每帧是「先扣重力、再位移」，起步那半帧的速度没算进去。
 *   文档写的是实测值，所以校验也必须用同一种算法，否则永远差一截。
 */
function discretePeak(v, g, dt) {
  let y = 0;
  let vy = v;
  let maxY = 0;
  for (let i = 0; i < 2000; i++) {
    vy -= g * dt;
    y += vy * dt;
    if (y > maxY) maxY = y;
    if (vy <= 0 && i > 0) break;
  }
  return maxY;
}

function selfCheck(m) {
  const p = cfg.physics;
  const problems = [];

  // 1) 满按高度：按帧重算一遍，必须跟实测一致
  const calcMax = discretePeak(p.jumpVelocity, p.gravity * p.holdGravityScale, DT);
  if (Math.abs(calcMax - m.maxJump.height) > 0.002) {
    problems.push('满按高度实测 ' + m.maxJump.height.toFixed(3) +
      ' 米，按帧重算 ' + calcMax.toFixed(3) + ' 米，对不上');
  }

  // 2) 轻点高度：起跳时手指已经松开 → 初速先砍一刀
  const calcTap = discretePeak(p.jumpVelocity * p.jumpCut, p.gravity, DT);
  if (Math.abs(calcTap - m.byKey.tap.peak) > 0.002) {
    problems.push('轻点高度实测 ' + m.byKey.tap.peak.toFixed(3) +
      ' 米，按帧重算 ' + calcTap.toFixed(3) + ' 米，对不上');
  }

  // 3) 出租车必须跳不过
  if (m.taxi.clear.max) {
    problems.push('出租车（' + m.taxi.h + ' 米）能被满按跳过去 —— 变道玩法就没了');
  }
  if (m.maxJump.height > m.taxi.h - 0.05) {
    problems.push('满按高度 ' + m.maxJump.height.toFixed(2) + ' 米离出租车 ' +
      m.taxi.h + ' 米太近（余量不足 0.05 米），改一点参数就会失衡');
  }

  // 4) 滞空必须短于最小障碍间隔，否则「怎么跳都撞第二个」
  if (m.maxJump.airTime >= m.minGap) {
    problems.push('满按滞空 ' + m.maxJump.airTime.toFixed(2) +
      ' 秒 ≥ 最小障碍间隔 ' + m.minGap + ' 秒，落地就会撞上下一排');
  }

  // 5) 满按要能过最高的可跳障碍，且留 0.2 米余量
  const tallest = m.jumpables.length
    ? m.jumpables.reduce(function (a, b) { return b.h > a.h ? b : a; })
    : null;
  if (!tallest) {
    problems.push('没有任何障碍能被满按跳过去');
  } else if (m.maxJump.height < tallest.h + 0.2) {
    problems.push('满按高度 ' + m.maxJump.height.toFixed(2) + ' 米不够最高的可跳障碍 ' +
      tallest.name + '（' + tallest.h + ' 米）+ 0.2 米余量');
  }

  // 6) 每个「能过」的组合都要有充裕的时机余量（否则手速稍慢就撞）
  m.obstacles.forEach(function (o) {
    Object.keys(o.clear).forEach(function (k) {
      if (o.clear[k] && o.margin[k] < 0.05) {
        problems.push(m.byKey[k].label + ' 过 ' + o.name + ' 的时机余量只有 ' +
          (o.margin[k] * 1000).toFixed(0) + ' 毫秒，太紧');
      }
    });
  });

  return problems;
}

// ------------------------------------------------------------------
// 打印
// ------------------------------------------------------------------

function fmt(v, digits) {
  return Number(v).toFixed(digits);
}

function printAll(m) {
  console.log('=== 手感实测（第一视角版）===');
  console.log('测量方式：走真实手势路径（onTouchStart → onTouchMove 上滑 → 按住 N 帧 → onTouchEnd）');
  console.log('');

  console.log('--- 跳高表 ---');
  console.log('| 按住时长 | 跳跃高度 | 滞空 |');
  console.log('|---|---|---|');
  m.tiers.forEach(function (t) {
    console.log('| ' + t.label + ' | ' + fmt(t.peak, 2) + ' 米 | ' + fmt(t.airTime, 2) + ' 秒 |');
  });
  console.log('');

  console.log('--- 障碍表（过 = 高于障碍的时间 ≥ 穿过判定窗口的时间）---');
  const cols = m.tiers.map(function (t) { return t.label; });
  console.log('| 障碍 | 视觉高 | 碰撞高 | 半宽 | ' + cols.join(' | ') + ' |');
  console.log('|---|---|---|---|' + cols.map(function () { return '---'; }).join('|') + '|');
  m.obstacles.forEach(function (o) {
    const cells = m.tiers.map(function (t) {
      return o.clear[t.key] ? '过' : 'x';
    });
    console.log('| ' + o.name + ' | ' + fmt(o.vh, 2) + ' 米 | ' + fmt(o.h, 2) +
      ' 米 | ' + fmt(o.hw, 2) + ' 米 | ' + cells.join(' | ') + ' |');
  });
  console.log('');

  console.log('--- 时机余量（高于障碍的时间 − 穿过判定窗口的时间，毫秒）---');
  console.log('| 障碍 | ' + cols.join(' | ') + ' |');
  console.log('|---|' + cols.map(function () { return '---'; }).join('|') + '|');
  m.obstacles.forEach(function (o) {
    const cells = m.tiers.map(function (t) {
      if (!o.clear[t.key]) return '-';
      return (o.margin[t.key] * 1000).toFixed(0);
    });
    console.log('| ' + o.name + ' | ' + cells.join(' | ') + ' |');
  });
  console.log('');

  console.log('--- 关键数字 ---');
  console.log('满按跳跃高度：' + fmt(m.maxJump.height, 2) + ' 米');
  console.log('满按滞空时间：' + fmt(m.maxJump.airTime, 2) + ' 秒');
  console.log('满按能过的障碍：' + (m.jumpables.map(function (o) { return o.name; }).join('、') || '（无）'));
  console.log('跳不过的障碍：' + (m.obstacles.filter(function (o) { return !o.clear.max; })
    .map(function (o) { return o.name; }).join('、') || '（无）'));
  console.log('穿过判定窗口需要：起步 ' + fmt(m.passTime.start, 3) + ' 秒 / 满速 ' +
    fmt(m.passTime.max, 3) + ' 秒');
  console.log('最小障碍间隔：' + m.minGap + ' 秒');
  console.log('');

  if (m.problems.length) {
    console.error('自查发现 ' + m.problems.length + ' 处问题：');
    m.problems.forEach(function (p) { console.error('  ! ' + p); });
  } else {
    console.log('自查通过：按帧重算跟实测对得上，三条约束都成立，每个能过的组合时机余量都够。');
  }
  console.log('');
  console.log('把上面的表格贴回 README.md 和 docs/GAMEPLAY.md；' +
    'CI 会用 tools/headless/check-docs.js 校验文档数字跟实测一致。');
}

if (require.main === module) {
  const m = measureAll();
  printAll(m);
  process.exit(m.problems.length ? 1 : 0);
}

module.exports = {
  measureAll: measureAll,
  selfCheck: selfCheck,
  aboveWindow: aboveWindow,
  passTime: passTime,
  TIERS: TIERS,
};
