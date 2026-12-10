/**
 * 音效：wx.createInnerAudioContext()。
 *
 * 两个注意点：
 *   1) 金币音会密集连播，单个 AudioContext 重播会打断自己，
 *      所以用一个小池（3 个 context）轮转，连续吃币也不会卡；
 *   2) iOS 上默认遵守静音键，obeyMuteSwitch=false 才会在静音模式下出声。
 *      很多玩家是静音玩小游戏的，默认不出声反而会被投诉「没声音」。
 */

const platform = require('./platform');

const POOL_SIZE = 3;

class AudioManager {
  constructor() {
    this.enabled = true;
    this.pool = [];
    this.poolIndex = 0;
    this.voice = null;      // 顾客语音单独一个通道，避免被金币音打断
    this.muted = false;
  }

  /** 初始化音效池。资源没加载完时调用是安全的（context 会自己等）。 */
  init() {
    if (!platform.hasWx || typeof wx.createInnerAudioContext !== 'function') return;
    for (let i = 0; i < POOL_SIZE; i++) {
      try {
        const ctx = wx.createInnerAudioContext();
        ctx.src = 'assets/audio/coin1.mp3';
        ctx.obeyMuteSwitch = false;
        ctx.volume = 0.8;
        this.pool.push(ctx);
      } catch (e) {
        // 忽略单个创建失败
      }
    }
  }

  /** 设置开关（来自设置面板）。 */
  setEnabled(on) {
    this.enabled = !!on;
  }

  /** 播放金币音。 */
  playCoin() {
    if (!this.enabled || this.muted) return;
    if (!this.pool.length) return;
    const ctx = this.pool[this.poolIndex];
    this.poolIndex = (this.poolIndex + 1) % this.pool.length;
    try {
      // stop 再 play：微信的 AudioContext 连续 play 有几率不重头播
      ctx.stop();
      ctx.play();
    } catch (e) {
      // 忽略
    }
  }

  /**
   * 播放顾客语音（订单提示）。
   * @param {string} src 资源路径，默认用素材里那条 TTS
   */
  playVoice(src) {
    if (!this.enabled || this.muted) return;
    if (!platform.hasWx || typeof wx.createInnerAudioContext !== 'function') return;
    try {
      if (!this.voice) {
        this.voice = wx.createInnerAudioContext();
        this.voice.obeyMuteSwitch = false;
        this.voice.volume = 1.0;
      }
      this.voice.stop();
      this.voice.src = src || 'assets/audio/tts_test.mp3';
      this.voice.play();
    } catch (e) {
      // 忽略
    }
  }

  /** 停止所有声音（暂停时用）。 */
  stopAll() {
    this.pool.forEach(function (ctx) {
      try { ctx.stop(); } catch (e) { /* 忽略 */ }
    });
    if (this.voice) {
      try { this.voice.stop(); } catch (e) { /* 忽略 */ }
    }
  }
}

module.exports = new AudioManager();
