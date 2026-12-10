/**
 * 微信 API 的薄封装层。
 *
 * 为什么单独抽一层：
 *   1) 所有 wx.* 调用集中在一处，换运行环境（浏览器预览 / 自动化测试）只改这个文件；
 *   2) 敏感能力（震动、存储）有统一入口，方便统一降级；
 *   3) 开发者工具和真机的 API 覆盖度不同，缺哪个都能在这里兜底。
 */

const hasWx = typeof wx !== 'undefined' && !!wx;

/** 兜底的窗口信息，避免在极端环境下拿不到尺寸导致除零。 */
const FALLBACK_INFO = {
  windowWidth: 667,
  windowHeight: 375,
  pixelRatio: 2,
  safeArea: { top: 0, bottom: 375, left: 0, right: 667, width: 667, height: 375 },
};

/**
 * 取窗口尺寸 + 像素比。
 * 优先用 getWindowInfo（较新），退回 getSystemInfoSync（老基础库）。
 */
function getSystemInfo() {
  try {
    if (hasWx && typeof wx.getWindowInfo === 'function') {
      const info = wx.getWindowInfo();
      if (info && info.windowWidth) return info;
    }
    if (hasWx && typeof wx.getSystemInfoSync === 'function') {
      const info = wx.getSystemInfoSync();
      if (info && info.windowWidth) return info;
    }
  } catch (e) {
    // 取不到就用兜底值，至少别崩
  }
  return FALLBACK_INFO;
}

/**
 * 刘海屏 / 灵动岛安全区：返回四条边的内缩像素数。
 * 横屏时刘海在左右两侧，所以左右内缩通常不为 0。
 */
function getSafeInsets(info) {
  const w = info.windowWidth;
  const h = info.windowHeight;
  const sa = info.safeArea;
  if (!sa) return { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    top: Math.max(0, sa.top || 0),
    bottom: Math.max(0, h - (sa.bottom != null ? sa.bottom : h)),
    left: Math.max(0, sa.left || 0),
    right: Math.max(0, w - (sa.right != null ? sa.right : w)),
  };
}

/** 本地存储。所有存储失败都不该影响游戏，所以全部吞掉异常。 */
const storage = {
  get(key, fallback) {
    try {
      if (!hasWx) return fallback;
      const v = wx.getStorageSync(key);
      return (v === '' || v === undefined || v === null) ? fallback : v;
    } catch (e) {
      return fallback;
    }
  },
  set(key, value) {
    try {
      if (!hasWx) return false;
      wx.setStorageSync(key, value);
      return true;
    } catch (e) {
      return false;
    }
  },
};

/**
 * 短震动。必须能被玩家关掉 —— 读者反馈里明确提过「画面抖不适应」，
 * 所以这里强制要求调用方显式传 enabled，不给「默认开启」留口子。
 */
function vibrateShort(enabled, type) {
  if (!enabled) return;
  try {
    if (hasWx && typeof wx.vibrateShort === 'function') {
      wx.vibrateShort({ type: type || 'light' });
    }
  } catch (e) {
    // 部分机型不支持，忽略
  }
}

/** 轻提示。 */
function toast(title, duration) {
  try {
    if (hasWx && typeof wx.showToast === 'function') {
      wx.showToast({ title: title, icon: 'none', duration: duration || 1500 });
    }
  } catch (e) {
    // 忽略
  }
}

/** 创建一个离屏 canvas（浏览器预览用不到，微信里备用）。 */
function createOffscreenCanvas(width, height) {
  try {
    if (hasWx && typeof wx.createCanvas === 'function') {
      const c = wx.createCanvas();
      if (c && width) { c.width = width; c.height = height; }
      return c;
    }
  } catch (e) {
    // 忽略
  }
  return null;
}

module.exports = {
  hasWx,
  getSystemInfo,
  getSafeInsets,
  storage,
  vibrateShort,
  toast,
  createOffscreenCanvas,
};
