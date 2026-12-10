/**
 * 无头冒烟测试：在 Node 里跑完整游戏循环，验证不抛异常、状态机正确。
 *
 * 微信开发者工具里点一下就能跑，但改一次手感参数就得重新点，
 * 而且真机上的手感没法自动验证。这里用假的 wx / canvas 把游戏跑起来，
 * 可以脚本化地模拟触摸、跳一整局，检查有没有异常、结算面板有没有出现。
 *
 * 用法：node tools/headless/sim.js [局数]
 */

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const assets = require(path.join(ROOT, 'src', 'assets'));

// ------------------------------------------------------------------
// 贴图真实尺寸：直接读 PNG 文件头
//
// 为什么不能写死：角色贴图被切图脚本从 230×211 换成 187×211 之后，
// 判定框宽度跟着变（判定框是按绘制宽度算的），
// 而这里还在按 230×211 造假图片 —— 无头测试测的手感跟真机完全不是一回事。
// 所以这里运行时读 assets/img/ 下真实 PNG 的尺寸，
// 以后再换素材测试自动跟着变。
//
// PNG 规范：8 字节签名 + 4 字节长度 + 4 字节 'IHDR' = 第 16 字节开始，
// 接着 4 字节 width、4 字节 height，都是大端 uint32。不需要任何依赖。
// ------------------------------------------------------------------
function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// jpg（背景）保持写死的尺寸：背景只影响绘制，不参与判定，
// 而且这里只需要宽高比，误差无所谓。
const JPEG_SIZES = {
  bgFar: [1024, 675], bgMid: [1024, 512], bgRoad: [1024, 308],
};

const SIZES = {};
Object.keys(assets.IMAGES).forEach(function (k) {
  const rel = assets.IMAGES[k];
  if (/\.png$/i.test(rel)) {
    const s = pngSize(path.join(ROOT, rel));
    if (!s) {
      console.error('读不出 PNG 尺寸：' + rel);
      process.exit(1);
    }
    SIZES[k] = [s.width, s.height];
  } else {
    SIZES[k] = JPEG_SIZES[k];
  }
});

// ------------------------------------------------------------------
// 假的 wx 运行时
// ------------------------------------------------------------------
function fakeContext() {
  const noop = function () {};
  const ctx = {
    canvas: null,
    font: '10px sans-serif',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'top',
    globalAlpha: 1,
  };
  [
    'setTransform', 'clearRect', 'fillRect', 'strokeRect', 'drawImage',
    'beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo',
    'closePath', 'fill', 'stroke', 'arc', 'arcTo', 'save', 'restore',
    'translate', 'rotate', 'scale', 'fillText', 'strokeText', 'clip',
    'setLineDash', 'drawImage',
  ].forEach(function (k) { ctx[k] = noop; });
  ctx.measureText = function (s) { return { width: String(s).length * 12 }; };
  ctx.createLinearGradient = function () {
    return { addColorStop: noop };
  };
  return ctx;
}

function fakeImage(w, h) {
  return { width: w, height: h, onload: null, onerror: null, src: '' };
}

const touchHandlers = {};
const store = {};

global.wx = {
  getSystemInfoSync: function () {
    return {
      windowWidth: 844,
      windowHeight: 390,
      pixelRatio: 3,
      safeArea: { top: 0, bottom: 390, left: 44, right: 800, width: 756, height: 390 },
    };
  },
  createCanvas: function () {
    const c = { width: 0, height: 0 };
    c.getContext = function () { return c.__ctx || (c.__ctx = fakeContext()); };
    return c;
  },
  createImage: function () { return fakeImage(SIZES.run0[0], SIZES.run0[1]); },
  createInnerAudioContext: function () {
    return {
      src: '', volume: 1, obeyMuteSwitch: false,
      play: function () {}, stop: function () {},
      onError: function () {},
    };
  },
  getStorageSync: function (k) { return store[k] === undefined ? '' : store[k]; },
  setStorageSync: function (k, v) { store[k] = v; },
  vibrateShort: function () {},
  showToast: function (o) { console.log('  [toast]', o.title); },
  onTouchStart: function (fn) { touchHandlers.start = fn; },
  onTouchMove: function (fn) { touchHandlers.move = fn; },
  onTouchEnd: function (fn) { touchHandlers.end = fn; },
  onTouchCancel: function (fn) { touchHandlers.cancel = fn; },
  onHide: function () {},
  onShow: function () {},
};

