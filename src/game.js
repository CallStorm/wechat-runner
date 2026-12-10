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
const World = require('./entities');
const UI = require('./ui');
const Road = require('./road');
const FPV = require('./fpv');
const Perspective = require('./perspective');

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

    this.perspective = new Perspective(this.layout);
    this.road = new Road(this.layout, this.perspective);
    this.world = new World(this.layout, this.perspective);
    this.player = new Player();
    this.ui = new UI(cfg, this.layout);
    this.fpv = new FPV(this.layout);

    this.buttons = [];        // 当前帧的可点击区域
    this.touch = null;        // 触摸起点
    this.pressedButton = null;
    this.swipedJump = false;
    this.swipedLane = false;
    this.input = { jumpPressed: false, holding: false, laneDelta: 0 };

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
    this.world.reset(1);
    this.player.reset();
    this.lives = cfg.player.lives;
    this.coins = 0;
    this.bonus = 0;
    this.runTime = 0;
    this.dyingTimer = 0;
    this.resultTime = 0;
    this.hintAlpha = 1;
    this.hintTime = 0;
    this.orderAlpha = 0;
    this.orderTime = 0;
    this.orderOffset = 0;
    this.voicePlayed = false;
    this.adRewardUsed = false;
    this.input.jumpPressed = false;
    this.input.holding = false;
    this.input.laneDelta = 0;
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
      // 键盘：空格 = 跳，左右方向键 = 变道（浏览器调试用）
      window.addEventListener('keydown', function (e) {
        if (e.code === 'Space') {
          const r = self.canvas.getBoundingClientRect();
          self.onTouchStart({ touches: [{ clientX: r.width * 0.3, clientY: r.height * 0.5 }] });
          e.preventDefault();
        } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
          self.input.laneDelta = e.code === 'ArrowLeft' ? -1 : 1;
          e.preventDefault();
        }
      });
      window.addEventListener('keyup', function (e) {
        if (e.code === 'Space') {
          const r = self.canvas.getBoundingClientRect();
          self.onTouchEnd({ changedTouches: [{ clientX: r.width * 0.3, clientY: r.height * 0.5 }] });
          e.preventDefault();
        }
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
    this.swipedJump = false;
    this.swipedLane = false;

    // 暂停按钮优先处理：点到按钮上就不该触发跳跃
    if (this.state === STATE.PLAYING) {
      const hit = this.hitTest(this.buttons, p.x, p.y);
      if (hit) {
        this.pressedButton = hit.id;
        return;
      }
    }
  }

  onTouchMove(e) {
    if (!this.touch) return;
    const p = this.pointOf(e);
    const dx = p.x - this.touch.x;      // 右为正
    const dy = this.touch.y - p.y;       // 上为正
    if (this.state !== STATE.PLAYING || this.pressedButton) return;

    // 上滑 = 跳（手指还按着，所以能拿到更高的跳）
    if (!this.swipedJump && dy > cfg.input.swipeThreshold && dy > Math.abs(dx)) {
      this.swipedJump = true;
      this.input.jumpPressed = true;
    }
    // 左右滑 = 变道
    if (!this.swipedLane && Math.abs(dx) > cfg.input.laneSwipe && Math.abs(dx) > dy) {
      this.swipedLane = true;
      this.input.laneDelta = dx < 0 ? -1 : 1;
    }
  }

  onTouchEnd(e) {
    const p = this.pointOf(e);
    this.input.holding = false;
    this.swipedJump = false;
    this.swipedLane = false;

    if (this.pressedButton) {
      const id = this.pressedButton;
      this.pressedButton = null;
      this.onButton(id);
      this.touch = null;
      return;
    }

    const dt = (this.now() - (this.touch ? this.touch.time : this.now())) / 1000;
    const dx = this.touch ? p.x - this.touch.x : 0;
    const dy = this.touch ? this.touch.y - p.y : 0;
    const moved = Math.sqrt(dx * dx + dy * dy);
    this.touch = null;

    if (this.state === STATE.PLAYING) {
      // 轻点 = 跳一下（松手会砍上升速度，所以是小跳）
      if (moved < cfg.input.tapMaxMove && dt < cfg.input.tapMaxTime) {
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
    this.perspective.setLayout(this.layout);
    this.road.setLayout(this.layout, this.perspective);
    this.world.setLayout(this.layout, this.perspective);
    this.ui.setLayout(this.layout);
    this.fpv.setLayout(this.layout);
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
      // 死亡后不再前进，角色继续落体，场景停住
      this.player.frozen = true;
      this.player.update(dt, { jumpPressed: false, holding: false, laneDelta: 0 });
      this.dyingTimer -= dt;
      if (this.dyingTimer <= 0) this.enterResult();
    } else if (this.state === STATE.RESULT) {
      this.resultTime += dt;
    }
    this.input.jumpPressed = false;
    this.input.laneDelta = 0;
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

    // 玩家（前进 + 变道 + 跳跃）
    this.player.update(dt, this.input);

    // 世界推进 + 生成
    this.world.update(dt, this.player.z, this.player.speed, this.runTime);

    // 碰撞
    const events = this.world.checkCollisions(this.player);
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
      audio.stopAll();
      return;
    }
    // 还有命：短暂无敌 + 减速硬直
    this.player.hit();
  }

  /** 进入结算。 */
  enterResult() {
    this.state = STATE.RESULT;
    this.resultTime = 0;
    const score = this.currentScore();
    this.isRecord = storage.submitScore(score);
    this.best = storage.loadBest();
    storage.addCoins(this.coins);
    leaderboard.submitToOpenData(score, { coins: this.coins });
  }

  /** 当前分数 = 距离分 + 金币 + 泡面。 */
  currentScore() {
    return Math.floor(this.player.z) * cfg.score.perMeter +
      this.coins * cfg.score.perCoin + this.bonus * cfg.score.perBonus;
  }

  currentDistance() {
    return Math.floor(this.player.z);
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

    // 顺序：背景 → 实体 → 雾 → 第一视角前景 → HUD
    // 摄像机高度跟着跳跃高度走：跳起来时路面在屏幕上会下沉，反馈很直接
    this.perspective.setCameraHeight(cfg.perspective.cameraHeight + this.player.y);
    this.road.drawBack(ctx, this.player.x, this.player.z);
    this.world.draw(ctx, this.player.x, this.player.z);
    this.road.drawFog(ctx);
    this.fpv.draw(ctx, this.player);

    // HUD
    this.buttons = this.ui.drawHUD(ctx, {
      score: this.currentScore(),
      coins: this.coins,
      lives: this.lives,
      maxLives: cfg.player.lives,
      speed: this.player.speed,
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
        t: this.resultTime,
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
