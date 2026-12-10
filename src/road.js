/**
 * 路面与背景的绘制。
 *
 * 三层结构（从远到近）：
 *   1) 天空 + 远景城市（bg_mid，整幅拉伸当地平线上的背景板）
 *   2) 地面（路面两侧的地表）
 *   3) 路面：按纵深切成一段段梯形，从远到近画 —— 这就是 Mode 7
 *
 * 为什么不用贴图直接铺路：现有的 bg_road 是侧视马路，
 * 透视地面必须自己按「每一段的左右边界各算一次投影」拼出来。
 */

const assets = require('./assets');
const cfg = require('./config');

/** 画一个梯形（四个点，顺序为 远左→远右→近右→近左）。 */
function quad(ctx, a, b, c, d) {
  ctx.beginPath();
  ctx.moveTo(a.sx, a.sy);
  ctx.lineTo(b.sx, b.sy);
  ctx.lineTo(c.sx, c.sy);
  ctx.lineTo(d.sx, d.sy);
  ctx.closePath();
  ctx.fill();
}

class Road {
  constructor(layout, perspective) {
    this.setLayout(layout, perspective);
  }

  setLayout(layout, perspective) {
    this.layout = layout;
    this.perspective = perspective;
  }

  // ------------------------------------------------------------------
  // 背景（天空 + 城市 + 地表）：在实体之前画
  // ------------------------------------------------------------------
  drawBack(ctx, camX, camZ) {
    const L = this.layout;
    const horizon = this.perspective.horizon;

    // 天空
    ctx.fillStyle = '#8fd3f4';
    ctx.fillRect(0, 0, L.width, horizon + 1);

    // 地表（路面两侧）
    ctx.fillStyle = '#8b9484';
    ctx.fillRect(0, horizon, L.width, L.height - horizon);

    this.drawSkyline(ctx, camX, camZ);
    this.drawSurface(ctx, camX, camZ);
  }

  /**
   * 远景：用 bg_mid（街景：楼房 + 围墙 + 人行道）当地平线上的背景板。
   *
   * 两个关键点：
   *   1) 尺寸 —— 背景板画得越大越像「一堵墙贴在眼前」，
   *      画得越小越像「远处的城市」，所以只让它占地平线以上的一小段；
   *   2) 不平铺 —— 一张 1024 宽的图横着铺两次，重复感一眼就看出来，
   *      所以改成整幅横向拉伸铺满，只留一点点视差偏移。
   */
  drawSkyline(ctx, camX, camZ) {
    const im = assets.get('bgMid') || assets.get('bgFar');
    if (!im) return;
    const L = this.layout;
    const horizon = this.perspective.horizon;

    const h = horizon * 0.80;                 // 背景高度
    const w = L.width * 1.5;                  // 横向拉宽到超出屏幕，偏移时不会露边
    const y = horizon - h + 3;                // 底部压在地平线上

    // 物理上它在无穷远，不该随摄像机平移，但完全不动会显得是贴纸，给一点点视差
    const shift = -(camX * 3 + camZ * 0.8);
    ctx.drawImage(im, shift - (w - L.width) / 2, y, w, h);
  }

  /**
   * 路面：沿纵深切成若干梯形段，从远到近画。
   * 每一段的左右边缘都单独投影，所以近处宽、远处窄，透视自然成立。
   */
  drawSurface(ctx, camX, camZ) {
    const p = this.perspective;
    const half = cfg.perspective.roadHalf;
    const walk = cfg.perspective.walkHalf;
    const curb = half + 0.28;                 // 路缘石宽度
    const band = cfg.perspective.bandDepth;

    // 采样所有分段的边界（相邻段共用边界，不会出现接缝）
    const far = cfg.perspective.fogFar;
    let dz = far;
    while (dz > cfg.perspective.near) {
      const next = Math.max(cfg.perspective.near, dz - band);
      const lf = p.ground(-half, dz, camX), rf = p.ground(half, dz, camX);
      const ln = p.ground(-half, next, camX), rn = p.ground(half, next, camX);
      const clf = p.ground(-curb, dz, camX), cnf = p.ground(-curb, next, camX);
      const crf = p.ground(curb, dz, camX), crn = p.ground(curb, next, camX);
      const wlf = p.ground(-walk, dz, camX), wln = p.ground(-walk, next, camX);
      const wrf = p.ground(walk, dz, camX), wrn = p.ground(walk, next, camX);

      // 沥青
      ctx.fillStyle = '#565a62';
      quad(ctx, lf, rf, rn, ln);
      // 路缘石
      ctx.fillStyle = '#c2c7cd';
      quad(ctx, clf, lf, ln, cnf);
      quad(ctx, rf, crf, crn, rn);
      // 人行道
      ctx.fillStyle = '#9aa0a8';
      quad(ctx, wlf, clf, cnf, wln);
      quad(ctx, crf, wrf, wrn, crn);

      dz = next;
    }

    // 车道虚线：位置固定在世界坐标里，所以会朝镜头流过来
    ctx.fillStyle = '#e6e6e0';
    const halfLane = 0.11;
    const start = Math.ceil(camZ / 4) * 4;
    for (let wz = start; wz < camZ + far; wz += 4) {
      const z0 = wz - camZ;
      const z1 = wz + 1.8 - camZ;
      if (z0 <= cfg.perspective.near) continue;
      for (let i = 0; i < 2; i++) {
        const lx = cfg.lanes.x[i] + cfg.lanes.x[i + 1];
        const a = p.ground(lx - halfLane, z0, camX);
        const b = p.ground(lx + halfLane, z0, camX);
        const c = p.ground(lx + halfLane, z1, camX);
        const d = p.ground(lx - halfLane, z1, camX);
        quad(ctx, a, b, c, d);
      }
    }
  }

  // ------------------------------------------------------------------
  // 地平线雾：在实体之后画，远处的障碍和城市融进雾里
  // ------------------------------------------------------------------
  drawFog(ctx) {
    const L = this.layout;
    const horizon = this.perspective.horizon;
    // 雾要一直淡到画面中段，不然地平线附近会出现一条硬边
    const g = ctx.createLinearGradient(0, horizon - 30, 0, horizon + 150);
    g.addColorStop(0, 'rgba(198,226,248,0)');
    g.addColorStop(0.25, 'rgba(198,226,248,0.55)');
    g.addColorStop(1, 'rgba(198,226,248,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, horizon - 30, L.width, 180);
  }
}

module.exports = Road;
module.exports.quad = quad;
