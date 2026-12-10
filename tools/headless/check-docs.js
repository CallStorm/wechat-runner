/**
 * 文档数字校验：README.md 和 docs/GAMEPLAY.md 里的手感数字必须跟实测一致。
 *
 * 为什么要有这个：
 *   v1 的真实缺陷就是「判定框参数 / 文档数字 / 无头测试假数据」三处各抄各的，
 *   改了一处另外两处没跟着改 —— 玩家能视觉撞进出租车三分之一却不掉血，而 CI 是绿的。
 *   PR #2 修掉了那一次的实例；这个脚本 + CI 步骤把「文档会悄悄失真」这件事堵住：
 *   谁改了物理参数又忘了更新文档，CI 直接红。
 *
 * 数字全部来自 tools/headless/measure.js（走真实手势路径的实测），
 * 这个脚本不自己算 —— 免得又出现「两套算法各算各的」。
 *
 * 比对规则：
 *   - 长度（米）取整到 0.01 米再比；
 *   - 时间（秒）取整到 0.01 秒再比；
 *   - 时机余量（毫秒）取整到 1 毫秒再比；
 *   - 「能过的障碍」按集合比（顺序无所谓）。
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

/** 档位名字 -> 档位 key（'tap' / '6' / '12' / 'max'）。 */
function tierKey(label) {
  if (label.indexOf('轻点') >= 0) return 'tap';
  if (label.indexOf('满按') >= 0) return 'max';
  if (label.indexOf('短按') >= 0) return '6';
  if (label.indexOf('中按') >= 0) return '12';
  return null;
}

function num(text) {
  const v = parseFloat(String(text).replace(/[^\d.\-]/g, ''));
  return isNaN(v) ? null : v;
}

/** 数值比较：两边都按 digits 位小数取整再比（不用浮点直接比）。 */
function checkNum(where, label, docText, measured, digits, unit) {
  const doc = num(docText);
  if (doc === null) {
    problems.push(where + '：' + label + ' 的数字读不出来（文档写的是「' + docText + '」）');
    return;
  }
  const f = Math.pow(10, digits);
  if (Math.round(doc * f) !== Math.round(measured * f)) {
    problems.push(where + '：' + label + ' 文档写 ' + doc + (unit || '') +
      '，实测 ' + (Math.round(measured * f) / f) + (unit || ''));
  }
}

/** 集合比较：文档里用「、」分隔的障碍名。 */
function checkSet(where, label, docText, measuredSet) {
  const doc = String(docText).split('、').map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length > 0 && s !== '——' && s !== '-' && s !== '无'; });
  const got = measuredSet.slice().sort();
  const want = doc.slice().sort();
  if (got.join('、') !== want.join('、')) {
    problems.push(where + '：' + label + ' 文档写「' + doc.join('、') +
      '」，实测「' + got.join('、') + '」');
  }
}

/** 在正文里找「某个短语后面的数字」。 */
function numberAfter(md, phrase, digits, unit) {
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const idx = lines[i].indexOf(phrase);
    if (idx < 0) continue;
    const m = /([\d.]+)\s*(秒|米|毫秒)?/.exec(lines[i].slice(idx + phrase.length));
    if (!m) continue;
    const v = parseFloat(m[1]);
    return { value: v, unit: m[2] || unit || '', line: i + 1 };
  }
  return null;
}

// ------------------------------------------------------------------
// 1) docs/GAMEPLAY.md 的跳高表
// ------------------------------------------------------------------

function checkGameplayJumpTable(md, m) {
  const where = 'docs/GAMEPLAY.md 跳高表';
  const table = findTable(md, '按住时长');
  if (!table) {
    problems.push(where + '：没找到表（表头里应该有「按住时长」）');
    return;
  }
  const hIdx = table.header.indexOf('跳跃高度');
  const aIdx = table.header.indexOf('滞空');
  const cIdx = table.header.indexOf('能过的障碍');
  if (hIdx < 0 || aIdx < 0 || cIdx < 0) {
    problems.push(where + '：表头缺「跳跃高度」/「滞空」/「能过的障碍」列');
    return;
  }
  table.rows.forEach(function (row) {
    const key = tierKey(row[0]);
    if (!key || !m.byKey[key]) {
      problems.push(where + '：看不懂这一行「' + row[0] + '」对应的档位');
      return;
    }
    const t = m.byKey[key];
    checkNum(where, row[0] + ' 的跳跃高度', row[hIdx], t.peak, 2, ' 米');
    checkNum(where, row[0] + ' 的滞空时间', row[aIdx], t.airTime, 2, ' 秒');
    checkSet(where, row[0] + ' 能过的障碍', row[cIdx], t.clears);
    checked.push(where + ' / ' + row[0]);
  });
}

