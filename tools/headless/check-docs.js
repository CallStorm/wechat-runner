/**
 * 文档数字校验：README.md 和 docs/GAMEPLAY.md 里的手感数字必须跟实测一致。
 *
 * 为什么要有这个：
 *   v1 的真实缺陷就是「判定框参数 / 文档数字 / 无头测试假数据」三处各抄各的，
 *   改了一处另外两处没跟着改 —— 玩家能视觉撞进出租车三分之一却不掉血，而 CI 是绿的。
 *   PR #2 修掉了那一次的实例；这个脚本 + CI 步骤把「文档会悄悄失真」这件事堵住：
 *   谁改了物理参数又忘了更新文档，CI 直接红。
 *
 * 比对规则：
 *   - 高度是整数，跟实测四舍五入后的整数比；
 *   - 百分比是四舍五入到 0.1% 的，两边都取整到 0.1% 再比（不用浮点直接比）；
 *   - 停留时间保留 3 位小数，两边都取整到 0.001 再比。
 *
 * 用法：node tools/headless/check-docs.js
 */

const fs = require('fs');
const path = require('path');
const measure = require('./measure');

const ROOT = path.resolve(__dirname, '..', '..');
const README = path.join(ROOT, 'README.md');
const GAMEPLAY = path.join(ROOT, 'docs', 'GAMEPLAY.md');

const problems = [];
const checked = [];

// ------------------------------------------------------------------
// 小工具
// ------------------------------------------------------------------

/** 一行 Markdown 表格 -> 单元格数组。 */
function splitRow(line) {
  return line.split('|').map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length > 0; });
}

/**
 * 找一张表：表头里含有 needle。
 * @returns {{header: string[], rows: string[][]}|null}
 */
function findTable(md, needle) {
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('|') < 0) continue;
    if (lines[i].indexOf(needle) < 0) continue;
    const header = splitRow(lines[i]);
    const rows = [];
    let j = i + 2;               // 跳过 |---|---| 分隔行
    while (j < lines.length && lines[j].indexOf('|') >= 0) {
      rows.push(splitRow(lines[j]));
      j++;
    }
    return { header: header, rows: rows, line: i + 1 };
  }
  return null;
}

/** 表头/行首里的档位名字 -> 档位 key（'tap' / '1' / '3' / 'max' ...）。 */
function jumpKey(label) {
  if (label.indexOf('极快') >= 0) return 'tap';
  if (label.indexOf('满按') >= 0) return 'max';
  const m = /(\d+)\s*帧/.exec(label);
  if (m) return m[1];
  return null;
}

function num(text) {
  const v = parseFloat(text);
  return isNaN(v) ? null : v;
}

/** 整数比较（文档写整数，实测四舍五入）。 */
function checkInt(where, label, docText, measured) {
  const doc = num(docText);
  if (doc === null) {
    problems.push(where + '：' + label + ' 的数字读不出来（文档写的是「' + docText + '」）');
    return;
  }
  if (Math.round(doc) !== Math.round(measured)) {
    problems.push(where + '：' + label + ' 文档写 ' + Math.round(doc) +
      '，实测 ' + Math.round(measured));
  }
}

/** 百分比比较：两边都取整到 0.1% 再比。 */
function checkPct(where, label, docText, measured) {
  const doc = num(String(docText).replace('%', ''));
  if (doc === null) {
    problems.push(where + '：' + label + ' 的百分比读不出来（文档写的是「' + docText + '」）');
    return;
  }
  if (Math.round(doc * 10) !== Math.round(measured * 10)) {
    problems.push(where + '：' + label + ' 文档写 ' + docText + '，实测 ' +
      (Math.round(measured * 10) / 10) + '%');
  }
}

/** 秒数比较：两边都取整到 0.001 再比。 */
function checkSec(where, label, docText, measured) {
  const doc = num(String(docText).replace('秒', ''));
  if (doc === null) {
    problems.push(where + '：' + label + ' 的秒数读不出来（文档写的是「' + docText + '」）');
    return;
  }
  if (Math.round(doc * 1000) !== Math.round(measured * 1000)) {
    problems.push(where + '：' + label + ' 文档写 ' + doc + ' 秒，实测 ' +
      Math.round(measured * 1000) / 1000 + ' 秒');
  }
}

// ------------------------------------------------------------------
// 1) docs/GAMEPLAY.md 的跳高表
// ------------------------------------------------------------------

