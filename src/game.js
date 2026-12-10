/**
 * 游戏主控：状态机、主循环、输入、结算。
 *
 * 状态流转：
 *   loading -> playing -> paused -> playing
 *                       -> dying  -> result -> playing
 *
 * 主循环用 requestAnimationFrame；dt 做了上限截断，
 * 因为切后台再回来时 dt 会变成好几秒，不截断的话角色会直接穿过地面。
 */

const platform = require('./platform');
const assets = require('./assets');
const audio = require('./audio');
const ad = require('./ad');
const storage = require('./storage');
const leaderboard = require('./leaderboard');
const cfg = require('./config');
const Player = require('./player');
const Scene = require('./scene');
const UI = require('./ui');

const STATE = {
  LOADING: 'loading',
  PLAYING: 'playing',
  PAUSED: 'paused',
  DYING: 'dying',
  RESULT: 'result',
};

class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.state = STATE.LOADING;
    this.lastTime = 0;
    this.rafId = 0;

    this.settings = storage.loadSettings();
    audio.setEnabled(this.settings.sound);

    this.setupLayout();

    this.scene = new Scene(cfg, this.layout);
    this.player = new Player(cfg);
    this.ui = new UI(cfg, this.layout);

    this.buttons = [];        // 当前帧的可点击区域
    this.touch = null;        // 触摸起点
    this.pressedButton = null;
    this.swiped = false;
    this.input = { jumpPressed: false, holding: false };

    this.resetRun();
  }

  // ------------------------------------------------------------------
  // 布局：设计单位 <-> 屏幕像素
  // ------------------------------------------------------------------
  setupLayout() {
    const info = platform.getSystemInfo();
    this.info = info;
    const w = info.windowWidth;
    const h = info.windowHeight;
    const dpr = info.pixelRatio || 2;

    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);

    // 1 设计单位 = 多少 CSS 像素
    this.unit = h / cfg.design.height;
    this.layout = {
      width: w / this.unit,
      height: cfg.design.height,
      safe: this.toDesignSafe(platform.getSafeInsets(info)),
    };
  }

  /** 安全区内缩（像素）换算成设计单位。 */
  toDesignSafe(insets) {
    const u = this.unit;
    return {
      top: insets.top / u,
      bottom: insets.bottom / u,
      left: insets.left / u,
      right: insets.right / u,
    };
  }

  /** 屏幕坐标（像素）-> 设计单位。 */
  toDesign(x, y) {
    return { x: x / this.unit, y: y / this.unit };
  }

  // ------------------------------------------------------------------
  // 启动
  // ------------------------------------------------------------------
  boot() {
    this.bindInput();
    this.loop = this.loop.bind(this);
    this.lastTime = this.now();
    this.rafId = requestAnimationFrame(this.loop);

    assets.loadAll((done, total) => {
      this.loadProgress = done / total;
    }, this.canvas).then((result) => {
      if (result.failures.length) {
        console.warn('[game] 部分图片缺失：', result.failures.join(', '));
      }
      audio.init();
      this.state = STATE.PLAYING;
      this.resetRun();
      this.runStartedAt = this.now();
      this.voicePlayed = false;
    });
  }

  now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  /** 开始一局：重置所有运行时状态。 */
  resetRun() {
    this.scene.reset();
    this.player.reset(this.layout.width * cfg.design.playerXRatio, cfg.design.groundY);
    this.lives = cfg.player.lives;
    this.coins = 0;
    this.bonus = 0;
    this.runTime = 0;
    this.dyingTimer = 0;
    this.hintAlpha = 1;
    this.hintTime = 0;
    this.orderAlpha = 0;
    this.orderTime = 0;
    this.orderOffset = 0;
    this.voicePlayed = false;
    this.adRewardUsed = false;
    this.input.jumpPressed = false;
    this.input.holding = false;
  }

  // ------------------------------------------------------------------
  // 输入
  // ------------------------------------------------------------------
  bindInput() {
    const self = this;
    const hasWx = platform.hasWx;

    if (hasWx && typeof wx.onTouchStart === 'function') {
      wx.onTouchStart(function (e) { self.onTouchStart(e); });
      wx.onTouchMove(function (e) { self.onTouchMove(e); });
      wx.onTouchEnd(function (e) { self.onTouchEnd(e); });
      wx.onTouchCancel(function (e) { self.onTouchEnd(e); });
      wx.onHide(function () { self.onHide(); });
      wx.onShow(function () { self.onShow(); });
      if (typeof wx.onWindowResize === 'function') {
        wx.onWindowResize(function () { self.onResize(); });
      }
    }
    // 浏览器预览用（tools/preview）
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('mousedown', function (e) {
        self.onTouchStart({ touches: [{ clientX: e.clientX, clientY: e.clientY }] });
      });
      window.addEventListener('mousemove', function (e) {
        self.onTouchMove({ touches: [{ clientX: e.clientX, clientY: e.clientY }] });
      });
      window.addEventListener('mouseup', function (e) {
        self.onTouchEnd({ changedTouches: [{ clientX: e.clientX, clientY: e.clientY }] });
      });
      window.addEventListener('touchstart', function (e) {
        const t = e.touches[0];
        self.onTouchStart({ touches: [{ clientX: t.clientX, clientY: t.clientY }] });
      });
      window.addEventListener('touchend', function (e) {
        const t = (e.changedTouches && e.changedTouches[0]) || e;
        self.onTouchEnd({ changedTouches: [{ clientX: t.clientX, clientY: t.clientY }] });
      });
    }
  }

  /** 从触摸事件里取出坐标（兼容微信与浏览器的字段差异）。 */
  pointOf(e) {
    const t = (e.changedTouches && e.changedTouches[0]) ||
              (e.touches && e.touches[0]) || e;
    const x = (t.clientX != null ? t.clientX : t.x) || 0;
    const y = (t.clientY != null ? t.clientY : t.y) || 0;
    return this.toDesign(x, y);
  }

  onTouchStart(e) {
    const p = this.pointOf(e);
    this.touch = { x: p.x, y: p.y, time: this.now() };
    this.input.holding = true;

    // 暂停按钮优先处理：点到按钮上就不该触发跳跃
    if (this.state === STATE.PLAYING) {
      const hit = this.hitTest(this.buttons, p.x, p.y);
      if (hit) {
        this.pressedButton = hit.id;
        return;
      }
    }
    // 其余情况：按下即请求起跳（滑动方向只影响视觉，不影响能不能跳）
    if (this.state === STATE.PLAYING) {
      this.input.jumpPressed = true;
    }
  }

  onTouchMove(e) {
    if (!this.touch) return;
    const p = this.pointOf(e);
    const dy = this.touch.y - p.y;   // 向上为正
    const dx = Math.abs(p.x - this.touch.x);
    // 上滑达到阈值时补一次跳（此时手指还按着，能拿到更高的跳）
    if (dy > cfg.input.swipeThreshold && dy > dx && !this.swiped) {
      this.swiped = true;
      if (this.state === STATE.PLAYING && !this.pressedButton) {
        this.input.jumpPressed = true;
      }
    }
  }

  onTouchEnd(e) {
    const p = this.pointOf(e);
    this.input.holding = false;
    this.swiped = false;

    if (this.pressedButton) {
      const id = this.pressedButton;
      this.pressedButton = null;
      this.onButton(id);
      this.touch = null;
      return;
    }

    const dt = (this.now() - (this.touch ? this.touch.time : this.now())) / 1000;
    const dy = this.touch ? this.touch.y - p.y : 0;
    const dx = this.touch ? Math.abs(p.x - this.touch.x) : 0;
    const moved = Math.sqrt(dx * dx + dy * dy);
    this.touch = null;

    if (this.state === STATE.PLAYING) {
      // 上滑没被 onTouchMove 捕捉到（比如手指很快抬起）—— 这里补上
      if (dy > cfg.input.swipeThreshold && dy > dx && dt < cfg.input.swipeMaxTime) {
        this.input.jumpPressed = true;
      } else if (moved < cfg.input.tapMaxMove && dt < cfg.input.tapMaxTime) {
        // 轻点也算跳一下，短跳
        this.input.jumpPressed = true;
      }
    } else if (this.state === STATE.PAUSED || this.state === STATE.RESULT) {
      const hit = this.hitTest(this.buttons, p.x, p.y);
      if (hit) this.onButton(hit.id);
    }
  }

  onHide() {
    if (this.state === STATE.PLAYING) this.pause();
  }

  onShow() {
    // 回到前台时重置计时基准，避免第一帧 dt 巨大
    this.lastTime = this.now();
  }

  /** 窗口尺寸变了（横竖屏切换、分屏、折叠屏展开）要重新算布局。 */
  onResize() {
    this.setupLayout();
    this.scene.layout = this.layout;
    this.ui.setLayout(this.layout);
    this.player.x = this.layout.width * cfg.design.playerXRatio;
  }

  hitTest(list, x, y) {
    if (!list) return null;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b;
    }
    return null;
  }

  onButton(id) {
    switch (id) {
      case 'pause':
        this.pause();
        break;
      case 'resume':
        this.resume();
        break;
      case 'restart':
        this.restart();
        break;
      case 'again':
        this.restart();
        break;
      case 'toggle_sound':
        this.settings.sound = !this.settings.sound;
        audio.setEnabled(this.settings.sound);
        storage.saveSettings(this.settings);
        if (!this.settings.sound) audio.stopAll();
        break;
      case 'toggle_vibrate':
        this.settings.vibrate = !this.settings.vibrate;
        storage.saveSettings(this.settings);
        if (this.settings.vibrate) {
          platform.vibrateShort(true, 'light');
        }
        break;
      case 'ad':
        this.watchAd();
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------
  // 状态切换
  // ------------------------------------------------------------------
  pause() {
    if (this.state !== STATE.PLAYING) return;
    this.state = STATE.PAUSED;
    this.input.holding = false;
    audio.stopAll();
  }

  resume() {
    if (this.state !== STATE.PAUSED) return;
    this.state = STATE.PLAYING;
    this.lastTime = this.now();
  }

  restart() {
    this.state = STATE.PLAYING;
    this.resetRun();
    this.lastTime = this.now();
  }

  /** 看广告翻倍金币。广告位没配置时给个提示，而不是静默失败。 */
  watchAd() {
    const self = this;
    if (!ad.isAvailable()) {
      platform.toast('广告位未配置');
      return;
    }
    ad.showRewarded().then(function () {
      self.coins *= 2;
      self.adRewardUsed = true;
      platform.toast('金币翻倍！');
    }).catch(function () {
      platform.toast('未看完广告');
    });
  }

  // ------------------------------------------------------------------
  // 更新
  // ------------------------------------------------------------------
  update(dt) {
    if (this.state === STATE.PLAYING) {
      this.updatePlaying(dt);
    } else if (this.state === STATE.DYING) {
      // 死亡后角色继续走物理（摔到地面），场景停住
      this.player.update(dt, { jumpPressed: false, holding: false });
      this.dyingTimer -= dt;
      if (this.dyingTimer <= 0) this.enterResult();
    }
    this.input.jumpPressed = false;
  }

  updatePlaying(dt) {
    this.runTime += dt;
    this.hintTime += dt;
    this.orderTime += dt;

    // 提示气泡：开局前几秒显示，之后淡出
    this.hintAlpha = this.hintTime < 3.2 ? 1 : Math.max(0, 1 - (this.hintTime - 3.2) / 0.8);

    // 订单气泡：1 秒后滑入，停留 4 秒，再滑出
    const ot = this.orderTime;
    if (ot < 0.8) {
      this.orderAlpha = 0;
      this.orderOffset = 420;
    } else if (ot < 1.4) {
      const k = (ot - 0.8) / 0.6;
      this.orderAlpha = k;
      this.orderOffset = (1 - k) * 420;
    } else if (ot < 5.4) {
      this.orderAlpha = 1;
      this.orderOffset = 0;
    } else if (ot < 6.0) {
      const k = (ot - 5.4) / 0.6;
      this.orderAlpha = 1 - k;
      this.orderOffset = -k * 120;
    } else {
      this.orderAlpha = 0;
      this.orderOffset = -120;
    }

    // 顾客语音：订单气泡第一次出现时播一次
    if (!this.voicePlayed && ot > 0.9) {
      this.voicePlayed = true;
      audio.playVoice('assets/audio/tts_test.mp3');
    }

    // 场景推进
    this.scene.stunScale = this.player.stun > 0 ? cfg.speed.hitStunScale : 1;
    this.scene.update(dt);

    // 角色
    this.player.update(dt, this.input);

    // 碰撞
    const events = this.scene.checkCollisions(this.player.rect());
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'coin') {
        this.coins++;
        audio.playCoin();
      } else if (ev.type === 'bonus') {
        this.bonus++;
        audio.playCoin();
      } else if (ev.type === 'hit') {
        this.onHit();
      }
    }
  }

  /** 撞到障碍。 */
  onHit() {
    if (this.player.isInvulnerable || this.state !== STATE.PLAYING) return;
    this.lives--;
    platform.vibrateShort(this.settings.vibrate, 'medium');
    if (this.lives <= 0) {
      this.state = STATE.DYING;
      this.dyingTimer = 0.85;
      this.player.stun = 999;   // 定格在踉跄姿势
      this.player.state = 'hit';
      audio.stopAll();
      return;
    }
    // 还有命：击退 + 短暂无敌 + 短暂硬直
    this.player.invuln = cfg.player.invulnerable;
    this.player.stun = cfg.speed.hitStunTime;
    this.player.vy = -260;      // 被打得跳一下，有反馈
    this.player.y = Math.min(this.player.y, cfg.design.groundY);
  }

  /** 进入结算。 */
  enterResult() {
    this.state = STATE.RESULT;
    const score = this.currentScore();
    this.isRecord = storage.submitScore(score);
    this.best = storage.loadBest();
    storage.addCoins(this.coins);
    leaderboard.submitToOpenData(score, { coins: this.coins });
  }

  /** 当前分数 = 距离分 + 金币 + 泡面。 */
  currentScore() {
    const meters = this.scene.cameraX / cfg.score.unitsPerMeter;
    return Math.floor(meters) + this.coins * cfg.score.perCoin + this.bonus * cfg.score.perBonus;
  }

  currentDistance() {
    return Math.floor(this.scene.cameraX / cfg.score.unitsPerMeter);
  }

  // ------------------------------------------------------------------
  // 绘制
  // ------------------------------------------------------------------
  draw() {
    const ctx = this.ctx;
    const L = this.layout;
    ctx.setTransform(this.canvas.width / L.width, 0, 0, this.canvas.height / L.height, 0, 0);
    ctx.clearRect(0, 0, L.width, L.height);

    if (this.state === STATE.LOADING) {
      this.ui.drawLoading(ctx, this.loadProgress || 0);
      return;
    }

    this.scene.draw(ctx);
    this.player.draw(ctx);

    // HUD
    this.buttons = this.ui.drawHUD(ctx, {
      score: this.currentScore(),
      coins: this.coins,
      lives: this.lives,
      maxLives: cfg.player.lives,
    });

    if (this.state === STATE.PLAYING) {
      this.ui.drawOrderBubble(ctx, this.orderAlpha, this.orderOffset);
      this.ui.drawHint(ctx, this.hintAlpha, this.hintTime);
    } else if (this.state === STATE.PAUSED) {
      this.buttons = this.ui.drawPause(ctx, {
        sound: this.settings.sound,
        vibrate: this.settings.vibrate,
      });
    } else if (this.state === STATE.RESULT) {
      this.buttons = this.ui.drawResult(ctx, {
        score: this.currentScore(),
        distance: this.currentDistance(),
        coins: this.coins,
        best: this.best || this.currentScore(),
        isRecord: this.isRecord,
        showAd: cfg.ad.doubleCoin && ad.isAvailable() && !this.adRewardUsed,
      });
    }
  }

  // ------------------------------------------------------------------
  // 主循环
  // ------------------------------------------------------------------
  loop() {
    const now = this.now();
    let dt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    // 切后台回来时 dt 会非常大，截断一下防止穿模
    if (!(dt > 0)) dt = 0;
    if (dt > 1 / 20) dt = 1 / 20;

    this.update(dt);
    this.draw();
    this.rafId = requestAnimationFrame(this.loop);
  }
}

module.exports = Game;
module.exports.STATE = STATE;