// ------------------------------------------------------------------
// 2) docs/GAMEPLAY.md 的障碍表
// ------------------------------------------------------------------

function checkGameplayObstacleTable(md, m) {
  const where = 'docs/GAMEPLAY.md 障碍表';
  const table = findTable(md, '碰撞高');
  if (!table) {
    problems.push(where + '：没找到表（表头里应该有「碰撞高」）');
    return;
  }
  const vIdx = table.header.indexOf('视觉高');
  const hIdx = table.header.indexOf('碰撞高');
  const wIdx = table.header.indexOf('半宽');
  if (vIdx < 0 || hIdx < 0 || wIdx < 0) {
    problems.push(where + '：表头缺「视觉高」/「碰撞高」/「半宽」列');
    return;
  }
  // 后面几列是「各档能不能过」，按表头里的档位名字对上
  const tierCols = [];
  for (let i = 0; i < table.header.length; i++) {
    const key = tierKey(table.header[i]);
    if (key && m.byKey[key]) tierCols.push({ idx: i, key: key });
  }
  if (!tierCols.length) {
    problems.push(where + '：表头里没有「轻点 / 短按 / 中按 / 满按」这些档位列');
    return;
  }

  table.rows.forEach(function (row) {
    const name = row[0];
    const o = m.obstacles.filter(function (x) { return x.name === name; })[0];
    if (!o) {
      problems.push(where + '：不认识这个障碍「' + name + '」');
      return;
    }
    checkNum(where, name + ' 的视觉高', row[vIdx], o.vh, 2, ' 米');
    checkNum(where, name + ' 的碰撞高', row[hIdx], o.h, 2, ' 米');
    checkNum(where, name + ' 的碰撞半宽', row[wIdx], o.hw, 2, ' 米');
    tierCols.forEach(function (c) {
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
// 3) docs/GAMEPLAY.md 的时机余量表
// ------------------------------------------------------------------

function checkGameplayMarginTable(md, m) {
  const where = 'docs/GAMEPLAY.md 时机余量表';
  const table = findTable(md, '时机余量');
  if (!table) {
    problems.push(where + '：没找到表（表头里应该有「时机余量」）');
    return;
  }
  const tierCols = [];
  for (let i = 0; i < table.header.length; i++) {
    const key = tierKey(table.header[i]);
    if (key && m.byKey[key]) tierCols.push({ idx: i, key: key });
  }
  if (!tierCols.length) {
    problems.push(where + '：表头里没有「轻点 / 短按 / 中按 / 满按」这些档位列');
    return;
  }
  table.rows.forEach(function (row) {
    const name = row[0];
    const o = m.obstacles.filter(function (x) { return x.name === name; })[0];
    if (!o) {
      problems.push(where + '：不认识这个障碍「' + name + '」');
      return;
    }
    tierCols.forEach(function (c) {
      const cell = row[c.idx];
      if (!o.clear[c.key]) {
        if (cell !== '-') {
          problems.push(where + '：' + name + ' 在「' + table.header[c.idx] +
            '」这一列实测跳不过，文档却写了「' + cell + '」');
        }
        return;
      }
      const doc = parseFloat(cell);
      const measured = Math.round(o.margin[c.key] * 1000);
      if (isNaN(doc) || Math.round(doc) !== measured) {
        problems.push(where + '：' + name + ' 在「' + table.header[c.idx] +
          '」这一列文档写「' + cell + '」毫秒，实测 ' + measured + ' 毫秒');
      }
    });
    checked.push(where + ' / ' + name);
  });
}

// ------------------------------------------------------------------
// 4) README.md 里那行跳高数字
// ------------------------------------------------------------------

function checkReadme(md, m) {
  const where = 'README.md 跳高';

  const line = md.split('\n').filter(function (l) {
    return l.indexOf('米') >= 0 && l.indexOf('跳') >= 0 && l.indexOf('实测') >= 0;
  })[0];
  if (!line) {
    problems.push(where + '：没找到那条写跳高数字的行');
    return;
  }

  const re = /(轻点|短按|中按|满按)[^米]*?([\d.]+)\s*米/g;
  let mm;
  let found = 0;
  while ((mm = re.exec(line))) {
    const key = tierKey(mm[1]);
    if (!key || !m.byKey[key]) continue;
    found++;
    checkNum(where, mm[1] + ' 的高度', mm[2], m.byKey[key].peak, 2, ' 米');
    checked.push(where + ' / ' + mm[1]);
  }
  if (!found) {
    problems.push(where + '：这一行里没解析出「轻点/短按/中按/满按」的高度数字');
  }
}

// ------------------------------------------------------------------
// 5) docs/GAMEPLAY.md 正文里的关键数字
// ------------------------------------------------------------------

function checkGameplayProse(md, m) {
  // 满按滞空
  const air = numberAfter(md, '满按滞空', 2, ' 秒');
  if (!air) {
    problems.push('docs/GAMEPLAY.md 滞空：没找到「满按滞空 … 秒」');
  } else {
    checkNum('docs/GAMEPLAY.md 滞空', '满按滞空', air.value, m.maxJump.airTime, 2, ' 秒');
    checked.push('docs/GAMEPLAY.md 滞空');
  }

  // 满按高度
  const peak = numberAfter(md, '满按高度', 2, ' 米');
  if (!peak) {
    problems.push('docs/GAMEPLAY.md 高度：没找到「满按高度 … 米」');
  } else {
    checkNum('docs/GAMEPLAY.md 高度', '满按高度', peak.value, m.maxJump.height, 2, ' 米');
    checked.push('docs/GAMEPLAY.md 高度');
  }

  // 最小障碍间隔
  const gap = numberAfter(md, '最小障碍间隔', 2, ' 秒');
  if (!gap) {
    problems.push('docs/GAMEPLAY.md 间隔：没找到「最小障碍间隔 … 秒」');
  } else {
    const cfg = require(path.join(ROOT, 'src', 'config'));
    checkNum('docs/GAMEPLAY.md 间隔', '最小障碍间隔', gap.value, cfg.difficulty.gapTimeMin, 2, ' 秒');
    checked.push('docs/GAMEPLAY.md 间隔');
  }

  // 穿过判定窗口需要的时间
  const pass = numberAfter(md, '穿过判定窗口需要', 3, ' 秒');
  if (!pass) {
    problems.push('docs/GAMEPLAY.md 判定窗口：没找到「穿过判定窗口需要 … 秒」');
  } else {
    checkNum('docs/GAMEPLAY.md 判定窗口', '穿过判定窗口需要', pass.value, m.passTime.worst, 3, ' 秒');
    checked.push('docs/GAMEPLAY.md 判定窗口');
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
  checkGameplayMarginTable(gameplay, m);
  checkGameplayProse(gameplay, m);
  checkReadme(readme, m);

  // 脚本自己的自查也跑一遍（实测值跟 config.js 的派生关系对不对得上）
  measure.selfCheck(m).forEach(function (p) {
    problems.push('measure.js 自查：' + p);
  });

  console.log('=== 文档数字校验（实测 vs 文档）===');
  console.log('满按跳跃高度 ' + m.maxJump.height.toFixed(2) + ' 米，滞空 ' +
    m.maxJump.airTime.toFixed(2) + ' 秒，能过：' +
    (m.jumpables.map(function (o) { return o.name; }).join('、') || '（无）'));

  if (problems.length) {
    console.error('\n发现 ' + problems.length + ' 处对不上：');
    problems.forEach(function (p) { console.error('  ! ' + p); });
    console.error('\n提示：改了物理参数后跑 `node tools/headless/measure.js`，' +
      '把输出的表格贴回 README.md 和 docs/GAMEPLAY.md。');
    process.exit(1);
  }

  console.log('校验了 ' + checked.length + ' 项：README 跳高数字、docs/GAMEPLAY.md 的' +
    '跳高表 / 障碍表 / 时机余量表、正文关键数字 —— 全部一致。');
}

if (require.main === module) main();

module.exports = { findTable: findTable, splitRow: splitRow };
