/**
 * 透视投影。
 *
 * 世界坐标：
 *   x  横向（米），左负右正
 *   y  竖直（米），0 = 地面，向上为正
 *   z  前进（米），沿路增大
 *
 * 投影公式（针孔模型，摄像机水平朝前）：
 *   s  = f / dz                 dz = 到摄像机的纵深（米），s 是该处的「像素/米」
 *   sx = 画面中线 + (x - camX) × s
 *   sy = 地平线 + 摄像机高度 × s - y × s
 *
 * 关键点：dz 必须是「离摄像机多远」，不是世界的 z 本身。
 * 之前横版版本没有这个问题，因为根本没有透视。
 */

const cfg = require('./config');

class Perspective {
  constructor(layout) {
    this.setLayout(layout);
  }

  setLayout(layout) {
    this.layout = layout;
    // 焦距跟画面宽走比例，这样不同宽高比下水平视野一致
    this.f = layout.width * cfg.perspective.focal;
    this.horizon = layout.height * cfg.perspective.horizon;
    this.camY = cfg.perspective.cameraHeight;
  }

  /**
   * 摄像机高度（米）。
   * 跳跃时跟着一起升高 —— 不然玩家跳起来画面纹丝不动，
   * 完全没有「跳起来了」的反馈。高度变了，路面在屏幕上就会上下移动。
   */
  setCameraHeight(h) {
    this.camY = h;
  }

  /** 纵深 dz 处的缩放（像素/米）。 */
  scale(dz) {
    return this.f / Math.max(cfg.perspective.near, dz);
  }

  /** 地面点 (x, dz) 的屏幕坐标。camX 是摄像机当前横向位置。 */
  ground(x, dz, camX) {
    const s = this.scale(dz);
    return {
      sx: this.layout.width / 2 + (x - camX) * s,
      sy: this.horizon + this.camY * s,
      s: s,
    };
  }

  /** 世界点 (x, y, dz) 的屏幕坐标。 */
  point(x, y, dz, camX) {
    const p = this.ground(x, dz, camX);
    p.sy -= y * p.s;
    return p;
  }
}

module.exports = Perspective;
