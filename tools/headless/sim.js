/**
 * 无头冒烟测试：在 Node 里跑完整游戏循环，验证不抛异常、状态机正确。
 *
 * 微信开发者工具里点一下就能跑，但改一次手感参数就得重新点，
 * 而且真机上的手感没法自动验证。这里用假的 wx / canvas 把游戏跑起来，
 * 可以脚本化地模拟触摸、跳一整局，检查有没有异常、结算面板有没有出现。
 *
 * 用法：node tools/headless/sim.js [起跳提前量秒] [按住帧数]
 */

const path = require('path');

const runtime = require('./runtime');
const ROOT = runtime.ROOT;
const SIZES = runtime.SIZES;

// 假的 wx 运行时跟手感测量脚本共用（tools/headless/runtime.js）：
// 贴图尺寸运行时读 assets/img/ 下真实 PNG 的 IHDR，两边必须一致。
const { touchHandlers, store } = runtime.installFakeWx();

// ------------------------------------------------------------------
// 跑起来
// ------------------------------------------------------------------
const Game = require(path.join(ROOT, 'src', 'game'));
const cfg = require(path.join(ROOT, 'src', 'config'));

const canvas = wx.createCanvas();
const game = new Game(canvas);
// 只绑定输入，不走 boot()（Node 里没有 requestAnimationFrame，资源也用假图）
game.bindInput();

// 让资源「加载」立刻完成：给所有 key 一个假图片（尺寸取真实切图结果）
runtime.loadFakeAssets();

const DT = 1 / 60;
let frames = 0;
let errors = 0;

function tick() {
  frames++;
  try {
    // 手动推进，不依赖 rAF
    game.update(DT);
    game.draw();
  } catch (e) {
    errors++;
    console.error('第 ' + frames + ' 帧异常：', e);
    if (errors > 3) process.exit(1);
  }
}

/** 模拟一次「按住若干帧再松开」的跳跃。 */
function tap(x, y, holdFrames) {
  const pt = { clientX: x, clientY: y };
  touchHandlers.start({ touches: [pt] });
  for (let i = 0; i < holdFrames; i++) tick();
  touchHandlers.end({ changedTouches: [pt] });
}

/**
 * 模拟一次「上滑」跳跃 —— 走的是玩家真正的手势路径：
 * 按下 → 上滑超过阈值（触发跳）→ 继续按住若干帧 → 松手。
 */
function swipeUp(holdFrames) {
  const x = 400;
  const y0 = 300;
  const y1 = 300 - 90;        // 上滑 90 像素（换算成设计单位远大于阈值）
  touchHandlers.start({ touches: [{ clientX: x, clientY: y0 }] });
  touchHandlers.move({ touches: [{ clientX: x, clientY: y1 }] });
  for (let i = 0; i < holdFrames; i++) tick();
  touchHandlers.end({ changedTouches: [{ clientX: x, clientY: y1 }] });
}

console.log('=== 无头冒烟测试（第一视角版） ===');

// 1) 进入游戏
game.state = 'playing';
game.resetRun();

// 2) 空跑 3 秒：不操作，验证循环稳定
for (let i = 0; i < 180; i++) tick();
console.log('空跑 3 秒后：状态 =', game.state, '分数 =', game.currentScore(),
  '生命 =', game.lives, '里程 =', game.currentDistance(), '米');

// 2.5) 重开一局，让机器人从满血开始
game.state = 'playing';
game.resetRun();

// ------------------------------------------------------------------
// 3) 机器人：会跳也会变道
//
//    规则跟人一样：
//      - 矮障碍（跳得过去）→ 到时候起跳
//      - 出租车那种跳不过的 → 提前换到没障碍的车道
//    全道矮墙（三条道都挡）只能跳过去。
// ------------------------------------------------------------------
const TRIGGER_SEC = Number(process.argv[2] || 0.38);   // 起跳提前量（秒）
const HOLD = Number(process.argv[3] || 40);           // 按住帧数

/** 最近的、正前方的一排障碍（z 相差 2.5 米以内算同一排）。 */
function nextRow() {
  const rows = [];
  const items = game.world.items;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== 'obstacle') continue;
    const dz = it.z - game.player.z;
    if (dz <= 0.2 || dz > 60) continue;
    let row = null;
    for (let r = 0; r < rows.length; r++) {
      if (Math.abs(rows[r].z - it.z) < 2.5) { row = rows[r]; break; }
    }
    if (!row) { row = { z: it.z, items: [] }; rows.push(row); }
    row.items.push(it);
  }
  rows.sort(function (a, b) { return a.z - b.z; });
  return rows.length ? rows[0] : null;
}

/** 这排障碍占了哪几条道。 */
function blockedLanes(row) {
  const lanes = cfg.lanes.x;
  const out = [];
  for (const it of row.items) {
    for (let i = 0; i < lanes.length; i++) {
      if (Math.abs(it.x - lanes[i]) < 1.0 && out.indexOf(i) < 0) out.push(i);
    }
  }
  return out;
}

/** 最近的、在别的道上的金币。 */
function coinInOtherLane() {
  const lanes = cfg.lanes.x;
  let best = null;
  for (const it of game.world.items) {
    if (it.kind !== 'coin' || it.taken) continue;
    const dz = it.z - game.player.z;
    if (dz <= 0.5 || dz > 25) continue;
    for (let i = 0; i < lanes.length; i++) {
      if (i === game.player.lane) continue;
      if (Math.abs(it.x - lanes[i]) < 1.0 && (!best || dz < best.dz)) {
        best = { dz: dz, lane: i };
      }
    }
  }
  return best;
}

