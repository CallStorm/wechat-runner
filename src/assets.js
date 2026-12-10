/**
 * 图片资源的加载与缓存。
 *
 * 全部资源加起来约 416KB，一次性 preload 完再进游戏，
 * 避免开局半天空图（真机首帧 preload 很快，开发工具里也基本瞬时）。
 */

const IMAGES = {
  run0: 'assets/img/char_run_0.png',
  run1: 'assets/img/char_run_1.png',
  run2: 'assets/img/char_run_2.png',
  run3: 'assets/img/char_run_3.png',
  air0: 'assets/img/char_air_0.png',
  air1: 'assets/img/char_air_1.png',

  bgFar: 'assets/img/bg_far.jpg',
  bgMid: 'assets/img/bg_mid.jpg',
  bgRoad: 'assets/img/bg_road.jpg',

  prop0: 'assets/img/prop_0.png', // 外卖电动车
  prop1: 'assets/img/prop_1.png', // 纸箱堆
  prop2: 'assets/img/prop_2.png', // 蓝垃圾桶
  prop3: 'assets/img/prop_3.png', // 锥桶
  prop4: 'assets/img/prop_4.png', // 泡面碗（隐藏奖励）
  prop5: 'assets/img/prop_5.png', // 绿树

  obstacle0: 'assets/img/obstacle_0.png', // 出租车
  obstacle1: 'assets/img/obstacle_1.png', // 路障
  obstacle2: 'assets/img/obstacle_2.png', // 消防栓
  obstacle3: 'assets/img/obstacle_3.png', // 井盖
  obstacle4: 'assets/img/obstacle_4.png', // 垃圾袋
  obstacle5: 'assets/img/obstacle_5.png', // 水马

  icon0: 'assets/img/icon_0.png', // 金币
  icon1: 'assets/img/icon_1.png', // 爱心
  icon2: 'assets/img/icon_2.png', // 星星
  icon3: 'assets/img/icon_3.png', // 齿轮
  icon4: 'assets/img/icon_4.png', // 气泡
  icon5: 'assets/img/icon_5.png', // 上箭头
  icon6: 'assets/img/icon_6.png', // 小旗
  icon7: 'assets/img/icon_7.png', // 礼物盒
};

/** 按 key 取已加载的图片。 */
function get(key) {
  return cache[key] || null;
}

/**
 * 创建一张图片对象。
 * 微信小游戏推荐用 canvas.createImage()（wx.createImage 已不推荐），
 * 浏览器预览时退化成 new Image()。
 */
function createImage(canvas) {
  try {
    if (canvas && typeof canvas.createImage === 'function') {
      return canvas.createImage();
    }
  } catch (e) { /* 忽略 */ }
  try {
    if (typeof wx !== 'undefined' && typeof wx.createImage === 'function') {
      return wx.createImage();
    }
  } catch (e) { /* 忽略 */ }
  if (typeof Image !== 'undefined') return new Image();
  return null;
}

const cache = {};

/**
 * 预加载所有图片。
 * @param {function(number, number)} onProgress 已加载数 / 总数
 * @param {object} canvas 主 canvas，用来拿 createImage()
 * @returns {Promise<object>}
 */
function loadAll(onProgress, canvas) {
  const keys = Object.keys(IMAGES);
  const total = keys.length;
  let done = 0;
  const failures = [];

  return Promise.all(keys.map(function (key) {
    return new Promise(function (resolve) {
      const img = createImage(canvas);
      if (!img) { done++; onProgress && onProgress(done, total); return resolve(); }
      img.onload = function () {
        cache[key] = img;
        done++;
        onProgress && onProgress(done, total);
        resolve();
      };
      img.onerror = function () {
        // 单张图失败不应该让整个游戏挂掉，记录下来继续
        failures.push(key);
        done++;
        onProgress && onProgress(done, total);
        resolve();
      };
      img.src = IMAGES[key];
    });
  })).then(function () {
    if (failures.length) {
      console.warn('[assets] 以下图片加载失败：', failures.join(', '));
    }
    return { cache: cache, failures: failures };
  });
}

module.exports = { IMAGES, loadAll, get, createImage, cache };