function checkGameplayJumpTable(md, m) {
  const where = 'docs/GAMEPLAY.md 跳高表';
  const table = findTable(md, '峰值高度');
  if (!table) {
    problems.push(where + '：没找到表（表头里应该有「峰值高度」）');
    return;
  }
  const hIdx = table.header.indexOf('峰值高度');
  const pIdx = table.header.indexOf('占屏高');
  if (hIdx < 0 || pIdx < 0) {
    problems.push(where + '：表头缺「峰值高度」或「占屏高」列');
    return;
  }
  table.rows.forEach(function (row) {
    const key = jumpKey(row[0]);
    if (!key || !m.byKey[key]) {
      problems.push(where + '：看不懂这一行「' + row[0] + '」对应的档位');
      return;
    }
    const j = m.byKey[key];
    checkInt(where, row[0] + ' 的峰值高度', row[hIdx], j.peak);
    checkPct(where, row[0] + ' 的占屏高', row[pIdx], j.pct);
    checked.push(where + ' / ' + row[0]);
  });
}

// ------------------------------------------------------------------
// 2) docs/GAMEPLAY.md 的障碍表
// ------------------------------------------------------------------

function checkGameplayObstacleTable(md, m) {
  const where = 'docs/GAMEPLAY.md 障碍表';
  const table = findTable(md, '需抬起');
  if (!table) {
    problems.push(where + '：没找到表（表头里应该有「需抬起」）');
    return;
  }
  const hIdx = table.header.indexOf('绘制高');
  const lIdx = table.header.indexOf('需抬起');
  const tIdx = table.header.indexOf('判定框顶比地面高');
  if (hIdx < 0 || lIdx < 0 || tIdx < 0) {
    problems.push(where + '：表头缺「绘制高」/「需抬起」/「判定框顶比地面高」列');
    return;
  }
  // 后面几列是「各档跳高下够不够高」，按表头里的档位名字对上
  const jumpCols = [];
  for (let i = 0; i < table.header.length; i++) {
    const key = jumpKey(table.header[i]);
    if (key && m.byKey[key]) jumpCols.push({ idx: i, key: key });
  }
  if (!jumpCols.length) {
    problems.push(where + '：表头里没有「极快 / N 帧 / 满按」这些档位列');
    return;
  }

  table.rows.forEach(function (row) {
    const name = row[0];
    const o = m.obstacles.filter(function (x) { return x.name === name; })[0];
    if (!o) {
      problems.push(where + '：不认识这个障碍「' + name + '」');
      return;
    }
    checkInt(where, name + ' 的绘制高', row[hIdx], o.drawHeight);
    checkInt(where, name + ' 的需抬起', row[lIdx], o.liftNeeded);
    checkInt(where, name + ' 的判定框顶比地面高', row[tIdx], o.boxTop);
    jumpCols.forEach(function (c) {
      const cell = row[c.idx];
      const want = o.clear[c.key] ? '过' : 'x';
      if (cell !== want) {
        problems.push(where + '：' + name + ' 在「' + table.header[c.idx] +
          '」这一列文档写「' + cell + '」，实测「' + want + '」');
      }
    });
    checked.push(where + ' / ' + name);
  });
}

// ------------------------------------------------------------------
// 3) README.md 里那行跳高数字
// ------------------------------------------------------------------

function checkReadme(md, m) {
  const where = 'README.md 跳高';

  const line = md.split('\n').filter(function (l) { return l.indexOf('极快 tap') >= 0; })[0];
  if (!line) {
    problems.push(where + '：没找到「极快 tap」那一行');
    return;
  }

  const tapM = /极快\s*tap[^跳]*跳\s*([\d.]+)\s*单位（屏高\s*([\d.]+)%）/.exec(line);
  if (!tapM) {
    problems.push(where + '：没找到「极快 tap … 跳 N 单位（屏高 X%）」这句话');
  } else {
    checkInt(where, '极快 tap 的高度', tapM[1], m.byKey.tap.peak);
    checkPct(where, '极快 tap 的占屏高', tapM[2], m.byKey.tap.pct);
    checked.push(where + ' / 极快 tap');
  }

  // 「按住 1 帧 53、2 帧 69、…」这一串
  const seg = line.indexOf('按住') >= 0 ? line.slice(line.indexOf('按住')) : '';
  const holds = [];
  const holdRe = /(\d+)\s*帧\s*([\d.]+)/g;
  let mm;
  while ((mm = holdRe.exec(seg))) holds.push({ hold: mm[1], height: mm[2] });
  if (!holds.length) {
    problems.push(where + '：没找到「按住 N 帧 M」这些数字');
  }
  holds.forEach(function (h) {
    if (!m.byKey[h.hold]) {
      problems.push(where + '：不认识的档位「按住 ' + h.hold + ' 帧」');
      return;
    }
    checkInt(where, '按住 ' + h.hold + ' 帧的高度', h.height, m.byKey[h.hold].peak);
    checked.push(where + ' / 按住 ' + h.hold + ' 帧');
  });

  // 百分比列表：第二组「（屏高 7.4% / 9.6% / …）」对应按住各档
  const groups = line.match(/（屏高\s*([^）]+)）/g) || [];
  if (groups.length < 2) {
    problems.push(where + '：没找到按住各档的屏高百分比列表');
    return;
  }
  const pcts = (groups[1].match(/([\d.]+)%/g) || []).map(function (s) {
    return parseFloat(s);
  });
  if (pcts.length !== holds.length) {
    problems.push(where + '：屏高百分比有 ' + pcts.length + ' 个，按住档位有 ' +
      holds.length + ' 个，对不上');
    return;
  }
  holds.forEach(function (h, i) {
    if (!m.byKey[h.hold]) return;
    checkPct(where, '按住 ' + h.hold + ' 帧的占屏高', pcts[i], m.byKey[h.hold].pct);
  });
}

