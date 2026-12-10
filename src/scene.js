/**
 * 场景：三层视差背景 + 障碍 / 金币 / 装饰的生成与回收。
 *
 * 坐标约定：
 *   世界坐标 x 单调递增（= 跑过的距离），屏幕坐标 = 世界坐标 - cameraX。
 *   玩家固定在屏幕左侧，所以 cameraX 就是这一局跑了多远。
 *
 * 视差背景：
 *   远景 factor 0.12、中景 0.34、路面 1.0（路面必须和障碍同速，
 *   否则玩家会感觉障碍在「滑动」而不是在滚动）。
 *   三层都用取模平铺同一张图实现无缝循环。
 */

const assets = require('./assets');
const collision = require('./collision');

/**
 * 障碍表。
 * height = 绘制高度（设计单位），宽度按贴图原始比例算。
 * weight = 出现权重；宽的障碍（出租车、路障）给低权重，
 * 因为它们占用的横向空间大，密集出现会变成不可能通过的组合。
 */
const OBSTACLES = [
  { key: 'obstacle0', height: 100, weight: 1.0, name: '出租车' },
  { key: 'obstacle1', height: 92, weight: 1.2, name: '路障' },
  { key: 'obstacle2', height: 68, weight: 1.6, name: '消防栓' },
  { key: 'obstacle3', height: 22, weight: 1.4, name: '井盖' },
  { key: 'obstacle4', height: 76, weight: 1.4, name: '垃圾袋' },
  { key: 'obstacle5', height: 84, weight: 1.2, name: '水马' },
];

/** 装饰道具：站在路缘石上，不参与碰撞，只做画面密度。 */
const DECOR = [
  { key: 'prop5', height: 120, weight: 1.2 }, // 绿树
  { key: 'prop2', height: 84, weight: 1.0 },  // 蓝垃圾桶
  { key: 'prop1', height: 88, weight: 1.0 },  // 纸箱堆
  { key: 'prop3', height: 62, weight: 0.9 },  // 锥桶
  { key: 'prop0', height: 96, weight: 0.7 },  // 外卖电动车
];

class Scene {
  /**
   * @param {object} cfg 配置
   * @param {object} layout 布局信息：{width} 设计单位下的屏宽
   */
  constructor(cfg, layout) {
    this.cfg = cfg;
    this.layout = layout;
    this.reset();
  }

  reset() {
    this.cameraX = 0;
    this.time = 0;
    this.entities = [];
    this.nextObstacleX = 900;   // 第一个障碍出现的位置（留出起跑空间）
    this.nextDecorX = 300;
    this.speed = this.cfg.speed.start;
    this.stunScale = 1;         // 被撞后的减速倍率
  }

  /** 当前速度：随时间指数逼近上限，越跑越快但有上限。 */
  updateSpeed(dt) {
    const s = this.cfg.speed;
    const k = 1 - Math.exp(-this.time / s.rampTime);
    this.speed = s.start + (s.max - s.start) * k;
    return this.speed;
  }

  /** 当前障碍之间的最小时间间隔（秒），随时间线性收紧。 */
  gapTime() {
    const d = this.cfg.difficulty;
    const k = Math.min(1, this.time / d.gapTimeRamp);
    return d.gapTimeStart + (d.gapTimeMin - d.gapTimeStart) * k + d.jumpGapBonus;
  }

  update(dt) {
    this.time += dt;
    this.updateSpeed(dt);

    // 相机推进 = 跑过的距离。stunScale 用于被撞后的短暂减速。
    this.cameraX += this.speed * this.stunScale * dt;

    const viewRight = this.cameraX + this.layout.width;

    // ---- 障碍生成 ----
    let guard = 0;
    while (this.nextObstacleX < viewRight + 700 && guard++ < 40) {
      this.spawnObstacle(this.nextObstacleX);
      this.nextObstacleX += this.speed * this.gapTime();
    }

    // ---- 装饰生成 ----
    guard = 0;
    while (this.nextDecorX < viewRight + 400 && guard++ < 40) {
      this.spawnDecor(this.nextDecorX);
      this.nextDecorX += this.speed * (0.9 + Math.random() * 1.6);
    }

    // ---- 回收已经跑到屏幕左边的对象 ----
    for (let i = this.entities.length - 1; i >= 0; i--) {
      const e = this.entities[i];
      if (e.collected || e.x < this.cameraX - 400) {
        this.entities.splice(i, 1);
      }
    }
  }

