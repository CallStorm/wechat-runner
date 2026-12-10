/**
 * 玩家：第一视角下的状态机。
 *
 * 第一视角看不到角色，所以这里管的是「摄像机 + 车」：
 *   z   前进到哪了（米）—— 同时也是里程和分数的来源
 *   x   横向位置（米）—— 变道时在三条道之间插值
 *   y   车轮离地高度（米）—— 跳跃
 *
 * 手感三件套（跟横版版一致，但单位换成米）：
 *   1) 重力积分；
 *   2) 可变跳跃高度：按住时上升段重力打折，松手时砍掉一部分上升速度；
 *   3) 宽容度：土狼时间 + 跳跃缓冲。
 */

const cfg = require('./config');

class Player {
  constructor() {
    this.reset();
  }

  reset() {
    this.z = 0;
    this.lane = 1;          // 初始在中间道
    this.x = cfg.lanes.x[1];
    this.laneFrom = this.x;
    this.laneTo = this.x;
    this.laneT = 1;

    this.y = 0;             // 脚底高度
    this.vy = 0;
    this.onGround = true;
    this.airTime = 0;
    this.jumpBuffer = 0;
    this.holding = false;
    this.prevHolding = false;

    this.speed = cfg.speed.start;
    this.runTime = 0;
    this.stun = 0;          // 撞到后的硬直
    this.invuln = 0;        // 无敌时间
    this.frozen = false;    // 死亡后冻结前进
    this.bob = 0;           // 车身的颠簸相位（前景用）
    this.speedK = 0;        // 0~1 的速度进度（前景用）
  }

  /**
   * @param {number} dt 秒
   * @param {object} input {jumpPressed, holding, laneDelta}
   */
  update(dt, input) {
    this.updateSpeed(dt);
    this.updateLane(dt, input);
    this.updateJump(dt, input);
    this.bob += dt * (2.6 + this.speedK * 5.5);
    if (this.invuln > 0) this.invuln = Math.max(0, this.invuln - dt);
  }

  updateSpeed(dt) {
    const s = cfg.speed;
    // 死亡后冻结：场景停住，但角色还要继续落体
    if (this.frozen) {
      this.speed = 0;
      return;
    }
    this.runTime += dt;
    // 速度按 1-e^(-t/τ) 逼近上限，前期慢、后期稳，不会突然窜起来
    const k = 1 - Math.exp(-this.runTime / s.rampTime);
    this.speedK = k;
    let speed = s.start + (s.max - s.start) * k;
    if (this.stun > 0) {
      this.stun = Math.max(0, this.stun - dt);
      speed *= s.hitStunScale;     // 撞到后先减速，给玩家反应时间
    }
    this.speed = speed;
    this.z += speed * dt;
  }

  updateLane(dt, input) {
    if (input.laneDelta) {
      const next = Math.max(0, Math.min(cfg.lanes.x.length - 1, this.lane + input.laneDelta));
      if (next !== this.lane) {
        this.lane = next;
        this.laneFrom = this.x;
        this.laneTo = cfg.lanes.x[next];
        this.laneT = 0;
      }
    }
    if (this.laneT < 1) {
      this.laneT = Math.min(1, this.laneT + dt / cfg.lanes.changeTime);
      // 缓出：起步快、收尾稳，看起来像真的「拐」过去
      const k = 1 - Math.pow(1 - this.laneT, 2);
      this.x = this.laneFrom + (this.laneTo - this.laneFrom) * k;
    } else {
      this.x = this.laneTo;
    }
  }

  updateJump(dt, input) {
    const p = cfg.physics;

    if (input.jumpPressed) this.jumpBuffer = p.jumpBuffer;
    else this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);

    this.prevHolding = this.holding;
    this.holding = !!input.holding;

    // 松手砍上升速度 —— 轻点是小跳的关键
    // 注意约定：y 是「离地高度」，向上为正，所以上升时 vy > 0
    if (this.prevHolding && !this.holding && this.vy > 0) {
      this.vy *= p.jumpCut;
    }

    // 起跳判定：地面或土狼时间内
    const canJump = this.onGround || this.airTime <= p.coyoteTime;
    if (this.jumpBuffer > 0 && canJump && this.stun <= 0) {
      this.vy = p.jumpVelocity;
      // 起跳瞬间手指已经松开（落地前提前松手）= 小跳
      if (!this.holding) this.vy *= p.jumpCut;
      this.onGround = false;
      this.airTime = 0;
      this.jumpBuffer = 0;
    }

    let g = p.gravity;
    // 按住不放且还在上升 -> 重力打折，跳得更高
    if (this.holding && this.vy > 0) g *= p.holdGravityScale;
    this.vy -= g * dt;
    if (this.vy < -p.maxFallSpeed) this.vy = -p.maxFallSpeed;

    // 站在地上时重力不应该把人压进地里：只有离开地面才积分高度
    if (this.onGround && this.vy <= 0) {
      this.vy = 0;
      this.y = 0;
    } else {
      this.y += this.vy * dt;
      if (this.y <= 0) {
        this.y = 0;
        this.vy = 0;
        this.onGround = true;
        this.airTime = 0;
      } else {
        this.onGround = false;
        this.airTime += dt;
      }
    }
  }

  /** 被撞到：扣血 + 短暂无敌 + 减速硬直。 */
  hit() {
    this.invuln = cfg.player.invulnerable;
    this.stun = cfg.speed.hitStunTime;
    // 撞到时小幅弹起，给一点「被顶了一下」的反馈
    if (this.y <= 0.001) {
      this.vy = 1.6;
      this.onGround = false;
    }
  }

  get isInvulnerable() {
    return this.invuln > 0;
  }

  /** 里程（米）。 */
  get distance() {
    return this.z;
  }
}

module.exports = Player;
