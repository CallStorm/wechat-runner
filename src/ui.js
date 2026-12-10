/**
 * UI：HUD、暂停面板、结算面板、提示气泡。
 *
 * 全部用 Canvas 2D 手绘 + assets/img/icon_*.png，
 * 不引入任何 UI 框架（小游戏没有 DOM，也没有 WXML 可用）。
 *
 * 所有坐标用设计单位，和游戏逻辑同一套坐标系，
 * 布局常量放在文件顶部，改位置不用满屏找数字。
 */

const assets = require('./assets');

const FONT = 'sans-serif';
const FONT_SIZE = {
  huge: 64,
  big: 46,
  mid: 32,
  small: 24,
  tiny: 20,
};

/** 画圆角矩形（不用 ctx.roundRect，老基础库不一定支持）。 */
function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** 带描边的文字，浅色背景上也能看清。 */
function text(ctx, str, x, y, size, color, align, weight) {
  ctx.font = (weight || 'bold') + ' ' + size + 'px ' + FONT;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(20,26,38,0.55)';
  ctx.fillText(str, x, y + 3);
  ctx.fillStyle = color || '#ffffff';
  ctx.fillText(str, x, y);
}

/** 普通文字（无描边）。 */
function plainText(ctx, str, x, y, size, color, align, weight) {
  ctx.font = (weight || 'bold') + ' ' + size + 'px ' + FONT;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color || '#ffffff';
  ctx.fillText(str, x, y);
}

/** 半透明遮罩。 */
function dim(ctx, w, h, alpha) {
  ctx.fillStyle = 'rgba(8,12,20,' + (alpha == null ? 0.55 : alpha) + ')';
  ctx.fillRect(0, 0, w, h);
}

/**
 * 一个按钮。
 * 返回 {id, x, y, w, h} 供命中测试使用。
 */