let jumps = 0;
let laneChanges = 0;
let runSeconds = 0;
let lastLaneChange = -99;

/**
 * 机器人决策一轮 —— 规则跟人一样：
 *   看下一排障碍占了几条道；
 *   有一条空道就变道过去，有两条就挑近的；
 *   三条都占满（设计保证是矮墙）就只能起跳。
 */
function bot() {
  if (game.player.laneT < 1) return;              // 正在变道，先稳住
  if (runSeconds - lastLaneChange < 0.30) return;

  const row = nextRow();
  if (!row) return;

  const blocked = blockedLanes(row);
  const myLane = game.player.lane;
  if (blocked.indexOf(myLane) < 0) {
    // 我这条道下一排是空的 —— 保持，别乱动
    return;
  }
  const free = [];
  for (let i = 0; i < cfg.lanes.x.length; i++) if (blocked.indexOf(i) < 0) free.push(i);
  if (free.length) {
    free.sort(function (a, b) { return Math.abs(a - myLane) - Math.abs(b - myLane); });
    game.input.laneDelta = free[0] > myLane ? 1 : -1;
    laneChanges++;
    lastLaneChange = runSeconds;
    return;
  }
  // 三条道全被挡 → 只能跳
  const dz = row.z - game.player.z;
  if (dz <= game.player.speed * TRIGGER_SEC && game.player.onGround) {
    swipeUp(HOLD);
    jumps++;
  }
}

// 阶段 A：机器人正常玩，验证这套难度是「打得过」的
for (let i = 0; i < 60 * 120; i++) {
  bot();
  tick();
  runSeconds += DT;
  if (game.state === 'result') break;
}
console.log('机器人试玩：跳了', jumps, '次，变道', laneChanges, '次，最终状态 =', game.state,
  '存活', runSeconds.toFixed(1), '秒，分数 =', game.currentScore(),
  '里程 =', game.currentDistance(), '米');
console.log('生命剩余 =', game.lives, '金币 =', game.coins, '泡面 =', game.bonus);

if (game.state === 'result') {
  console.error('机器人都没撑住，说明难度过高或判定有问题');
  errors++;
} else if (runSeconds < 60) {
  console.error('机器人只撑了 ' + runSeconds.toFixed(1) + ' 秒，说明难度过高');
  errors++;
}
if (jumps === 0) {
  console.error('机器人一次都没跳过，跳跃路径可能有问题');
  errors++;
}

// 金币拾取：直接把玩家放到金币上验证
game.resetRun();
game.state = 'playing';
for (let i = 0; i < 180; i++) tick();
const coin = game.world.items.filter(function (it) { return it.kind === 'coin'; })[0];
if (!coin) {
  console.error('世界里没有生成金币');
  errors++;
} else {
  game.player.z = coin.z;
  game.player.x = coin.x;
  game.player.y = 0;
  const ev = game.world.checkCollisions(game.player);
  if (!ev.length || ev[0].type !== 'coin') {
    console.error('站在金币上没拾取到');
    errors++;
  } else {
    console.log('金币拾取正常');
  }
}

// 阶段 B：只剩一条命，且不再操作 —— 撞一次就应该进入结算
game.resetRun();
game.state = 'playing';
game.lives = 1;
for (let i = 0; i < 60 * 60 && game.state !== 'result'; i++) {
  tick();
}
console.log('撞死之后：状态 =', game.state);
if (game.state !== 'result') {
  console.error('掉光血没有进入结算');
  errors++;
}

// 4) 结算面板可交互：点「再来一局」应该重开
if (game.state === 'result') {
  const again = game.buttons.filter(function (b) { return b.id === 'again'; })[0];
  if (!again) {
    console.error('结算面板没有「再来一局」按钮');
    errors++;
  } else {
    touchHandlers.end({ changedTouches: [{ clientX: (again.x + again.w / 2) * game.unit, clientY: (again.y + again.h / 2) * game.unit }] });
    tick();
    console.log('重开后：状态 =', game.state, '分数 =', game.currentScore());
    if (game.state !== 'playing') { console.error('重开失败'); errors++; }
  }
}

// 5) 暂停 / 恢复
game.pause();
tick();
if (game.state !== 'paused') { console.error('暂停失败'); errors++; }
const resume = game.buttons.filter(function (b) { return b.id === 'resume'; })[0];
if (!resume) { console.error('暂停面板没有继续按钮'); errors++; }
else {
  touchHandlers.end({ changedTouches: [{ clientX: (resume.x + resume.w / 2) * game.unit, clientY: (resume.y + resume.h / 2) * game.unit }] });
  tick();
  if (game.state !== 'playing') { console.error('恢复失败'); errors++; }
}

// 6) 设置开关：震动默认关，打开后存盘
const tog = game.buttons.filter(function (b) { return b.id === 'toggle_vibrate'; })[0];
game.onButton('toggle_vibrate');
if (store[cfg.storage.settingsKey] && store[cfg.storage.settingsKey].vibrate !== true) {
  console.error('震动开关没有写进 storage');
  errors++;
}

// 7) 变道：左右滑动应该真的换道
game.resetRun();
game.state = 'playing';
const laneBefore = game.player.lane;
game.input.laneDelta = -1;
tick();
tick();
if (game.player.lane !== laneBefore - 1) {
  console.error('变道失败：lane =', game.player.lane, '（原来', laneBefore, '）');
  errors++;
} else {
  console.log('变道正常：', laneBefore, '→', game.player.lane);
}

console.log('=== 共', frames, '帧，异常', errors, '次 ===');
process.exit(errors ? 1 : 0);
