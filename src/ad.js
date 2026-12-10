/**
 * 激励视频广告封装。
 *
 * 第一版 adUnitId 是空的 —— 没有真实广告位 ID 时不创建实例，
 * 也不写死任何 ID（写死的 ID 在正式 AppID 下会直接报错）。
 * 上线时只要把 config.ad.unitId 填上，这里的逻辑不用动。
 *
 * 用法：
 *   const ad = require('./src/ad');
 *   ad.showRewarded().then(() => { 发奖 }).catch(() => { 玩家取消 });
 */

const platform = require('./platform');
const cfg = require('./config');

class AdManager {
  constructor() {
    this.ad = null;
    this.ready = false;
    this.pending = null; // { resolve, reject }：等这一次播放的结果
    this.init();
  }

  init() {
    if (!cfg.ad.unitId) {
      // 没有配置广告位 —— 保持空实现，调用方会拿到 reject
      this.ready = false;
      return;
    }
    if (!platform.hasWx || typeof wx.createRewardedVideoAd !== 'function') return;
    try {
      this.ad = wx.createRewardedVideoAd({ adUnitId: cfg.ad.unitId });
      this.ready = true;
      const self = this;

      this.ad.onClose(function (res) {
        // res.isEnded 为 true 表示完整看完了，才有资格发奖
        if (!self.pending) return;
        const p = self.pending;
        self.pending = null;
        if (res && res.isEnded) p.resolve();
        else p.reject(new Error('未看完广告'));
      });

      this.ad.onError(function (err) {
        console.warn('[ad] 广告加载失败', err);
        if (!self.pending) return;
        const p = self.pending;
        self.pending = null;
        p.reject(err);
      });
    } catch (e) {
      this.ad = null;
      this.ready = false;
    }
  }

  /**
   * 拉起激励视频。
   * @returns {Promise} 看完 resolve，中途退出 reject
   */
  showRewarded() {
    if (!this.ad) {
      return Promise.reject(new Error('广告位未配置'));
    }
    return new Promise((resolve, reject) => {
      this.pending = { resolve: resolve, reject: reject };
      const fail = (err) => {
        if (this.pending) {
          this.pending.reject(err);
          this.pending = null;
        }
      };
      try {
        this.ad.show().catch(() => {
          // show 失败通常是广告还没缓存好，先 load 再 show
          this.ad.load()
            .then(() => this.ad.show())
            .catch(fail);
        });
      } catch (e) {
        fail(e);
      }
    });
  }

  /** 广告位是否可用。 */
  isAvailable() {
    return !!(this.ad && this.ready);
  }
}

module.exports = new AdManager();