function button(ctx, b, opts) {
  opts = opts || {};
  const primary = opts.primary !== false;
  const r = opts.radius || 18;
  ctx.save();
  if (primary) {
    const g = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
    g.addColorStop(0, '#ffd45e');
    g.addColorStop(1, '#ff9f2e');
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = opts.fill || 'rgba(255,255,255,0.16)';
  }
  roundRect(ctx, b.x, b.y, b.w, b.h, r);
  ctx.fill();
  if (!primary) {
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();

  const cy = b.y + b.h / 2;
  let tx = b.x + b.w / 2;
  if (opts.icon) {
    const img = assets.get(opts.icon);
    const size = opts.iconSize || 40;
    if (img) {
      ctx.drawImage(img, b.x + 26, cy - size / 2, size, size);
      tx = b.x + b.w / 2 + size * 0.6;
    }
  }
  text(ctx, opts.label || '', tx, cy, opts.size || FONT_SIZE.mid,
    primary ? '#4a2c00' : '#ffffff', 'center');
  return b;
}

/** 开关（音效 / 震动）。 */
function toggle(ctx, x, y, on, w, h) {
  const ww = w || 76;
  const hh = h || 38;
  ctx.fillStyle = on ? '#4ad66d' : 'rgba(255,255,255,0.28)';
  roundRect(ctx, x, y, ww, hh, hh / 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(on ? x + ww - hh / 2 : x + hh / 2, y + hh / 2, hh / 2 - 4, 0, Math.PI * 2);
  ctx.fill();
}

class UI {
  /**
   * @param {object} cfg 配置
   * @param {object} layout {width, height, safe:{top,bottom,left,right}}
   */
  constructor(cfg, layout) {
    this.cfg = cfg;
    this.layout = layout;
  }

  setLayout(layout) {
    this.layout = layout;
  }

  // ------------------------------------------------------------------
  // HUD
  // ------------------------------------------------------------------
  /**
   * @param {object} s {score, coins, lives, maxLives, speed}
   * @returns {Array} 可点击区域
   */
  drawHUD(ctx, s) {
    const L = this.layout;
    const left = L.safe.left + 30;
    const top = L.safe.top + 18;

    // 分数
    text(ctx, String(s.score), left, top + 34, FONT_SIZE.huge, '#ffffff', 'left');
    plainText(ctx, '分', left + 6 + this.measure(ctx, String(s.score), FONT_SIZE.huge),
      top + 44, FONT_SIZE.small, 'rgba(255,255,255,0.85)', 'left');

    // 金币
    const coinImg = assets.get('icon0');
    const coinSize = 34;
    const coinY = top + 92;
    if (coinImg) ctx.drawImage(coinImg, left, coinY - coinSize / 2, coinSize, coinSize);
    text(ctx, '×' + s.coins, left + coinSize + 10, coinY, FONT_SIZE.small, '#ffe28a', 'left');

    // 生命（爱心）
    const heartImg = assets.get('icon1');
    if (heartImg) {
      const hs = 32;
      for (let i = 0; i < s.maxLives; i++) {
        const alive = i < s.lives;
        ctx.globalAlpha = alive ? 1 : 0.28;
        ctx.drawImage(heartImg, left + i * (hs + 6), coinY + 34, hs, hs);
        ctx.globalAlpha = 1;
      }
    }

    // 速度：第一视角下速度是核心反馈，必须让玩家看得见
    const kmh = Math.round((s.speed || 0) * 3.6);
    plainText(ctx, kmh + ' km/h', L.width - L.safe.right - 32, L.safe.top + 96,
      FONT_SIZE.small, 'rgba(255,255,255,0.8)', 'right');

    // 暂停按钮
    const bs = 62;
    const bx = L.width - L.safe.right - 30 - bs;
    const by = L.safe.top + 20;
    ctx.fillStyle = 'rgba(20,26,38,0.45)';
    roundRect(ctx, bx, by, bs, bs, 18);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(bx + 21, by + 18, 7, 26);
    ctx.fillRect(bx + 34, by + 18, 7, 26);

    return [{ id: 'pause', x: bx, y: by, w: bs, h: bs }];
  }

  /** 估算文字宽度（没有 measureText 的环境下也能对齐）。 */
  measure(ctx, str, size) {
    try {
      ctx.font = 'bold ' + size + 'px ' + FONT;
      return ctx.measureText(str).width;
    } catch (e) {
      return str.length * size * 0.6;
    }
  }

  // ------------------------------------------------------------------
  // 提示气泡（开局）
  // ------------------------------------------------------------------
  /**
   * @param {number} alpha 0~1 淡入淡出
   * @param {number} t 出现时间（秒）
   */
  drawHint(ctx, alpha, t) {
    if (alpha <= 0.01) return;
    const L = this.layout;
    const arrow = assets.get('icon5');

    const bw = 360;
    const bh = 116;
    const bx = L.width * 0.5 - bw / 2;
    const by = L.height * 0.30 + Math.sin(t * 3) * 6;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    roundRect(ctx, bx, by, bw, bh, 26);
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,50,70,0.25)';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (arrow) {
      const size = 52;
      ctx.drawImage(arrow, bx + 22, by + (bh - size) / 2, size, size);
    }
    plainText(ctx, '上滑跳跃', bx + 92, by + bh / 2 - 16, FONT_SIZE.mid, '#2b3346', 'left');
    plainText(ctx, '左右滑动变道 · 按住跳更高', bx + 92, by + bh / 2 + 20, FONT_SIZE.tiny, '#6a7386', 'left');
    ctx.restore();
  }

  /** 订单气泡：从右侧滑入的订单提示。 */
  drawOrderBubble(ctx, alpha, offset) {
    if (alpha <= 0.01) return;
    const L = this.layout;
    const bubble = assets.get('icon4');
    const bw = 340;
    const bh = 96;
    const bx = L.width - L.safe.right - 40 - bw + offset;
    const by = L.safe.top + 26;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    roundRect(ctx, bx, by, bw, bh, 24);
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,50,70,0.22)';
    ctx.lineWidth = 3;
    ctx.stroke();
    if (bubble) {
      const size = 56;
      ctx.drawImage(bubble, bx + 14, by + (bh - size) / 2, size, size);
    }
    plainText(ctx, '新订单', bx + 82, by + 32, FONT_SIZE.tiny, '#8a93a6', 'left');
    plainText(ctx, '幸福小区 3 栋 502', bx + 82, by + 62, FONT_SIZE.mid, '#2b3346', 'left');
    ctx.restore();
  }

  // ------------------------------------------------------------------
  // 暂停面板
  // ------------------------------------------------------------------
  /**
   * @param {object} s {sound, vibrate}
   * @returns {Array} 可点击区域
   */
  drawPause(ctx, s) {
    const L = this.layout;
    dim(ctx, L.width, L.height, 0.6);

    const pw = 640;
    const ph = 470;
    const px = L.width / 2 - pw / 2;
    const py = L.height / 2 - ph / 2;

    ctx.fillStyle = 'rgba(24,30,44,0.96)';
    roundRect(ctx, px, py, pw, ph, 28);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 2;
    ctx.stroke();

    plainText(ctx, '暂停', px + pw / 2, py + 52, FONT_SIZE.big, '#ffffff', 'center');

    // 设置项
    const gear = assets.get('icon3');
    const rows = [
      { id: 'sound', label: '音效', on: s.sound },
      { id: 'vibrate', label: '震动', on: s.vibrate },
    ];
    const rowY = py + 110;
    const buttons = [];
    rows.forEach(function (row, i) {
      const y = rowY + i * 62;
      if (gear && i === 0) ctx.drawImage(gear, px + 40, y - 16, 32, 32);
      plainText(ctx, row.label, px + 84, y, FONT_SIZE.mid, '#e8ecf5', 'left');
      toggle(ctx, px + pw - 120, y - 19, row.on);
      buttons.push({ id: 'toggle_' + row.id, x: px + pw - 130, y: y - 26, w: 96, h: 52 });
    });

    // 操作提示
    const arrow = assets.get('icon5');
    if (arrow) ctx.drawImage(arrow, px + 40, py + 236, 30, 30);
    plainText(ctx, '上滑跳跃，左右滑动变道', px + 80, py + 251, FONT_SIZE.small, '#93a0b8', 'left');

    // 按钮
    const bw = 250;
    const bh = 76;
    const by = py + ph - bh - 36;
    button(ctx, { x: px + 40, y: by, w: bw, h: bh }, { label: '继续游戏', primary: true });
    buttons.push({ id: 'resume', x: px + 40, y: by, w: bw, h: bh });
    button(ctx, { x: px + pw - 40 - bw, y: by, w: bw, h: bh }, { label: '重新开始', primary: false });
    buttons.push({ id: 'restart', x: px + pw - 40 - bw, y: by, w: bw, h: bh });

    return buttons;
  }

  // ------------------------------------------------------------------
  // 结算面板
  // ------------------------------------------------------------------
  /**
   * @param {object} s {score, distance, coins, best, isRecord, showAd, t}
   * @returns {Array} 可点击区域
   */
  drawResult(ctx, s) {
    const L = this.layout;
    dim(ctx, L.width, L.height, 0.62);

    const pw = 660;
    const ph = 500;
    const px = L.width / 2 - pw / 2;
    const py = L.height / 2 - ph / 2;

    ctx.fillStyle = 'rgba(24,30,44,0.97)';
    roundRect(ctx, px, py, pw, ph, 28);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 新纪录小旗
    if (s.isRecord) {
      const flag = assets.get('icon6');
      plainText(ctx, '新纪录！', px + pw / 2, py + 52, FONT_SIZE.big, '#ffd45e', 'center');
      if (flag) ctx.drawImage(flag, px + pw / 2 + 92, py + 30, 44, 44);
    } else {
      plainText(ctx, '本局结束', px + pw / 2, py + 52, FONT_SIZE.big, '#ffffff', 'center');
    }

    // 角色：第一视角看不到自己，结算面板让他出来抖抖（跑酷的仪式感）
    const hero = assets.get('run0') || assets.get('air0');
    if (hero) {
      const hh = 92;
      const hw = hh * (hero.width / hero.height);
      const hop = Math.abs(Math.sin((s.t || 0) * 4)) * 10;
      ctx.drawImage(hero, px + 34, py + ph - 208 - hop, hw, hh);
    }

    // 数据行
    const star = assets.get('icon2');
    const coin = assets.get('icon0');
    const rows = [
      { icon: star, label: '得分', value: String(s.score) },
      { icon: null, label: '距离', value: s.distance + ' 米' },
      { icon: coin, label: '金币', value: '×' + s.coins },
      { icon: null, label: '最高分', value: String(s.best) },
    ];
    const ry = py + 118;
    rows.forEach(function (row, i) {
      const y = ry + i * 56;
      if (row.icon) ctx.drawImage(row.icon, px + 46, y - 18, 36, 36);
      plainText(ctx, row.label, px + 96, y, FONT_SIZE.mid, '#93a0b8', 'left');
      plainText(ctx, row.value, px + pw - 52, y, FONT_SIZE.mid, '#ffffff', 'right');
    });

    const buttons = [];
    // 再来一局
    const bw = 560;
    const bh = 82;
    const by = py + ph - bh - 34;
    button(ctx, { x: px + 50, y: by, w: bw, h: bh }, { label: '再来一局', primary: true });
    buttons.push({ id: 'again', x: px + 50, y: by, w: bw, h: bh });

    // 看广告翻倍（只有配置了广告位才显示）
    if (s.showAd) {
      const adw = 560;
      const adh = 66;
      const ady = by - adh - 18;
      button(ctx, { x: px + 50, y: ady, w: adw, h: adh }, {
        label: '看广告 金币翻倍', primary: false, icon: 'icon7', iconSize: 38, size: FONT_SIZE.mid,
      });
      buttons.push({ id: 'ad', x: px + 50, y: ady, w: adw, h: adh });
    }

    return buttons;
  }

  // ------------------------------------------------------------------
  // 加载页
  // ------------------------------------------------------------------
  drawLoading(ctx, progress) {
    const L = this.layout;
    dim(ctx, L.width, L.height, 1);
    plainText(ctx, '外卖员跑酷', L.width / 2, L.height / 2 - 40, FONT_SIZE.huge, '#ffd45e', 'center');
    const bw = 320;
    const bx = L.width / 2 - bw / 2;
    const by = L.height / 2 + 30;
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    roundRect(ctx, bx, by, bw, 16, 8);
    ctx.fill();
    ctx.fillStyle = '#ffd45e';
    roundRect(ctx, bx, by, Math.max(16, bw * progress), 16, 8);
    ctx.fill();
    plainText(ctx, '加载中…', L.width / 2, by + 52, FONT_SIZE.small, '#93a0b8', 'center');
  }
}

module.exports = UI;
module.exports.roundRect = roundRect;
module.exports.text = text;
module.exports.plainText = plainText;
module.exports.dim = dim;
module.exports.button = button;
module.exports.FONT_SIZE = FONT_SIZE;
