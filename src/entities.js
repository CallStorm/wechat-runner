/**
 * 实体：障碍、金币、奖励、路边装饰。
 *
 * 全部用世界坐标描述（x 横向米、z 前进米），渲染时才投影到屏幕。
 * 碰撞也是在世界坐标里算的 —— 不再是横版那种屏幕矩形相交。
 *
 * 障碍表里的数字：
 *   vh  视觉高度（米）——贴图按这个高度画，宽度由贴图自身宽高比决定
 *   hw  碰撞半宽（米）——比视觉窄一点，擦边不算撞
 *   h   碰撞高度（米）——玩家的脚底高过它才算跳过去
 */

const assets = require('./assets');
const cfg = require('./config');

/** 会挡路的障碍。 */
/**
 * 会挡路的障碍。
 *
 * 高度是**碰撞高度**（米），也是贴图按这个高度画出来的视觉高度（vh）。
 * 这张表跟跳跃档位是配套的，改一个必须改另一个 ——
 * `node tools/headless/measure.js` 会算出每一档能过哪些障碍、
 * 以及「高于障碍的时间」比「穿过判定窗口的时间」宽裕多少毫秒。
 *
 * 高度梯子（实测，见 docs/GAMEPLAY.md）：
 *   垃圾袋 0.25 —— 轻点能过
 *   消防栓 0.60 / 水马 0.70 —— 短按能过
 *   路障 0.90 —— 中按能过（满按也行，但没必要）
 *   出租车 1.80 —— 谁也跳不过，只能变道
 */
const OBSTACLES = [
  { key: 'obstacle0', name: '出租车', vh: 1.80, hw: 1.00, h: 1.80, weight: 0.12 }, // 跳不过，只能变道
  { key: 'obstacle1', name: '路障', vh: 0.90, hw: 0.52, h: 0.90, weight: 0.28 },
  { key: 'obstacle2', name: '消防栓', vh: 0.60, hw: 0.22, h: 0.60, weight: 0.22 },
  { key: 'obstacle4', name: '垃圾袋', vh: 0.25, hw: 0.30, h: 0.25, weight: 0.22 },
  { key: 'obstacle5', name: '水马', vh: 0.70, hw: 0.55, h: 0.70, weight: 0.16 },
];

/** 路边装饰，不参与碰撞，只是让街景有纵深。 */
const PROPS = [
  { key: 'prop5', vh: 3.60 },  // 绿树
  { key: 'prop2', vh: 1.05 },  // 蓝垃圾桶
  { key: 'prop1', vh: 0.95 },  // 纸箱堆
  { key: 'prop3', vh: 0.62 },  // 锥桶
  { key: 'prop0', vh: 1.45 },  // 外卖电动车
  { key: 'obstacle3', vh: 0.06 }, // 井盖（平的，当装饰铺在路面）
];

class World {
  constructor(layout, perspective) {
    this.layout = layout;
    this.perspective = perspective;
    this.reset(1);
  }

  setLayout(layout, perspective) {
    this.layout = layout;
    this.perspective = perspective;
  }

  reset(seed) {
    this.items = [];
    this.seed = seed || 1;
    this.nextRowZ = 26;      // 第一排障碍的世界 z
    this.nextPropZ = 8;
  }

  /** 简单的确定性随机，保证同一局可复现（方便调参对比）。 */
  rand() {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x7fffffff;
  }

  pick(list) {
    return list[Math.floor(this.rand() * list.length) % list.length];
  }

  pickObstacle() {
    let r = this.rand();
    for (let i = 0; i < OBSTACLES.length; i++) {
      r -= OBSTACLES[i].weight;
      if (r <= 0) return OBSTACLES[i];
    }
    return OBSTACLES[1];
  }

  /** 障碍间隔（秒）：随时间收紧，但永远大于满按滞空时间 0.77 秒。 */
  gapTime(runTime) {
    const d = cfg.difficulty;
    const k = 1 - Math.exp(-runTime / d.gapTimeRamp);
    return d.gapTimeStart + (d.gapTimeMin - d.gapTimeStart) * k;
  }

  // ------------------------------------------------------------------
  // 生成
  // ------------------------------------------------------------------
  update(dt, camZ, speed, runTime) {
    const far = cfg.perspective.fogFar;

    while (this.nextRowZ < camZ + far) {
      this.spawnRow(this.nextRowZ, runTime);
      this.nextRowZ += this.gapTime(runTime) * speed;
    }

    while (this.nextPropZ < camZ + far) {
      this.spawnProp(this.nextPropZ);
      // propRate = 每秒几个
      this.nextPropZ += (60 / cfg.difficulty.propRate) * speed;
    }

    // 回收走过的实体
    if (this.items.length > 80) {
      this.items = this.items.filter(function (it) { return it.z > camZ - 8; });
    }
  }

  /**
   * 一排障碍。
   * 两种形态：
   *   wall —— 三条道都放矮障碍，必须跳过去（不能是出租车，跳不过就必死）
   *   gaps —— 随机 1~2 条道放障碍，至少留一条空道让人变道绕开
   * 绝不允许三条道全被挡死。
   */
  spawnRow(z, runTime) {
    const lanes = cfg.lanes.x;
    const used = [];

    if (this.rand() < 0.16) {
      // 全道矮墙
      const kind = this.rand() < 0.5 ? OBSTACLES[1] : OBSTACLES[4];
      for (let i = 0; i < lanes.length; i++) {
        this.addObstacle(kind, lanes[i], z);
      }
    } else {
      const count = this.rand() < 0.45 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        let lane = Math.floor(this.rand() * lanes.length);
        if (used.indexOf(lane) >= 0) { i--; continue; }   // 同一排不重复占同一条道
        used.push(lane);
        this.addObstacle(this.pickObstacle(), lanes[lane], z);
      }
    }

