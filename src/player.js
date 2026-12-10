/**
 * 玩家角色：重力积分 + 跳跃手感 + 动画状态机。
 *
 * 手感是这个项目的核心，这里做了四件事：
 *   1) 重力积分（半隐式欧拉），速度上限防止穿透地面；
 *   2) 可变跳跃高度：按住时上升段重力打折，松手时砍掉一部分上升速度，
 *      于是「轻点 = 小跳、按住 = 大跳」，符合直觉；
 *   3) 宽容度：土狼时间（离开地面后还能跳）+ 跳跃缓冲（落地前按跳算数），
 *      消掉「我明明按了但没跳起来」的挫败感；
 *   4) 判定框远小于贴图（见 collision.js）。
 */

const assets = require('./assets');
const collision = require('./collision');

class Player {
  constructor(cfg) {
    this.cfg = cfg;
    this.reset(0, cfg.design.groundY);
  }

  reset(x, groundY) {
    this.x = x;                 // 屏幕横坐标（固定）
    this.groundY = groundY;
    this.y = groundY;           // 脚底 y
    this.vy = 0;
    this.onGround = true;
    this.airTime = 0;           // 离地时间（土狼时间用）
    this.jumpBuffer = 0;        // 跳跃缓存剩余时间
    this.holding = false;       // 手指是否还按着
    this.prevHolding = false;
    this.animTime = 0;
    this.state = 'run';         // run | air | hit
    this.stun = 0;              // 被撞后的硬直时间
    this.invuln = 0;            // 无敌时间
    this.blink = 0;             // 无敌闪烁的计时器
  }

  /** 贴图绘制尺寸（等比缩放到 config 里指定的高度）。 */
  get drawSize() {
    const h = this.cfg.design.playerHeight;
    const img = assets.get('run0');
    const aspect = img ? img.width / img.height : 230 / 211;
    return { w: Math.round(h * aspect), h: h };
  }

  /** 角色在屏幕上的矩形（用于判定和绘制）。 */
  rect() {
    const s = this.drawSize;
    return { x: this.x - s.w / 2, y: this.y - s.h, w: s.w, h: s.h };
  }

  /**
   * @param {number} dt 秒
   * @param {{jumpPressed:boolean, holding:boolean}} input
   */
  update(dt, input) {
    const p = this.cfg.physics;

    this.animTime += dt;
    if (this.stun > 0) this.stun = Math.max(0, this.stun - dt);
    if (this.invuln > 0) {
      this.invuln = Math.max(0, this.invuln - dt);
      this.blink += dt;
    }

    // ---- 跳跃请求：按下的一刻记进缓冲，落地时兑现 ----
    if (input.jumpPressed) this.jumpBuffer = p.jumpBuffer;
    else this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);

    this.prevHolding = this.holding;
    this.holding = !!input.holding;

    // 松手时砍上升速度 —— 轻点小跳的关键
    if (this.prevHolding && !this.holding && this.vy < 0) {
      this.vy *= p.jumpCut;
    }

    // ---- 起跳判定：地面或土狼时间内 ----
    const canJump = this.onGround || this.airTime <= p.coyoteTime;
    if (this.jumpBuffer > 0 && canJump && this.stun <= 0) {
      this.vy = -p.jumpVelocity;
      // 起跳的瞬间手指已经松开（比如落地前提前松手），那就是个小跳
      if (!this.holding) this.vy *= p.jumpCut;
      this.onGround = false;
      this.airTime = 0;
      this.jumpBuffer = 0;
      this.state = 'air';
    }

    // ---- 重力积分 ----
    let g = p.gravity;
    // 按住不放且还在上升 -> 重力打折，跳得更高
    if (this.holding && this.vy < 0) g *= p.holdGravityScale;
    this.vy += g * dt;
    if (this.vy > p.maxFallSpeed) this.vy = p.maxFallSpeed;
    this.y += this.vy * dt;

    // ---- 落地 ----
    if (this.y >= this.groundY) {
      this.y = this.groundY;
      if (!this.onGround) {
        this.onGround = true;
        this.airTime = 0;
      }
      this.vy = 0;
      if (this.stun <= 0) this.state = 'run';
    } else {
      this.onGround = false;
      this.airTime += dt;
      if (this.stun <= 0) this.state = 'air';
    }

    // 被撞后硬直期间固定用踉跄贴图
    if (this.stun > 0) this.state = 'hit';
  }

  /** 是否处于无敌（撞到东西不算数）。 */
  get isInvulnerable() {
    return this.invuln > 0;
  }

  /** 画角色。 */
  draw(ctx) {
    const s = this.drawSize;
    let key = 'run0';
    if (this.state === 'hit') {
      key = this.cfg.player.hitSprite;
    } else if (this.state === 'air') {
      key = this.cfg.player.airSprite;
    } else {
      // 跑步动画：12fps，按时间推进而不是按帧计数，
      // 这样掉帧时动画速度不会变慢（按帧计数在低帧率设备上会变慢）
      const idx = Math.floor(this.animTime * this.cfg.player.runFps) % 4;
      key = 'run' + idx;
    }
    const img = assets.get(key);
    if (!img) return;

    // 无敌期间闪烁，提示玩家「现在撞不死」
    if (this.invuln > 0 && Math.floor(this.blink * 12) % 2 === 0) return;

    const dx = this.x - s.w / 2;
    const dy = this.y - s.h;
    ctx.drawImage(img, dx, dy, s.w, s.h);
  }
}

module.exports = Player;
