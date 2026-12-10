/**
 * 手感测量：把文档里所有的手感数字实测出来。
 *
 * 为什么要有这个脚本：
 *   v1 出过一个真实缺陷 —— 判定框参数（config.js）、文档里的数字、无头测试的假数据
 *   三处各抄各的，改了其中一处另外两处没跟着改，
 *   结果是「玩家能视觉撞进出租车三分之一却不掉血，而 CI 是绿的」。
 *   PR #2 修掉了那一次的实例，但没修成因：仓库里没有任何东西能重新生成文档里的数字。
 *   这个脚本就是那个「唯一来源」——
 *   改了物理参数就跑一次 `node tools/headless/measure.js`，把输出贴回文档；
 *   CI（tools/headless/check-docs.js）会校验文档里的数字跟实测一致。
 *
 * 关键点一：必须走真实输入路径。
 *   直接驱动 Player.update 量出来的高度是错的：
 *   真实路径下（game.js 的 onTouchStart / onTouchEnd），按下抬手落在同一帧间隙时，
 *   交给 Player 的 holding 已经是 false，起跳瞬间就乘了 jumpCut —— 极快 tap 只有 36 单位；
 *   而绕开 game.js 直接喂 holding=true，会把这种 tap 算成「按住一帧」（50 单位）。
 *   所以这里一律通过 wx.onTouchStart / wx.onTouchEnd 驱动。
 *
 * 关键点二：贴图尺寸运行时读 assets/img/ 下真实 PNG 的 IHDR
 *   （共用 tools/headless/runtime.js，跟冒烟测试同一套）。
 *   判定框是按绘制尺寸算的，写死尺寸量出来的数跟真机对不上。
 *
 * 用法：node tools/headless/measure.js
 */

const path = require('path');
const runtime = require('./runtime');

// 假的 wx 运行时必须在 require('src/game') 之前装好
// （src/platform.js 在模块加载时就把 hasWx 记下来了）。
const { touchHandlers } = runtime.installFakeWx();

const ROOT = runtime.ROOT;
const cfg = require(path.join(ROOT, 'src', 'config'));
const Game = require(path.join(ROOT, 'src', 'game'));
const collision = require(path.join(ROOT, 'src', 'collision'));
const Scene = require(path.join(ROOT, 'src', 'scene'));

runtime.loadFakeAssets();

const DT = 1 / 60;
// 触摸点：屏幕中间，够不到 HUD 右上角的暂停按钮（点中按钮会被当成点 UI 而不是跳）。
const TOUCH = { clientX: 400, clientY: 200 };

// 要测的档位：0 = 按下抬手落在同一帧间隙（极快 tap）。
const HOLDS = [0, 1, 2, 3, 6, 12, 18, 33];
// 障碍表的列（跟 docs/GAMEPLAY.md 里的表一一对应）。
const TABLE_COLS = ['tap', 1, 3, 6, 'max'];
// 出租车时间表要用的档位。
const TAXI_COLS = ['max', 3, 6];

// ------------------------------------------------------------------
// 一次跳跃的测量
// ------------------------------------------------------------------

/**
 * 造一个干净的运行环境：不起障碍，物理量不受碰撞干扰。
 */
function newCleanGame() {
  const game = new Game(wx.createCanvas());
  game.bindInput();
  game.state = 'playing';
  game.resetRun();
  // 障碍只在 nextObstacleX 后面生成 —— 推到无穷远，这一局就一个障碍都没有。
  game.scene.nextObstacleX = Infinity;
  game.scene.entities.length = 0;
  return game;
}

/**
 * 测一次跳跃：按下 → 按住 N 帧 → 抬手 → 一直跑到落地。
 *
 * @param {number} hold 按住多少帧（60fps）；0 = 按下抬手落在同一帧间隙
 * @returns {{peak:number, lifts:number[], takeoff:number, land:number, airFrames:number}}
 */
