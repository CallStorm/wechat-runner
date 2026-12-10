/**
 * 排行榜接口占位。
 *
 * 微信好友排行榜必须跑在「开放数据域」（open data domain）里：
 * 主域拿不到好友数据，只能通过 wx.getOpenDataContext() 拿到一个
 * 独立的 subContext，再用 postMessage 和它通信，让它去画。
 *
 * 第一版不做完整实现（没有开放数据域目录，也没有后端），
 * 但接口位置和接法写在这里，后面要接的时候照着填即可。
 *
 * ------------------------------------------------------------------
 * 接入步骤
 * ------------------------------------------------------------------
 * 1) 新建目录 openDataContext/，放一个 game.js：
 *
 *      const sharedCanvas = wx.getSharedCanvas()
 *      const ctx = sharedCanvas.getContext('2d')
 *      // 收到主域消息后在这里画排行榜
 *      wx.onMessage((msg) => { ... })
 *
 *    注意：开放数据域里只有 wx 的子集（没有 createCanvas、没有网络请求），
 *    排行榜图片必须主域先画到一张离屏 canvas，再通过 sharedCanvas 传过去。
 *
 * 2) game.json 里声明：
 *
 *      { "openDataContext": "openDataContext" }
 *
 * 3) 主域调用（就是下面这几个函数）：
 *
 *      const ctx = wx.getOpenDataContext()
 *      ctx.postMessage({ type: 'render', score: 12345 })
 *
 * 4) 开放数据域里用 wx.getFriendCloudStorage() 拿好友分数，
 *    wx.setUserCloudStorage() 写自己的分数（这两个只能在开放数据域里调）。
 *
 * 5) 主域用 wx.onMessage 接收开放数据域回传的数据，再画到主 canvas。
 */

const platform = require('./platform');

/** 主域拿到开放数据域的通信句柄。没有配置时返回 null。 */
function getOpenDataContext() {
  try {
    if (platform.hasWx && typeof wx.getOpenDataContext === 'function') {
      return wx.getOpenDataContext();
    }
  } catch (e) {
    // 未声明 openDataContext 时会抛错，忽略
  }
  return null;
}

/**
 * 把本局分数发给开放数据域渲染。
 * @param {number} score
 * @param {object} extra 附加信息（名次、头像等）
 */
function submitToOpenData(score, extra) {
  const ctx = getOpenDataContext();
  if (!ctx) return false;
  try {
    ctx.postMessage({
      type: 'render',
      score: score,
      ts: Date.now(),
      extra: extra || {},
    });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 预留：拉取好友排行榜数据。
 * 开放数据域里才有 wx.getFriendCloudStorage，主域调用会失败，
 * 所以这里只是把「想接排行榜时该调什么」写清楚。
 */
function fetchFriendRanks(callback) {
  // 真正的取数要在开放数据域里做：
  //   wx.getFriendCloudStorage({
  //     keyList: ['score'],
  //     success(res) { res.data.forEach(item => { item.KVDataList }) }
  //   })
  // 主域通过 wx.onMessage 接收开放数据域整理好的结果。
  if (typeof callback === 'function') callback(null, []);
  return [];
}

module.exports = { getOpenDataContext, submitToOpenData, fetchFriendRanks };
