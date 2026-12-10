/**
 * 无头测试用的假 wx 运行时 —— sim.js（冒烟测试）和 measure.js（手感测量）共用。
 *
 * 为什么抽成共用模块：
 *   两边的结论必须建立在同一套假设上。如果冒烟测试用假图片尺寸、
 *   手感测量用真实 PNG 尺寸，那测出来的跳高跟真机对不上，
 *   写进文档的数字也就没有意义 —— 这正是 v1 那个「文档悄悄失真」的根因。
 *
 * 贴图尺寸一律运行时读 assets/img/ 下真实 PNG 的文件头（IHDR），
 * 换素材不用改代码，也不会再出现「测试跟真机不是一回事」。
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
// 而测试还在按 230×211 造假图片 —— 无头测试测的手感跟真机完全不是一回事。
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

/** 所有图片的真实尺寸：{key: [width, height]}。 */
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
    'closePath', 'fill', 'stroke', 'arc', 'arcTo', 'ellipse', 'save', 'restore',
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

/**
 * 装上假的 wx。必须在 require('src/game') 之前调用 ——
 * src/platform.js 在模块加载时就把 hasWx 记下来了。
 *
 * @returns {{touchHandlers: object, store: object}}
 */
function installFakeWx() {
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

  return { touchHandlers: touchHandlers, store: store };
}

/** 给所有图片塞进假图片对象（尺寸取真实切图结果），跳过网络加载。 */
function loadFakeAssets() {
  Object.keys(SIZES).forEach(function (k) {
    assets.cache[k] = fakeImage(SIZES[k][0], SIZES[k][1]);
  });
}

module.exports = {
  ROOT: ROOT,
  SIZES: SIZES,
  pngSize: pngSize,
  fakeContext: fakeContext,
  fakeImage: fakeImage,
  installFakeWx: installFakeWx,
  loadFakeAssets: loadFakeAssets,
};