  /** 按权重随机挑一个障碍类型。 */
  pickObstacle() {
    let total = 0;
    for (let i = 0; i < OBSTACLES.length; i++) total += OBSTACLES[i].weight;
    let r = Math.random() * total;
    for (let i = 0; i < OBSTACLES.length; i++) {
      r -= OBSTACLES[i].weight;
      if (r <= 0) return OBSTACLES[i];
    }
    return OBSTACLES[0];
  }

  spawnObstacle(x) {
    const def = this.pickObstacle();
    const img = assets.get(def.key);
    const aspect = img ? img.width / img.height : 0.7;
    const h = def.height;
    const w = Math.round(h * aspect);
    const e = {
      kind: 'obstacle',
      def: def,
      x: x,              // 世界坐标左边界
      y: this.cfg.design.groundY - h,
      w: w,
      h: h,
    };
    this.entities.push(e);

    // 障碍后面跟一串金币，鼓励玩家跳起来吃
    if (Math.random() < this.cfg.difficulty.coinChance) {
      this.spawnCoinArc(x + w + 40, 6);
    }
    // 偶尔放一份泡面当隐藏奖励
    if (Math.random() < this.cfg.difficulty.bonusChance) {
      this.spawnBonus(x + w + 120 + Math.random() * 200);
    }
  }

  /** 一串金币：贴地一排，或跳过障碍的抛物线。 */
  spawnCoinArc(x, count) {
    const coinSize = 44;
    const arc = Math.random() < 0.55;
    for (let i = 0; i < count; i++) {
      const step = 62;
      let y;
      if (arc) {
        // 抛物线：中间高两头低，暗示「跳过去」
        const t = count === 1 ? 0.5 : i / (count - 1);
        y = this.cfg.design.groundY - coinSize - Math.sin(t * Math.PI) * 150;
      } else {
        y = this.cfg.design.groundY - coinSize - 20;
      }
      this.entities.push({
        kind: 'coin',
        x: x + i * step,
        y: y,
        w: coinSize,
        h: coinSize,
      });
    }
  }

  spawnBonus(x) {
    const size = 62;
    this.entities.push({
      kind: 'bonus',
      x: x,
      y: this.cfg.design.groundY - 150 - size,
      w: size,
      h: size,
    });
  }

  spawnDecor(x) {
    let total = 0;
    for (let i = 0; i < DECOR.length; i++) total += DECOR[i].weight;
    let r = Math.random() * total;
    let def = DECOR[0];
    for (let i = 0; i < DECOR.length; i++) {
      r -= DECOR[i].weight;
      if (r <= 0) { def = DECOR[i]; break; }
    }
    const img = assets.get(def.key);
    const aspect = img ? img.width / img.height : 1;
    const h = def.height;
    this.entities.push({
      kind: 'decor',
      def: def,
      x: x,
      y: this.cfg.design.curbY - h,   // 站在路缘石上
      w: Math.round(h * aspect),
      h: h,
    });
  }

  /**
   * 碰撞检测。
   * @param {object} playerRect 角色贴图矩形（屏幕坐标）
   * @returns {Array} 事件列表：{type:'coin'|'bonus'|'hit', entity}
   */
  checkCollisions(playerRect) {
    const events = [];
    const playerHit = collision.playerBox(playerRect, this.cfg);
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.collected) continue;
      const sx = e.x - this.cameraX;
      if (sx > playerRect.x + playerRect.w + 60 || sx + e.w < playerRect.x - 60) continue;