function measureJump(hold) {
  const game = newCleanGame();
  const lifts = [];
  let takeoff = -1;
  let land = -1;

  function step() {
    game.update(DT);
    game.draw();
    const lift = cfg.design.groundY - game.player.y;
    lifts.push(lift);
    if (takeoff < 0 && !game.player.onGround) takeoff = lifts.length - 1;
    if (takeoff >= 0 && land < 0 && game.player.onGround) land = lifts.length - 1;
  }

  // 按下
  touchHandlers.start({ touches: [TOUCH] });
  // 按住 hold 帧
  for (let i = 0; i < hold; i++) step();
  // 抬手
  touchHandlers.end({ changedTouches: [TOUCH] });
  // 跑到落地
  let guard = 0;
  while (land < 0 && guard++ < 600) step();

  if (takeoff < 0 || land < 0) {
    throw new Error('跳跃没有落地（hold=' + hold + '），测量失败');
  }

  let peak = 0;
  for (const l of lifts) if (l > peak) peak = l;

  return {
    peak: peak,
    lifts: lifts,
    takeoff: takeoff,
    land: land,
    // 滞空帧数：玩家离地的那几帧（落地那一帧已经站在地上了，不算）。
    // 从起跳帧到落地帧之间隔了 land - takeoff 帧。
    airFrames: land - takeoff,
  };
}

/**
 * 脚底抬到 threshold 以上的停留时间（秒）。
 * 数满足条件的帧数，再乘帧长（60fps）。
 */
function timeAbove(lifts, threshold) {
  let frames = 0;
  for (const l of lifts) if (l >= threshold) frames++;
  return frames * DT;
}

// ------------------------------------------------------------------
// 障碍：判定框、需抬起的高度
// ------------------------------------------------------------------

/** 障碍的绘制尺寸（宽度按贴图原始比例算，跟 src/scene.js 一致）。 */
function obstacleDrawSize(def) {
  const img = runtime.SIZES[def.key];
  const aspect = img ? img[0] / img[1] : 0.7;
  return { w: Math.round(def.height * aspect), h: def.height };
}

/** 角色的绘制尺寸与判定框（跟 src/player.js 的 rect() 一致）。 */
function playerBoxes() {
  const img = runtime.SIZES.run0;
  const aspect = img ? img[0] / img[1] : 187 / 211;
  const h = cfg.design.playerHeight;
  const w = Math.round(h * aspect);
  const rect = { x: 0, y: cfg.design.groundY - h, w: w, h: h };
  const box = collision.playerBox(rect, cfg);
  return {
    draw: rect,
    box: box,
    // 角色判定框的底边比脚底高多少 —— 从代码算出来的（不是从 config 抄的）。
    // 「需抬起」要减掉的就是它：脚底抬到这个高度以上，判定框才整个在障碍顶之上。
    bottomOffset: cfg.design.groundY - (box.y + box.h),
  };
}

/**
 * 障碍的判定框信息。
 *  - boxTop：判定框顶比地面高多少（脚底要抬到这儿以上才碰不到）
 *  - liftNeeded：玩家脚底要抬多少才碰不到（= boxTop − 角色判定框底边的留白）
 */
function obstacleInfo(def, playerBottomOffset) {
  const size = obstacleDrawSize(def);
  const box = collision.obstacleBox(
    { x: 0, y: cfg.design.groundY - size.h, w: size.w, h: size.h }, cfg);
  const boxTop = cfg.design.groundY - box.y;   // 判定框顶比地面高多少
  const liftNeeded = boxTop - playerBottomOffset;
  return {
    name: def.name,
    key: def.key,
    drawHeight: size.h,
    drawWidth: size.w,
    boxTop: boxTop,
    boxHalfWidth: box.w / 2,
    liftNeeded: liftNeeded,
  };
}

// ------------------------------------------------------------------
// 汇总
// ------------------------------------------------------------------

/**
 * 把所有东西测一遍。
 * @returns {object} 测量结果（check-docs.js 也用这个）
 */
