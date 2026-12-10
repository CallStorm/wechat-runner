/**
 * 第一视角的前景：车把、双手、车筐、外卖箱。
 *
 * 这一层画在所有世界内容之上，作用是让玩家始终知道「我在哪、我多快、我往哪拐」。
 * 全部用 Canvas 路径画，没有额外素材（美术素材只有侧视图，背面画不出来）。
 */

const cfg = require('./config');

class FPV {
  constructor(layout) {
    this.layout = layout;
  }

  setLayout(layout) {
    this.layout = layout;
  }

  /**
   * @param {object} p 玩家 {bob, speedK, laneT, laneFrom, laneTo, y, onGround}
   */
  draw(ctx, p) {
    const L = this.layout;
    const u = L.height / 720;               // 1 设计单位对应的像素
    const cx = L.width / 2;

    // 变道时车把跟着歪一点，跳跃时车头抬起一点
    const lean = (p.laneTo - p.laneFrom) * (1 - p.laneT) * 0.06;
    const lift = p.onGround ? 0 : Math.min(1, p.y / 1.6) * 22 * u;
    const bob = Math.sin(p.bob) * 3.2 * u;

    ctx.save();
    ctx.translate(cx, L.height + bob + lift);
    ctx.rotate(lean);

    const bw = L.width * 0.34;              // 车把半长

    // ---- 远景层：前叉（从车把中间往下伸，下半截被车筐挡住）----
    ctx.fillStyle = '#232830';
    ctx.beginPath();
    ctx.moveTo(-11 * u, 34 * u);
    ctx.lineTo(11 * u, 34 * u);
    ctx.lineTo(7 * u, -72 * u);
    ctx.lineTo(-7 * u, -72 * u);
    ctx.closePath();
    ctx.fill();

    // ---- 外卖箱：红色箱子塞在车筐里，撑住「外卖员」的身份 ----
    // 先画箱子、再画车筐：筐的前沿会把箱子的下半截挡住，箱子露出上半截
    ctx.fillStyle = '#e8552f';
    ctx.fillRect(-44 * u, -118 * u, 88 * u, 62 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.font = 'bold ' + (24 * u) + 'px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('外卖', 0, -100 * u);

    // ---- 车筐（在车把的前下方，所以先画）----
    const bw2 = 76 * u;
    ctx.fillStyle = '#474e5b';
    ctx.beginPath();
    ctx.moveTo(-bw2, 30 * u);
    ctx.lineTo(bw2, 30 * u);
    ctx.lineTo(bw2 - 15 * u, -84 * u);
    ctx.lineTo(-bw2 + 15 * u, -84 * u);
    ctx.closePath();
    ctx.fill();

    // 筐的竖条：一根根画出来才像「筐」，不然是个塑料盒
    ctx.strokeStyle = 'rgba(24,28,34,0.45)';
    ctx.lineWidth = 3 * u;
    for (let i = -4; i <= 4; i++) {
      const t = i / 4;
      const x0 = t * (bw2 - 3 * u);
      const x1 = t * (bw2 - 17 * u);
      ctx.beginPath();
      ctx.moveTo(x0, 24 * u);
      ctx.lineTo(x1, -82 * u);
      ctx.stroke();
    }

    // 筐沿：压在箱子和车把之间，挡住箱子的底
    ctx.fillStyle = '#5b6373';
    ctx.fillRect(-bw2 + 11 * u, -92 * u, (bw2 - 11 * u) * 2, 11 * u);

    // ---- 车把（比车筐离眼睛近，所以压在车筐上面）----
    ctx.fillStyle = '#2b2f38';
    ctx.fillRect(-bw, -62 * u, bw * 2, 26 * u);
    ctx.fillStyle = '#191d23';
    ctx.fillRect(-bw, -62 * u, bw * 2, 9 * u);

    // 把套
    ctx.fillStyle = '#101318';
    ctx.fillRect(-bw, -66 * u, 52 * u, 30 * u);
    ctx.fillRect(bw - 52 * u, -66 * u, 52 * u, 30 * u);

    // ---- 双手（最前面）----
    ctx.fillStyle = '#f0b183';
    ctx.beginPath();
    ctx.ellipse(-bw + 26 * u, -50 * u, 28 * u, 17 * u, -0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(bw - 26 * u, -50 * u, 28 * u, 17 * u, 0.18, 0, Math.PI * 2);
    ctx.fill();
    // 手腕往画面外延伸一点，别像两颗悬空的球
    ctx.fillStyle = '#e0a273';
    ctx.fillRect(-bw + 4 * u, -56 * u, 26 * u, 12 * u);
    ctx.fillRect(bw - 30 * u, -56 * u, 26 * u, 12 * u);

    ctx.restore();

    this.drawSpeedFx(ctx, p, u);
  }

  /** 高速时的边缘速度线，越快越明显。 */
  drawSpeedFx(ctx, p, u) {
    const L = this.layout;
    const k = Math.max(0, (p.speedK - 0.35) / 0.65);
    if (k <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = k * 0.18;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * u;
    const n = 14;
    for (let i = 0; i < n; i++) {
      const t = (i / n + (p.bob * 0.35) % (1 / n)) % 1;
      const y = L.height * (0.15 + t * 0.8);
      const len = (40 + 120 * k) * u;
      const x = i % 2 === 0 ? L.width * 0.03 : L.width * 0.97;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (i % 2 === 0 ? len : -len), y);
      ctx.stroke();
    }
    ctx.restore();
  }
}

module.exports = FPV;