    // 金币：放在没被占的道上
    if (this.rand() < cfg.difficulty.coinChance) {
      const free = [];
      for (let i = 0; i < lanes.length; i++) if (used.indexOf(i) < 0) free.push(i);
      if (free.length) {
        const lane = free[Math.floor(this.rand() * free.length)];
        if (this.rand() < cfg.difficulty.coinRowChance) {
          // 一串金币，沿着空道排开
          const n = 5 + Math.floor(this.rand() * 4);
          for (let i = 0; i < n; i++) {
            this.addItem('coin', 'icon0', lanes[lane], z + 2 + i * 1.3, 0.22, 0, 0.9, 0.45);
          }
        } else {
          this.addItem('coin', 'icon0', lanes[lane], z + 2.5, 0.22, 0, 0.9, 0.45);
        }
      }
    }

    // 隐藏奖励：泡面
    if (this.rand() < cfg.difficulty.bonusChance) {
      const lane = Math.floor(this.rand() * lanes.length);
      this.addItem('bonus', 'prop4', lanes[lane], z + 4, 0.20, 0, 0.8, 0.50);
    }
  }

  addObstacle(def, x, z) {
    this.addItem('obstacle', def.key, x, z, def.hw, def.h, 0, def.vh);
  }

  spawnProp(z) {
    const def = this.pick(PROPS);
    const side = this.rand() < 0.5 ? -1 : 1;
    // 井盖是平铺在路面上的，其余放人行道外侧
    const x = def.key === 'obstacle3'
      ? (this.rand() - 0.5) * cfg.perspective.roadHalf
      : side * (cfg.perspective.walkHalf + 0.4 + this.rand() * 3.2);
    this.addItem('prop', def.key, x, z, 0, 0, 0, def.vh);
  }

  addItem(kind, key, x, z, hw, h, y, vh) {
    const im = assets.get(key);
    const aspect = im ? im.width / im.height : 1;
    this.items.push({
      kind: kind,
      key: key,
      x: x,
      z: z,
      hw: hw,
      h: h,
      y: y || 0,
      vh: vh || 0,
      aspect: aspect,
      taken: false,
    });
  }

  // ------------------------------------------------------------------
  // 碰撞
  // ------------------------------------------------------------------
  /**
   * @param {object} p 玩家 {z, x, y}
   * @returns {Array} 事件列表
   */
  checkCollisions(p) {
    const events = [];
    const c = cfg.collision;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.taken || it.hit || it.kind === 'prop') continue;
      const dz = it.z - p.z;
      if (dz > c.pickupZ || dz < -c.pickupZ) continue;

      const dx = Math.abs(it.x - p.x);
      if (it.kind === 'obstacle') {
        // 脚底高于障碍高度 = 跳过去了
        if (Math.abs(dz) < c.hitZ && dx < it.hw + c.hitHalfX && p.y < it.h) {
          it.hit = true;
          events.push({ type: 'hit', item: it });
        }
      } else {
        if (Math.abs(dz) < c.pickupZ && dx < it.hw + c.pickupHalfX &&
            Math.abs(p.y + 0.8 - it.y) < c.pickupY) {
          it.taken = true;
          events.push({ type: it.kind, item: it });
        }
      }
    }
    return events;
  }

  // ------------------------------------------------------------------
  // 绘制：从远到近（画家算法）
  // ------------------------------------------------------------------
  draw(ctx, camX, camZ) {
    const p = this.perspective;
    const fogFar = cfg.perspective.fogFar;
    const list = this.items.slice().sort(function (a, b) { return b.z - a.z; });

    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it.taken) continue;
      const dz = it.z - camZ;
      if (dz <= cfg.perspective.near || dz > fogFar) continue;

      const im = assets.get(it.key);
      if (!im) continue;

      const pnt = p.point(it.x, it.y, dz, camX);
      const h = it.vh * pnt.s;
      const w = h * it.aspect;
      if (pnt.sy < 0 || pnt.sy > this.layout.height + h) continue;

      // 远处的淡出
      const alpha = Math.max(0.15, Math.min(1, 1.15 - dz / fogFar));
      ctx.globalAlpha = alpha;

      // 影子：让贴图「站」在地上，而不是浮着
      if (it.kind !== 'coin') {
        const g = p.ground(it.x, dz, camX);
        ctx.globalAlpha = alpha * 0.3;
        ctx.fillStyle = '#2c3038';
        ctx.beginPath();
        ctx.ellipse(g.sx, g.sy, w * 0.42, Math.max(1.2, w * 0.09), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = alpha;
      }

      ctx.drawImage(im, pnt.sx - w / 2, pnt.sy - h, w, h);
      ctx.globalAlpha = 1;
    }
  }
}

module.exports = World;
module.exports.OBSTACLES = OBSTACLES;
module.exports.PROPS = PROPS;
