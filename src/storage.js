/**
 * 存档：最高分、累计金币、玩家设置。
 *
 * 全部走 wx.setStorageSync / getStorageSync —— 数据量很小，
 * 同步接口的延迟（<1ms）在真机上完全可接受，换来的是「退出游戏再进分数还在」
 * 这种最朴素可靠的体验。
 */

const platform = require('./platform');
const cfg = require('./config');

/** 玩家设置：音效、震动。默认值都偏保守（震动默认关，因为读者反馈提到画面抖不适应）。 */
function loadSettings() {
  const saved = platform.storage.get(cfg.storage.settingsKey, null);
  const defaults = { sound: true, vibrate: false };
  if (!saved || typeof saved !== 'object') return defaults;
  return {
    sound: saved.sound !== false,
    // 震动默认关闭：有人明确反馈过「画面抖不适应」，别替玩家做决定
    vibrate: saved.vibrate === true,
  };
}

function saveSettings(settings) {
  platform.storage.set(cfg.storage.settingsKey, settings);
}

function loadBest() {
  const v = platform.storage.get(cfg.storage.bestKey, 0);
  return typeof v === 'number' && isFinite(v) && v > 0 ? v : 0;
}

/**
 * 提交本局成绩。
 * @returns {boolean} 是否刷新了最高分
 */
function submitScore(score) {
  const best = loadBest();
  if (score > best) {
    platform.storage.set(cfg.storage.bestKey, score);
    return true;
  }
  return false;
}

function addCoins(n) {
  const total = platform.storage.get(cfg.storage.coinsKey, 0);
  const next = (typeof total === 'number' ? total : 0) + n;
  platform.storage.set(cfg.storage.coinsKey, next);
  return next;
}

function loadTotalCoins() {
  const v = platform.storage.get(cfg.storage.coinsKey, 0);
  return typeof v === 'number' && isFinite(v) ? v : 0;
}

module.exports = {
  loadSettings,
  saveSettings,
  loadBest,
  submitScore,
  addCoins,
  loadTotalCoins,
};
