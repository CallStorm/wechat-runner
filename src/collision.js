/**
 * 碰撞：纯 AABB 矩形判定 + 一点点容差。
 *
 * 不引物理引擎的原因（见 README）：
 *   跑酷只需要「矩形是否相交」这一件事，引入 Matter.js / Planck.js 会带来
 *   DOM 适配层依赖和额外包体，而主包上限 4MB 是最硬的约束。
 *
 * 容差设计：
 *   判定框比贴图小（见 config.collision），再额外把两个框各缩 tolerance，
 *   玩家擦着障碍边缘过去时不算撞。这是「明明没碰到却死了」这类差评的主要来源。
 */

/** 两个 AABB 是否相交（a、b 都是 {x, y, w, h}，y 为顶边）。 */
function overlaps(a, b) {
  return a.x < b.x + b.w &&
         a.x + a.w > b.x &&
         a.y < b.y + b.h &&
         a.y + a.h > b.y;
}

/**
 * 把一个矩形按四条边分别内缩。
 * @param {object} rect {x,y,w,h}
 * @param {number} left 左内缩
 * @param {number} top 上内缩
 * @param {number} right 右内缩
 * @param {number} bottom 下内缩
 */
function inset(rect, left, top, right, bottom) {
  return {
    x: rect.x + left,
    y: rect.y + top,
    w: Math.max(0, rect.w - left - right),
    h: Math.max(0, rect.h - top - bottom),
  };
}

/**
 * 角色的判定框。
 * 贴图是 187×211 的画布，人只占中间一条，所以左右各收 40，
 * 头顶收 16（帽子上面是空白），脚底收 4（脚尖下面有一点余量）。
 *
 * 注意：内缩量是按贴图尺寸算出来的，贴图重新裁剪后必须同步核对这一条。
 * （切图脚本把角色从 230×211 换成 187×211 时就漏改过，
 *   绘制宽度从 196 掉到 160，判定框一度只剩 44 宽 —— 玩家能看见自己
 *   半个身子插进出租车里却不掉血。）
 */
function playerBox(rect, cfg) {
  const c = cfg.collision;
  return inset(rect, c.playerInsetX, c.playerInsetTop, c.playerInsetX, c.playerInsetBottom);
}

/** 障碍的判定框：比贴图略小，再加上全局容差（双方各缩）。 */
function obstacleBox(rect, cfg) {
  const c = cfg.collision;
  const inner = inset(rect, c.obstacleInsetX, c.obstacleInsetTop, c.obstacleInsetX, c.obstacleInsetBottom);
  return inset(inner, c.tolerance, c.tolerance, c.tolerance, c.tolerance);
}

/** 圆心距判定（平方比较，省一次开方）。 */
function circleHitAt(x, y, cx, cy, r) {
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/**
 * 拾取判定：金币 / 泡面。
 * 用圆不用方框 —— 玩家看到金币就算吃到，不会因为差几像素没吃到而烦躁。
 * @param {object} playerRect 角色贴图矩形（世界坐标）
 * @param {object} itemRect   道具矩形（世界坐标）
 */
function pickupHit(playerRect, itemRect, radius) {
  const px = playerRect.x + playerRect.w / 2;
  const py = playerRect.y + playerRect.h * 0.45; // 胸口位置，比几何中心更符合体感
  const ix = itemRect.x + itemRect.w / 2;
  const iy = itemRect.y + itemRect.h / 2;
  return circleHitAt(px, py, ix, iy, radius);
}

module.exports = { overlaps, inset, playerBox, obstacleBox, circleHitAt, pickupHit };
