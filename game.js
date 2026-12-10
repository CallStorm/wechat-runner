/**
 * 小游戏入口。
 *
 * 微信小游戏里 canvas 是全局的，但用 wx.createCanvas() 拿更明确；
 * 浏览器预览（tools/preview）走 document.getElementById 分支，
 * 这样同一份游戏代码既能进开发者工具也能进浏览器，方便快速看效果。
 */

const platform = require('./src/platform');

let canvas = null;
if (platform.hasWx && typeof wx.createCanvas === 'function') {
  canvas = wx.createCanvas();
} else if (typeof document !== 'undefined') {
  canvas = document.getElementById('game');
}

if (canvas) {
  const Game = require('./src/game');
  const game = new Game(canvas);
  game.boot();
  // 挂到全局，方便在浏览器控制台里调试
  if (typeof window !== 'undefined') window.__game = game;
} else {
  console.error('[game] 找不到 canvas，无法启动');
}
