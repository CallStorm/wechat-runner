/**
 * 浏览器预览打包器：把 game.js + src/*.js 打成一份能直接在浏览器跑的 bundle。
 *
 * 为什么需要它：
 *   微信开发者工具没法在命令行里截图，真机调试又慢。
 *   把同一份游戏代码用一层 wx 垫片跑在浏览器里，改一次参数就能
 *   秒级看到画面，不用反复导入开发者工具。
 *
 * 用法：
 *   node tools/preview/build.js          # 生成 tools/preview/index.html
 *   node tools/preview/build.js --shot   # 生成后顺便用无头 Chrome 截图
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(__dirname, 'index.html');

/** 收集要打包的模块。 */
function collect() {
  const files = ['game.js'];
  const srcDir = path.join(ROOT, 'src');
  fs.readdirSync(srcDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .forEach((f) => files.push('src/' + f));
  return files.map((rel) => ({
    key: rel.replace(/\\/g, '/'),
    code: fs.readFileSync(path.join(ROOT, rel), 'utf8'),
  }));
}

const RUNTIME = `
(function () {
  var __modules = {};
  var __cache = {};

  function __resolve(from, id) {
    if (id.charAt(0) !== '.') return id;
    var base = from.split('/').slice(0, -1);
    var parts = id.split('/');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === '.' || p === '') continue;
      if (p === '..') base.pop(); else base.push(p);
    }
    var key = base.join('/');
    if (!__modules[key]) key = key + '.js';
    return key;
  }

  function __require(from, id) {
    var key = __resolve(from, id);
    if (__cache[key]) return __cache[key].exports;
    var factory = __modules[key];
    if (!factory) throw new Error('模块找不到: ' + key + ' (from ' + from + ')');
    var mod = { exports: {} };
    __cache[key] = mod;
    factory(mod, mod.exports, function (id2) { return __require(key, id2); });
    return mod.exports;
  }

  // ---- wx 垫片 ----
  var store = {};
  try {
    store = JSON.parse(localStorage.getItem('wr_store') || '{}');
  } catch (e) { store = {}; }
  function saveStore() {
    try { localStorage.setItem('wr_store', JSON.stringify(store)); } catch (e) {}
  }
  var touchHandlers = { start: [], move: [], end: [] };
  var canvasEl = document.getElementById('game');

  window.wx = {
    getSystemInfoSync: function () {
      return {
        windowWidth: window.innerWidth,
        windowHeight: window.innerHeight,
        pixelRatio: 1,
        safeArea: {
          top: 0, bottom: window.innerHeight,
          left: 0, right: window.innerWidth,
          width: window.innerWidth, height: window.innerHeight
        }
      };
    },
    createCanvas: function () { return canvasEl; },
    createImage: function () { return new Image(); },
    createInnerAudioContext: function () {
      return { src: '', volume: 1, obeyMuteSwitch: false,
        play: function () {}, stop: function () {}, onError: function () {} };
    },
    getStorageSync: function (k) { return store[k] === undefined ? '' : store[k]; },
    setStorageSync: function (k, v) { store[k] = v; saveStore(); },
    vibrateShort: function () {},
    showToast: function (o) { console.log('[toast]', o.title); },
    onTouchStart: function (fn) { touchHandlers.start.push(fn); },
    onTouchMove: function (fn) { touchHandlers.move.push(fn); },
    onTouchEnd: function (fn) { touchHandlers.end.push(fn); },
    onTouchCancel: function (fn) { touchHandlers.end.push(fn); },
    onHide: function () {}, onShow: function () {}
  };

  function fire(list, x, y) {
    list.forEach(function (fn) {
      fn({ touches: [{ clientX: x, clientY: y }], changedTouches: [{ clientX: x, clientY: y }] });
    });
  }
  canvasEl.addEventListener('mousedown', function (e) { fire(touchHandlers.start, e.clientX, e.clientY); });
  canvasEl.addEventListener('mousemove', function (e) { fire(touchHandlers.move, e.clientX, e.clientY); });
  window.addEventListener('mouseup', function (e) { fire(touchHandlers.end, e.clientX, e.clientY); });
  canvasEl.addEventListener('touchstart', function (e) {
    var t = e.touches[0]; fire(touchHandlers.start, t.clientX, t.clientY); e.preventDefault();
  }, { passive: false });
  canvasEl.addEventListener('touchmove', function (e) {
    var t = e.touches[0]; fire(touchHandlers.move, t.clientX, t.clientY); e.preventDefault();
  }, { passive: false });
  window.addEventListener('touchend', function (e) {
    var t = (e.changedTouches && e.changedTouches[0]) || e;
    fire(touchHandlers.end, t.clientX, t.clientY); e.preventDefault();
  }, { passive: false });

  // 键盘：空格 = 跳
  window.addEventListener('keydown', function (e) {
    if (e.code === 'Space') {
      var r = canvasEl.getBoundingClientRect();
      fire(touchHandlers.start, r.width * 0.3, r.height * 0.5);
      e.preventDefault();
    }
  });
  window.addEventListener('keyup', function (e) {
    if (e.code === 'Space') {
      var r = canvasEl.getBoundingClientRect();
      fire(touchHandlers.end, r.width * 0.3, r.height * 0.5);
      e.preventDefault();
    }
  });

  // ---- 装载模块 ----
  __MODULES__
  __require('game.js', './game.js');

  // 截图辅助：
  //   ?warp=20   先快进 20 秒游戏时间（截图时能看到远处的障碍和城市）
  //   ?pause=1   打开暂停面板
  //   ?result=1  打开结算面板
  //   ?jump=1    起跳
  //
  // 注意：无头 Chrome 里 rAF 几乎不走，所以「快进」是手动调 game.update 做的。
  // 跳跃也必须放进这个循环里，否则截图永远拍不到起跳的那一帧。
  try {
    var params = new URLSearchParams(location.search);
    setTimeout(function () {
      if (!window.__game) return;
      var warp = Number(params.get('warp') || 0);
      var wantJump = !!params.get('jump');
      var r = canvasEl.getBoundingClientRect();
      var jx = r.width * 0.3;
      var jy0 = r.height * 0.7;
      var jy1 = r.height * 0.4;

      if (warp > 0) {
        var total = warp * 60;
        for (var i = 0; i < total; i++) {
          if (wantJump && i === total - 22) {
            fire(touchHandlers.start, jx, jy0);
            fire(touchHandlers.move, jx, jy1);
          }
          window.__game.update(1 / 60);
          // 截图用：不掉血、不结算
          if (window.__game.lives < 3) window.__game.lives = 3;
          if (window.__game.state === 'result' || window.__game.state === 'dying') {
            window.__game.state = 'playing';
            window.__game.player.frozen = false;
            window.__game.lives = 3;
          }
        }
        if (wantJump) fire(touchHandlers.end, jx, jy1);
      } else if (wantJump) {
        fire(touchHandlers.start, jx, jy0);
        fire(touchHandlers.move, jx, jy1);
        setTimeout(function () {
          fire(touchHandlers.end, jx, jy1);
        }, 400);
      }

      if (params.get('pause')) window.__game.pause();
      if (params.get('result')) {
        window.__game.lives = 0;
        window.__game.state = 'dying';
        window.__game.dyingTimer = 0.05;
      }
    }, 800);
  } catch (e) {}
})();
`;

function build() {
  const mods = collect();
  const map = mods
    .map((m) => `  __modules[${JSON.stringify(m.key)}] = function (module, exports, require) {\n${m.code}\n};`)
    .join('\n');
  const runtime = RUNTIME.replace('__MODULES__', map);

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>外卖员跑酷 · 浏览器预览</title>
<!-- 资源用的是相对路径（assets/img/...），预览页在 tools/preview/ 下，
     用 base 把相对路径指回项目根目录 -->
<base href="../../">
<style>
  html, body { margin: 0; padding: 0; background: #10141f; overflow: hidden; }
  canvas { display: block; width: 100vw; height: 100vh; }
</style>
</head>
<body>
<canvas id="game"></canvas>
<script>
${runtime}
</script>
</body>
</html>
`;
  fs.writeFileSync(OUT, html, 'utf8');
  console.log('已生成', OUT, (html.length / 1024).toFixed(1) + 'KB');
  return OUT;
}

/** 找一台能用的 Chrome/Edge。 */
function findChrome() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

function shot(outFile, width, height, budget, query) {
  const chrome = findChrome();
  if (!chrome) {
    console.error('没找到 Chrome/Edge，跳过截图');
    return false;
  }
  const url = 'file:///' + OUT.replace(/\\/g, '/') + (query ? '?' + query : '');
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    `--window-size=${width},${height}`,
    `--virtual-time-budget=${budget || 4000}`,
    `--screenshot=${outFile}`,
    url,
  ];
  execFileSync(chrome, args, { stdio: 'ignore' });
  console.log('截图已保存', outFile);
  return true;
}

if (require.main === module) {
  build();
  if (process.argv.includes('--shot')) {
    const shotFile = path.join(__dirname, 'shot.png');
    const w = Number(process.env.SHOT_W || 844);
    const h = Number(process.env.SHOT_H || 390);
    const budget = Number(process.env.SHOT_BUDGET || 4000);
    const query = process.env.SHOT_QUERY || '';
    shot(shotFile, w, h, budget, query);
  }
}