function measureAll() {
  const jumps = HOLDS.map(function (hold) {
    const m = measureJump(hold);
    const key = hold === 0 ? 'tap' : String(hold);
    return {
      key: key,
      hold: hold,
      label: hold === 0
        ? '极快 tap（按下抬手在同一帧）'
        : '按住 ' + hold + ' 帧（' + (hold / 60).toFixed(2) + 's）',
      colLabel: hold === 0 ? '极快' : (hold === 33 ? '满按' : hold + ' 帧'),
      peak: m.peak,
      height: Math.round(m.peak),
      pct: Math.round(m.peak / cfg.design.height * 1000) / 10,
      pctText: (Math.round(m.peak / cfg.design.height * 1000) / 10).toFixed(1) + '%',
      airTime: m.airFrames * DT,
      lifts: m.lifts,
    };
  });

  const byKey = {};
  jumps.forEach(function (j) { byKey[j.key] = j; });
  byKey.max = byKey['33'];

  const player = playerBoxes();
  const obstacles = Scene.OBSTACLES.map(function (def) {
    const info = obstacleInfo(def, player.bottomOffset);
    const clear = {};
    TABLE_COLS.forEach(function (col) {
      clear[col] = byKey[col].peak >= info.liftNeeded;
    });
    info.clear = clear;
    return info;
  });
  // 表格按绘制高从矮到高排（读起来顺，也跟 docs/GAMEPLAY.md 里的表一致）
  obstacles.sort(function (a, b) { return a.drawHeight - b.drawHeight; });

  // 出租车（最高的障碍）的时间数据
  const taxiDef = Scene.OBSTACLES[0];
  const taxi = obstacleInfo(taxiDef, player.bottomOffset);
  const timeAboveNeeded = {};
  Object.keys(byKey).forEach(function (k) {
    timeAboveNeeded[k] = timeAbove(byKey[k].lifts, taxi.liftNeeded);
  });

  // 横向通过所需时间：角色判定框半宽 + 障碍判定框半宽，除以当前速度
  const playerHalf = player.box.w / 2;
  const passWidth = playerHalf + taxi.boxHalfWidth;
  const passTimes = {};
  [cfg.speed.start, 600, cfg.speed.max].forEach(function (v) {
    passTimes[v] = passWidth / v;
  });

  const maxJump = byKey.max;

  return {
    jumps: jumps,
    byKey: byKey,
    obstacles: obstacles,
    player: {
      drawWidth: player.draw.w,
      drawHeight: player.draw.h,
      boxWidth: player.box.w,
      halfWidth: playerHalf,
      bottomOffset: player.bottomOffset,
    },
    taxi: {
      name: taxi.name,
      drawHeight: taxi.drawHeight,
      drawWidth: taxi.drawWidth,
      boxTop: taxi.boxTop,
      liftNeeded: taxi.liftNeeded,
      boxHalfWidth: taxi.boxHalfWidth,
      timeAbove: timeAboveNeeded,
      passWidth: passWidth,
      passTimes: passTimes,
    },
    maxJump: {
      peak: maxJump.peak,
      height: maxJump.height,
      airTime: maxJump.airTime,
      timeAbove: timeAboveNeeded.max,
    },
  };
}

// ------------------------------------------------------------------
// 输出 Markdown（方便直接粘进文档）
// ------------------------------------------------------------------

function jumpTable(m) {
  const lines = [];
  lines.push('| 操作 | 峰值高度 | 占屏高 |');
  lines.push('|---|---|---|');
  m.jumps.forEach(function (j) {
    lines.push('| ' + j.label + ' | ' + j.height + ' | ' + j.pctText + ' |');
  });
  return lines.join('\n');
}

function obstacleTable(m) {
  const lines = [];
  // 表头：障碍 | 绘制高 | 需抬起 | 判定框顶比地面高 | 极快 36 | ...
  const cols = ['| 障碍', '绘制高', '需抬起', '判定框顶比地面高'];
  TABLE_COLS.forEach(function (col) {
    cols.push(m.byKey[col].colLabel + ' ' + m.byKey[col].height);
  });
  lines.push(cols.join(' | ') + ' |');
  lines.push('|' + cols.map(function () { return '---'; }).join('|') + '|');
  m.obstacles.forEach(function (o) {
    const cells = [o.name, o.drawHeight, o.liftNeeded, o.boxTop];
    TABLE_COLS.forEach(function (col) {
      cells.push(o.clear[col] ? '过' : 'x');
    });
    lines.push('| ' + cells.join(' | ') + ' |');
  });
  return lines.join('\n');
}