      if (e.kind === 'obstacle') {
        const box = collision.obstacleBox({ x: sx, y: e.y, w: e.w, h: e.h }, this.cfg);
        if (collision.overlaps(playerHit, box)) {
          events.push({ type: 'hit', entity: e });
        }
      } else {
        const itemRect = { x: sx, y: e.y, w: e.w, h: e.h };
        if (collision.pickupHit(playerRect, itemRect, this.cfg.collision.pickupRadius)) {
          e.collected = true;
          events.push({ type: e.kind, entity: e });
        }
      }
    }
    return events;
  }

  // ------------------------------------------------------------------
  // 绘制
  // ------------------------------------------------------------------

  /**
   * 画一层视差背景（取模平铺，无缝循环）。
   *
   * 每层不画整张图，而是取一个「纵向切片」放到屏幕的一个带里：
   *   srcTop = 取原图从哪一行开始（0~1）
   *   top/bottom = 放在设计画布的哪个高度区间
   * 这样远景能露出天空、中景只露树墙和马路牙子、路面对齐到地面线，
   * 三层的接缝才不会互相盖死。
   */
  drawLayer(ctx, img, opt) {
    if (!img) return;
    const cfg = this.cfg;
    const dh = opt.bottom - opt.top;
    let sy, sh, tileW;

    if (opt.fit === 'height') {
      // 按高度缩放后横向平铺（路面这种平铺纹理用）
      const scale = opt.height / img.height;
      tileW = img.width * scale;
      sy = img.height * (opt.srcTop || 0);
      sh = img.height * (1 - (opt.srcTop || 0));
    } else {
      // 按宽度铺满一屏，纵向取一段切片（srcTop~srcBottom）压进这个带里
      tileW = this.layout.width;
      const top = img.height * (opt.srcTop || 0);
      const bottom = img.height * (opt.srcBottom == null ? 1 : opt.srcBottom);
      sy = top;
      sh = Math.max(1, bottom - top);
    }

    // 取模偏移：把滚动量压到 [0, tileW)，再往左挪一格，保证左边也能盖住
    let off = (this.cameraX * opt.factor) % tileW;
    if (off < 0) off += tileW;
    off -= tileW;

    for (let x = off; x < this.layout.width + tileW; x += tileW) {
      ctx.drawImage(img, 0, sy, img.width, sh, x, opt.top, tileW, dh);
    }
  }

  /** 画背景三层。 */
  drawBackground(ctx) {
    const L = this.cfg.design.layers;
    this.drawLayer(ctx, assets.get('bgFar'), L.far);
    this.drawLayer(ctx, assets.get('bgMid'), L.mid);
    this.drawLayer(ctx, assets.get('bgRoad'), L.road);
  }

  /** 画装饰（路缘石上的道具，不参与碰撞）。 */
  drawDecor(ctx) {
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.kind !== 'decor') continue;
      const img = assets.get(e.def ? e.def.key : null);
      if (!img) continue;
      ctx.drawImage(img, e.x - this.cameraX, e.y, e.w, e.h);
    }
  }

  /** 画障碍。 */
  drawObstacles(ctx) {
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.kind !== 'obstacle') continue;
      const img = assets.get(e.def.key);
      if (!img) continue;
      ctx.drawImage(img, e.x - this.cameraX, e.y, e.w, e.h);
    }
  }

  /** 画可拾取物（金币、泡面）。 */
  drawPickups(ctx) {
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.kind === 'coin') {
        const img = assets.get('icon0');
        if (!img) continue;
        // 金币转个圈，像在闪
        const bob = Math.sin((e.x + this.cameraX) * 0.02) * 4;
        ctx.drawImage(img, e.x - this.cameraX, e.y + bob, e.w, e.h);
      } else if (e.kind === 'bonus') {
        const img = assets.get('prop4');
        if (!img) continue;
        const bob = Math.sin((e.x + this.cameraX) * 0.02) * 6;
        ctx.drawImage(img, e.x - this.cameraX, e.y + bob, e.w, e.h);
      }
    }
  }

  /** 一次画完场景（背景 + 装饰 + 障碍 + 拾取物）。角色由 game 层单独画。 */
  draw(ctx) {
    this.drawBackground(ctx);
    this.drawDecor(ctx);
    this.drawObstacles(ctx);
    this.drawPickups(ctx);
  }
}

module.exports = Scene;
module.exports.OBSTACLES = OBSTACLES;
module.exports.DECOR = DECOR;