// ------------------------------------------------------------------
// 4) docs/GAMEPLAY.md 里出租车那几条时间数字（散在正文里）
// ------------------------------------------------------------------

function checkGameplayTaxiProse(md, m) {
  const where = 'docs/GAMEPLAY.md 出租车时间';

  // 三条「在 84 以上停留 X 秒」：按 3 帧 / 6 帧 / 满跳的顺序
  const stays = md.match(/停留\s*\*\*([\d.]+)\s*秒\*\*/g) || [];
  const wantStays = [m.taxi.timeAbove['3'], m.taxi.timeAbove['6'], m.taxi.timeAbove.max];
  if (stays.length < 3) {
    problems.push(where + '：正文里应该有三处「停留 **X 秒**」（3 帧 / 6 帧 / 满跳），' +
      '现在找到 ' + stays.length + ' 处');
  } else {
    ['3 帧', '6 帧', '满跳'].forEach(function (label, i) {
      const docText = stays[i].match(/([\d.]+)\s*秒/)[1];
      checkSec(where, label + ' 在判定框顶之上的停留', docText, wantStays[i]);
    });
  }

  // 横向通过需要的时间：起步速度 / 最高速度
  const needM = /横向通过出租车需要\s*\*\*([\d.]+)\s*秒\*\*/.exec(md);
  if (!needM) {
    problems.push(where + '：没找到「横向通过出租车需要 **X 秒**」');
  } else {
    checkSec(where, '起步速度（' + 420 + '）横向通过需要', needM[1],
      m.taxi.passTimes[420]);
  }
  const fastM = /高速段（900）只要\s*\*\*([\d.]+)\s*秒\*\*/.exec(md);
  if (!fastM) {
    problems.push(where + '：没找到「高速段（900）只要 **X 秒**」');
  } else {
    checkSec(where, '最高速度（900）横向通过需要', fastM[1], m.taxi.passTimes[900]);
  }
}

// ------------------------------------------------------------------
// 入口
// ------------------------------------------------------------------

function main() {
  const m = measure.measureAll();

  const readme = fs.readFileSync(README, 'utf8');
  const gameplay = fs.readFileSync(GAMEPLAY, 'utf8');

  checkGameplayJumpTable(gameplay, m);
  checkGameplayObstacleTable(gameplay, m);
  checkReadme(readme, m);
  checkGameplayTaxiProse(gameplay, m);

  // 脚本自己的自查也跑一遍（实测值跟 config.js 的派生关系对不对得上）
  measure.selfCheck(m).forEach(function (p) {
    problems.push('measure.js 自查：' + p);
  });

  console.log('=== 文档数字校验（实测 vs 文档）===');
  console.log('角色绘制尺寸：' + m.player.drawWidth + '×' + m.player.drawHeight +
    '，满跳 ' + m.maxJump.height + ' 单位（屏高 ' + m.byKey.max.pctText + '）');

  if (problems.length) {
    console.error('\n发现 ' + problems.length + ' 处对不上：');
    problems.forEach(function (p) { console.error('  ! ' + p); });
    console.error('\n提示：改了物理参数后跑 `node tools/headless/measure.js`，' +
      '把输出的表格贴回 README.md 和 docs/GAMEPLAY.md。');
    process.exit(1);
  }

  console.log('校验了 ' + checked.length + ' 项：' +
    'README 跳高数字、docs/GAMEPLAY.md 跳高表与障碍表、出租车时间数字 —— 全部一致。');
}

if (require.main === module) main();

module.exports = { findTable: findTable, splitRow: splitRow };