function taxiTable(m) {
  const lines = [];
  lines.push('| 项目 | 数值 |');
  lines.push('|---|---|');
  lines.push('| 出租车绘制高 | ' + m.taxi.drawHeight + ' |');
  lines.push('| 判定框顶比地面高 | ' + m.taxi.boxTop + ' |');
  lines.push('| 需抬起（脚底要抬到） | ' + m.taxi.liftNeeded + ' |');
  lines.push('| 角色判定框半宽 | ' + m.player.halfWidth + ' |');
  lines.push('| 出租车判定框半宽 | ' + m.taxi.boxHalfWidth + ' |');
  lines.push('| 横向通过所需宽度 | ' + m.taxi.passWidth + ' |');
  TAXI_COLS.forEach(function (col) {
    const j = m.byKey[col];
    lines.push('| ' + j.label + ' 在判定框顶之上的停留 | ' +
      m.taxi.timeAbove[col].toFixed(3) + ' 秒 |');
  });
  [cfg.speed.start, 600, cfg.speed.max].forEach(function (v) {
    lines.push('| 横向通过需要（速度 ' + v + '） | ' +
      m.taxi.passTimes[v].toFixed(3) + ' 秒 |');
  });
  return lines.join('\n');
}

/** 滞空 / 满跳窗口。 */
function airTable(m) {
  const lines = [];
  lines.push('| 项目 | 数值 |');
  lines.push('|---|---|');
  lines.push('| 满跳峰值高度 | ' + m.maxJump.height + '（屏高 ' +
    m.byKey.max.pctText + '） |');
  lines.push('| 满跳总滞空 | ' + m.maxJump.airTime.toFixed(3) + ' 秒 |');
  lines.push('| 满跳在出租车判定框顶之上的停留 | ' +
    m.maxJump.timeAbove.toFixed(3) + ' 秒 |');
  lines.push('| 最小障碍间隔（gapTimeMin + jumpGapBonus） | ' +
    (cfg.difficulty.gapTimeMin + cfg.difficulty.jumpGapBonus).toFixed(2) + ' 秒 |');
  lines.push('| 落地后余量（间隔 − 滞空） | ' +
    (cfg.difficulty.gapTimeMin + cfg.difficulty.jumpGapBonus - m.maxJump.airTime).toFixed(3) + ' 秒 |');
  return lines.join('\n');
}

// ------------------------------------------------------------------
// 解读：每张表后面跟一句「这个数意味着什么」
// 这些句子里的数字全部来自实测，改参数后重新生成表格时解读不会丢。
// ------------------------------------------------------------------

/**
 * 够不到的第一个障碍（按高度从矮到高）。
 * @param {number} peak 跳跃峰值高度
 */
function firstTooHigh(m, peak) {
  for (const o of m.obstacles) {
    if (o.liftNeeded > peak) return o;
  }
  return null;
}

/**
 * 刚好够到某个障碍的最低档。
 */
function lowestClear(m, liftNeeded) {
  for (const j of m.jumps) {
    if (j.peak >= liftNeeded) return j;
  }
  return null;
}

function jumpComment(m) {
  const tap = m.byKey.tap;
  const max = m.byKey.max;
  const tallest = m.obstacles[m.obstacles.length - 1];
  const tooHigh = firstTooHigh(m, tap.peak);
  const minClear = lowestClear(m, tallest.liftNeeded);
  return '极快 tap 只跳 ' + tap.height + ' 单位（屏高 ' + tap.pctText + '）' +
    (tooHigh ? '，连' + tooHigh.name + '（需抬起 ' + tooHigh.liftNeeded + '）都够不到'
             : '，连最高的' + tallest.name + '都够得到') +
    '；按住 ' + (minClear ? minClear.hold : '?') + ' 帧（' +
    (minClear ? minClear.height : '?') +
    ' 单位）才刚好够到最高障碍' + tallest.name + '的判定顶（需抬起 ' +
    tallest.liftNeeded + '）；满按 ' + max.hold + ' 帧 ' + max.height +
    ' 单位（屏高 ' + max.pctText + '）是天花板。';
}