// ------------------------------------------------------------------
// 跑起来
// ------------------------------------------------------------------
const Game = require(path.join(__dirname, '..', '..', 'src', 'game'));
const cfg = require(path.join(__dirname, '..', '..', 'src', 'config'));

const canvas = wx.createCanvas();
const game = new Game(canvas);
// 只绑定输入，不走 boot()（Node 里没有 requestAnimationFrame，资源也用假图）
game.bindInput();

// 让资源「加载」立刻完成：给所有 key 一个假图片（尺寸取真实切图结果）
Object.keys(SIZES).forEach(function (k) {
  assets.cache[k] = fakeImage(SIZES[k][0], SIZES[k][1]);
});

const DT = 1 / 60;
let frames = 0;
let errors = 0;
let maxState = game.state;

function tick() {
  frames++;
  try {
    // 手动推进，不依赖 rAF
    game.update(DT);
    game.draw();
    maxState = game.state;
  } catch (e) {
    errors++;
    console.error('第 ' + frames + ' 帧异常：', e);
    if (errors > 3) process.exit(1);
  }
}

/** 模拟一次「按住 200ms 再松开」的跳跃。 */
function tap(x, y, holdFrames) {
  const pt = { clientX: x, clientY: y };
  touchHandlers.start({ touches: [pt] });
  for (let i = 0; i < holdFrames; i++) tick();
  touchHandlers.end({ changedTouches: [pt] });
}

console.log('=== 无头冒烟测试 ===');
console.log('角色贴图真实尺寸：' + SIZES.run0[0] + '×' + SIZES.run0[1] +
  '（运行时读 assets/img/ 下的 PNG 文件头）');

// 1) 资源加载完成后进入游戏
game.state = 'playing';
game.resetRun();

// 2) 空跑 3 秒：不碰任何东西，验证循环稳定（这一段会撞上第一个障碍）
for (let i = 0; i < 180; i++) tick();
console.log('空跑 3 秒后：状态 =', game.state, '分数 =', game.currentScore(),
  '生命 =', game.lives);

// 2.5) 重开一局，让机器人从满血开始
game.state = 'playing';
game.resetRun();

// 3) 模拟玩家：看到障碍就跳（用场景里的实体判断）
//    默认策略：障碍距离 <= 速度*0.3 秒时起跳，按住 0.55 秒（满跳）
const TRIGGER_SEC = Number(process.argv[2] || 0.30);
const HOLD = Number(process.argv[3] || 33);
let jumps = 0;
let runSeconds = 0;
for (let i = 0; i < 60 * 120; i++) {
  const trigger = game.scene.speed * TRIGGER_SEC;
  let nearest = null;
  for (const e of game.scene.entities) {
    if (e.kind !== 'obstacle') continue;
    const sx = e.x - game.scene.cameraX;
    const d = sx - game.player.x;
    if (d > 0 && d < trigger && (!nearest || d < nearest)) nearest = d;
  }
  if (nearest !== null && game.player.onGround) {
    tap(400, 200, HOLD);
    jumps++;
  }
  tick();
  runSeconds += DT;
  if (game.state === 'result') break;
}
console.log('模拟一局：跳了', jumps, '次，最终状态 =', game.state,
  '存活', runSeconds.toFixed(1), '秒，分数 =', game.currentScore());
console.log('生命剩余 =', game.lives, '金币 =', game.coins, '泡面 =', game.bonus);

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

console.log('=== 共', frames, '帧，异常', errors, '次 ===');
process.exit(errors ? 1 : 0);