function obstacleComment(m) {
  const tap = m.byKey.tap;
  const taxi = m.taxi;
  const max = m.byKey.max;
  const tooHigh = firstTooHigh(m, tap.peak);
  const minClear = lowestClear(m, taxi.liftNeeded);
  const three = m.byKey['3'];
  return '这张表只回答「够不够高」：极快 tap（' + tap.height + '）' +
    (tooHigh ? '连' + tooHigh.name + '（需抬起 ' + tooHigh.liftNeeded + '）都过不去'
             : '连最高的' + taxi.name + '都够得到') +
    '，' + (minClear ? '按住 ' + minClear.hold + ' 帧（' + minClear.height + '）才够到'
                      : '没有哪一档够得到') +
    '；' + taxi.name + '（需抬起 ' + taxi.liftNeeded + '）要按住 ' +
    (minClear ? minClear.hold : '?') + ' 帧以上。但够高不等于过得去 —— 见下一张表：' +
    '按住 ' + three.hold + ' 帧虽然够到 ' + taxi.liftNeeded + '，却在它上面只停留 ' +
    taxi.timeAbove['3'].toFixed(3) + ' 秒，横向通过要 ' +
    m.taxi.passTimes[cfg.speed.start].toFixed(3) + ' 秒；满按 ' + max.hold +
    ' 帧停留 ' + taxi.timeAbove.max.toFixed(3) + ' 秒，任何速度都够。';
}

function taxiComment(m) {
  const t = m.taxi;
  const max = m.byKey.max;
  const three = m.byKey['3'];
  const need = t.passTimes[cfg.speed.start];
  return '满跳在出租车判定框顶（需抬起 ' + t.liftNeeded + '）之上停留 ' +
    t.timeAbove.max.toFixed(3) + ' 秒，横向通过只要 ' + need.toFixed(3) +
    ' 秒（起步速度 ' + cfg.speed.start + '），余量 ' +
    (t.timeAbove.max - need).toFixed(3) + ' 秒 —— 满跳任何速度都稳过；按住 ' +
    three.hold + ' 帧够到 ' + t.liftNeeded + ' 却只停留 ' + t.timeAbove['3'].toFixed(3) +
    ' 秒，远不够横向通过的 ' + need.toFixed(3) + ' 秒 —— 够高但过不去。';
}

function airComment(m) {
  const gap = cfg.difficulty.gapTimeMin + cfg.difficulty.jumpGapBonus;
  return '满跳总滞空 ' + m.maxJump.airTime.toFixed(3) +
    ' 秒，最小障碍间隔 ' + gap.toFixed(2) +
    ' 秒（gapTimeMin + jumpGapBonus），落地后还有 ' +
    (gap - m.maxJump.airTime).toFixed(3) +
    ' 秒可以准备下一次起跳 —— 这是「改重力/初速必须同步检查」的那条约束。';
}

// ------------------------------------------------------------------
// 自查：把实测值跟 config.js 的派生关系对一遍
// ------------------------------------------------------------------

/**
 * @returns {string[]} 问题列表（空 = 全部一致）
 */
function selfCheck(m) {
  const problems = [];
  const c = cfg.collision;

  m.obstacles.forEach(function (o) {
    // 判定框顶比地面高 = 绘制高 − obstacleInsetTop − tolerance
    const expectTop = o.drawHeight - c.obstacleInsetTop - c.tolerance;
    if (o.boxTop !== expectTop) {
      problems.push(o.name + '：判定框顶比地面高实测 ' + o.boxTop +
        '，按 config 推算应为 ' + expectTop);
    }
    // 需抬起 = 绘制高 − obstacleInsetTop − tolerance − playerInsetBottom
    const expectLift = o.drawHeight - c.obstacleInsetTop - c.tolerance - c.playerInsetBottom;
    if (o.liftNeeded !== expectLift) {
      problems.push(o.name + '：需抬起实测 ' + o.liftNeeded +
        '，按 config 推算应为 ' + expectLift);
    }
  });

  // 角色判定框半宽 = （绘制宽 − 2 × playerInsetX）/ 2
  const expectHalf = (m.player.drawWidth - 2 * c.playerInsetX) / 2;
  if (m.player.halfWidth !== expectHalf) {
    problems.push('角色判定框半宽实测 ' + m.player.halfWidth +
      '，按 config 推算应为 ' + expectHalf);
  }

  // 角色判定框底边比脚底高多少 = playerInsetBottom
  if (m.player.bottomOffset !== c.playerInsetBottom) {
    problems.push('角色判定框底边比脚底高实测 ' + m.player.bottomOffset +
      '，按 config 推算应为 ' + c.playerInsetBottom);
  }

  // 满跳峰值不应超过解析上限 v² / (2·g·holdGravityScale)
  const p = cfg.physics;
  const analyticH = p.jumpVelocity * p.jumpVelocity / (2 * p.gravity * p.holdGravityScale);
  if (m.maxJump.peak > analyticH + 0.5) {
    problems.push('满跳峰值 ' + m.maxJump.peak.toFixed(2) +
      ' 超过解析上限 ' + analyticH.toFixed(2) + '，物理实现可能有 bug');
  }

  // 滞空时间不应超过解析上限 v/(g·k) + √(2H/g)
  const analyticT = p.jumpVelocity / (p.gravity * p.holdGravityScale) +
    Math.sqrt(2 * analyticH / p.gravity);
  if (m.maxJump.airTime > analyticT + 0.05) {
    problems.push('满跳滞空 ' + m.maxJump.airTime.toFixed(3) +
      ' 秒超过解析上限 ' + analyticT.toFixed(3) + ' 秒');
  }

  // 横向通过时间 = （角色判定半宽 + 障碍判定半宽）/ 速度
  Object.keys(m.taxi.passTimes).forEach(function (v) {
    const expect = m.taxi.passWidth / Number(v);
    if (Math.abs(m.taxi.passTimes[v] - expect) > 1e-9) {
      problems.push('横向通过时间（速度 ' + v + '）实测 ' +
        m.taxi.passTimes[v] + '，按 config 推算应为 ' + expect);
    }
  });

  // 满跳必须够到最高的障碍，否则「满按能过所有障碍」这句话就是假的
  const tallest = m.obstacles[m.obstacles.length - 1];
  if (m.maxJump.peak < tallest.liftNeeded) {
    problems.push('满跳峰值 ' + m.maxJump.height + ' 够不到最高的' +
      tallest.name + '（需抬起 ' + tallest.liftNeeded + '）');
  }

  return problems;
}

// ------------------------------------------------------------------
// 入口
// ------------------------------------------------------------------

function main() {
  const m = measureAll();

  console.log('=== 手感测量（真实输入路径，60fps 逐帧积分）===');
  console.log('角色贴图真实尺寸：' + runtime.SIZES.run0[0] + '×' + runtime.SIZES.run0[1] +
    '（运行时读 assets/img/ 下的 PNG 文件头）');
  console.log('物理：重力 ' + cfg.physics.gravity + '，起跳初速 ' + cfg.physics.jumpVelocity +
    '，按住重力系数 ' + cfg.physics.holdGravityScale + '，松手保留 ' + cfg.physics.jumpCut);

  console.log('\n## 跳高表\n');
  console.log(jumpTable(m));
  console.log('\n' + jumpComment(m));

  console.log('\n## 障碍表\n');
  console.log(obstacleTable(m));
  console.log('\n' + obstacleComment(m));

  console.log('\n## 出租车时间数据\n');
  console.log(taxiTable(m));
  console.log('\n' + taxiComment(m));

  console.log('\n## 滞空与窗口\n');
  console.log(airTable(m));
  console.log('\n' + airComment(m));

  const problems = selfCheck(m);
  if (problems.length) {
    console.error('\n=== 一致性自查发现 ' + problems.length + ' 处对不上 ===');
    problems.forEach(function (p) { console.error('  ! ' + p); });
    process.exit(1);
  }
  console.log('\n=== 一致性自查通过（实测值与 config.js 的派生关系一致）===');
}

module.exports = {
  measureAll: measureAll,
  measureJump: measureJump,
  timeAbove: timeAbove,
  selfCheck: selfCheck,
  jumpTable: jumpTable,
  obstacleTable: obstacleTable,
  taxiTable: taxiTable,
  airTable: airTable,
  jumpComment: jumpComment,
  obstacleComment: obstacleComment,
  taxiComment: taxiComment,
  airComment: airComment,
  HOLDS: HOLDS,
  TABLE_COLS: TABLE_COLS,
  TAXI_COLS: TAXI_COLS,
};

if (require.main === module) main();
