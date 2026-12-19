#!/usr/bin/env node
/**
 * 性能基线（计划 11·S1）：把卡顿点先量出来，改完好对比。
 *
 * 为什么能在 node 里跑：前端引擎是纯 TypeScript 无 DOM 依赖，这里用 vite 自带的
 * esbuild（项目已有依赖，不新增）把引擎临时打成 ESM 再 import，跑的就是软件里那套真函数。
 *
 * 两条硬要求：
 * ① 数据是**确定性**生成的（固定种子），任何人重跑量到的都是同一批数据，数字才可比；
 * ② 结果会算一份**黄金哈希**存进 perfBaseline.hash.json：以后若性能改造动到了判定数值
 *    （比如漏了一步四舍五入），哈希变红、脚本退出码 1——这是"口径一字不改"的机器看门狗。
 *
 * 用法：
 *   node scripts/perfBaseline.mjs          # 跑基线，首次运行记录黄金哈希
 *   node scripts/perfBaseline.mjs --repeat=11   # 指定重复次数（默认 5）
 */

import { build } from 'esbuild';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const tmpDir = join(appRoot, '.tmp-perf');
const hashFile = join(here, 'perfBaseline.hash.json');

const repeat = Number(process.argv.find((a) => a.startsWith('--repeat='))?.split('=')[1] ?? 5);

// ── 规模标尺（用户定的口径：上百孔、单孔数百回次）─────────────────────────
const RUNS_PER_HOLE = 1000; // 单孔回次上限量级
const SEGMENTS = 500; // 单孔分段上限量级
const HOLES = 200; // 项目孔数量级

// ── 确定性随机（LCG）：同一种子永远同一批数据 ─────────────────────────────
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 造一批回次输入（engine/segments 的 RockMassRunInput） */
function makeRuns(n, rng) {
  const runs = [];
  let depth = 0;
  for (let i = 0; i < n; i++) {
    const advance = 1 + Math.round(rng() * 30) / 10; // 1.0 ~ 4.0 m
    const totalPieces = 2 + Math.floor(rng() * 12);
    const broken = rng() < 0.06;
    const totalLengthCm = broken ? Math.round(advance * 100 * 0.4) : Math.round(advance * 100 * 0.92);
    const fragCount = rng() < 0.35 ? 1 + Math.floor(rng() * 6) : 0;
    // 每 4 个回次造一个「细密回次」：进尺 1.0m、段数 26 → 段间距 S≈3.8cm，
    // 落在 ≤10cm 档；再配上细碎屑（均值 <3.3cm），让碎屑分档分支真的被跑到——
    // 否则基线量不到这条最容易被改坏的判据路径。
    const dense = i % 4 === 3;
    const runAdvance = dense ? 1.0 : advance;
    const runPieces = dense ? 26 : totalPieces;
    const denseFine = Math.floor(i / 4) % 2 === 0; // 一半细碎屑、一半中等碎屑
    const runFragCount = dense ? 8 : fragCount;
    // 碎屑均值刻意横跨 3.3cm 阈值两侧：2.0cm（判 4 组）与 5.0cm（判 3 组），
    // 这样谁改了阈值口径或漏了这步分档，黄金哈希立刻变红。
    const runFragLength = dense ? (denseFine ? 16 : 40) : Math.round(rng() * 40);
    runs.push({
      key: i + 1,
      depthStart: Number(depth.toFixed(2)),
      depthEnd: Number((depth + runAdvance).toFixed(2)),
      totalPieces: broken ? 0 : runPieces,
      totalLengthCm: dense ? Math.round(runAdvance * 100 * 0.92) : totalLengthCm,
      fragCount: runFragCount,
      fragLengthCm: runFragCount > 0 ? runFragLength : 0,
      broken,
      rockTypeKey: 1 + (Math.floor(i / 40) % 2),
    });
    depth += runAdvance;
  }
  return runs;
}

/** 造一份「岩心记录」工作簿字节，走真实导入解析路径 */
async function makeWorkbookBytes(runs, holeNo) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('岩心记录');
  ws.getCell(1, 1).value = '钻孔编号';
  ws.getCell(1, 2).value = holeNo;
  const header = [
    '回次号',
    '回次进尺(m)',
    'RQD(%)',
    '岩质',
    '岩体结构类型',
    '坚硬程度',
    ...Array.from({ length: 10 }, (_, i) => `岩心段${i + 1}`),
  ];
  header.forEach((h, ci) => {
    ws.getCell(2, ci + 1).value = h;
  });
  ws.getCell(3, 1).value = '（提示行）';

  let r = 4;
  for (const run of runs) {
    ws.getCell(r, 1).value = run.key;
    ws.getCell(r, 2).value = Number((run.depthEnd - run.depthStart).toFixed(2));
    const budget = Number((run.depthEnd - run.depthStart).toFixed(2));
    const pieces = Math.min(8, Math.max(1, run.totalPieces || 3));
    const each = Number((budget / pieces).toFixed(2));
    for (let p = 0; p < pieces; p++) ws.getCell(r, 7 + p).value = each;
    r++;
  }
  const buf = await wb.xlsx.writeBuffer();
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

/** 造 run_stats 原始行（模拟数据库返回），量 JS 侧映射与 pieces JSON 解析成本 */
function makeRunStatRows(n, rng) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const pieces = Array.from({ length: 6 }, () => Math.round(rng() * 800));
    rows.push({
      id: i + 1,
      batch_id: 1,
      run_no: i + 1,
      part_index: 1,
      part_total: 1,
      depth_start: i * 2,
      depth_end: i * 2 + 2,
      run_length_m: 2,
      run_total_length_m: 2,
      frag_count: 2,
      frag_length_cm: 12,
      pieces: JSON.stringify(pieces),
      total_pieces: 6,
      joint_count: 5,
      rqd: 62.5,
      avg_spacing_cm: 33.3,
      recovery: 91.5,
      broken: 0,
    });
  }
  return rows;
}

function digestOf(obj) {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

async function loadEngine() {
  mkdirSync(tmpDir, { recursive: true });
  const out = join(tmpDir, 'engine.bundle.mjs');
  await build({
    stdin: {
      contents: [
        "export { previewWorkbook } from './engine/excelImport';",
        "export { buildRockSegments, buildOnePerRun } from './engine/segments';",
        "export { classifySegments } from './engine/classify';",
        "export { judgeIntegrity } from './engine/integrity';",
        "export { defaultConfig } from './engine/config';",
        "export * as E from './engine/enums';",
      ].join('\n'),
      resolveDir: join(appRoot, 'src'),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: out,
    absWorkingDir: appRoot,
    // exceljs 已经是运行时依赖，交给 node 解析，别打进包里（否则构建巨慢）
    external: ['exceljs'],
    logLevel: 'warning',
  });
  // Windows 下动态 import 必须是 file:// URL，直接给绝对路径会被当成协议 c:
  return import(pathToFileURL(out).href);
}

async function time(label, fn, sink) {
  const samples = [];
  for (let i = 0; i < repeat + 1; i++) {
    // 第一轮当预热
    const t0 = performance.now();
    const result = await fn();
    const dt = performance.now() - t0;
    if (i > 0) samples.push(dt);
    if (i === repeat) sink(result);
  }
  const ms = median(samples);
  console.log(`  ${label.padEnd(34, ' ')} ${ms.toFixed(2).padStart(9)} ms`);
  return ms;
}

// ── 主流程 ────────────────────────────────────────────────────────────────
const rng = makeRng(20261214);
const engine = await loadEngine();
const config = engine.defaultConfig();
const { rockSegmentMinThicknessM, rockSegmentSpacingToleranceRatio } = config.thresholds;

console.log(
  `性能基线 · 规模 ${HOLES} 孔 / 单孔 ${RUNS_PER_HOLE} 回次 / 单孔 ${SEGMENTS} 段 · 重复 ${repeat} 次取中位数`,
);
console.log(`引擎配置：最小段厚 ${rockSegmentMinThicknessM}m、间距容差 ${rockSegmentSpacingToleranceRatio}`);
console.log('');

const runs = makeRuns(RUNS_PER_HOLE, rng);
const workbookBytes = await makeWorkbookBytes(runs, 'ZK1');

let importResult = null;
await time(
  '导入端到端 previewWorkbook',
  async () => {
    return engine.previewWorkbook(workbookBytes, config);
  },
  (r) => {
    importResult = r;
  },
);

let segs = null;
await time(
  '归并 buildRockSegments',
  () => {
    return engine.buildRockSegments(runs, rockSegmentMinThicknessM, rockSegmentSpacingToleranceRatio);
  },
  (r) => {
    segs = r;
  },
);

// 判级一律照软件里的真实口径（excelImport 归并后那段）：
// 破碎段直接判破碎；否则用 seg.spacingCm + seg.fragMeanSizeCm + 阈值 fineFragMeanCm。
// 基线如果自创一套调用方式，量到的就不是软件会做的事。
function levelOf(seg) {
  return seg.hasBroken
    ? engine.E.IntegrityLevel.Broken
    : engine.judgeIntegrity(
        seg.spacingCm,
        config.integrityLevelCriteria,
        seg.fragMeanSizeCm,
        config.thresholds.fragMeanSizeThresholdCm,
      );
}

let integrityHist = null;
await time(
  '判级 judgeIntegrity × 段数（同软件口径）',
  () => {
    const hist = new Map();
    for (const s of segs) {
      const level = levelOf(s);
      hist.set(level, (hist.get(level) ?? 0) + 1);
    }
    return hist;
  },
  (r) => {
    integrityHist = r;
  },
);

let classSummary = null;
await time(
  '分类 classifySegments（全量重算）',
  () => {
    const classifiable = segs.map((s, i) => ({ depthStart: s.depthStart, depthEnd: s.depthEnd, runs: [{ key: i }] }));
    // 与上面同一条 levelOf：分段页/重算拿到的完整性，就是这里喂给分类的完整性
    const levels = new Map();
    segs.forEach((s, i) => levels.set(i, levelOf(s)));
    const f02Of = (seg) => ({
      rockType: seg.runs[0].key % 3 === 0 ? engine.E.RockType.SoftRock : engine.E.RockType.HardRock,
      structureType: engine.E.RockStructureType.ThickLayered,
      hardnessLevel: engine.E.RockHardnessLevel.StrongRock,
      homogeneity: engine.E.RockHomogeneity.HomogeneousNoWeakLayer,
      groundwater: engine.E.GroundwaterCondition.Dry,
      caveAxisAngleLessThan30: false,
    });
    return engine.classifySegments(classifiable, levels, f02Of);
  },
  (r) => {
    classSummary = r;
  },
);

let parsedRows = null;
await time(
  '数据层 JS 侧：1000 行映射 + pieces 解析',
  () => {
    const rows = makeRunStatRows(RUNS_PER_HOLE, makeRng(7));
    return rows.map((r) => ({ ...r, pieceList: JSON.parse(r.pieces) }));
  },
  (r) => {
    parsedRows = r;
  },
);

// 三维：每段一个网格 vs 每孔一个网格的**对象数量**对照（真实帧率要手测，见文档）
await time(
  '三维对象规模：每段一个网格',
  () => {
    let count = 0;
    for (let h = 0; h < HOLES; h++) count += segs.length; // 段网格数 = 孔数 × 段数
    return count;
  },
  (r) => {
    console.log(`    → 场景网格对象 ${r.toLocaleString('en-US')} 个（每孔一个网格后应为 ${HOLES} 个）`);
  },
);

// ── 黄金哈希：判定结果一改就红 ────────────────────────────────────────────
const golden = {
  importRows: importResult.rows.length,
  importSegments: importResult.segments.length,
  importBlocked: importResult.rows.filter((r) => r.status === 'blocked').length,
  mergeSegments: segs.length,
  integrity: [...integrityHist.entries()].sort((a, b) => a[0] - b[0]),
  rockClasses: [
    ...classSummary.classifications
      .reduce((m, c) => {
        const k = c.result.success ? c.result.rockClass : -1;
        return m.set(k, (m.get(k) ?? 0) + 1);
      }, new Map())
      .entries(),
  ].sort((a, b) => a[0] - b[0]),
  runRowsParsed: parsedRows.length,
  firstRunPieces: parsedRows[0].pieceList,
  segSample: segs
    .slice(0, 8)
    .map((s) => [s.depthStart, s.depthEnd, s.totalPieces, s.spacingCm, s.fragMeanSizeCm, levelOf(s)]),
};
const hash = digestOf(golden);

if (existsSync(hashFile)) {
  const prev = JSON.parse(readFileSync(hashFile, 'utf8'));
  if (prev.hash !== hash) {
    console.error(`\n✗ 判定结果与基线不一致：期望 ${prev.hash}，实得 ${hash}`);
    console.error('  性能改造不允许改变任何判定数值——请回滚数值相关改动。');
    rmSync(tmpDir, { recursive: true, force: true });
    process.exit(1);
  }
  console.log(`\n✓ 黄金哈希一致（${hash}）：判定数值与基线完全相同`);
} else {
  writeFileSync(hashFile, JSON.stringify({ hash, golden, scale: { HOLES, RUNS_PER_HOLE, SEGMENTS } }, null, 2), 'utf8');
  console.log(`\n首次运行：黄金哈希已记录（${hash}）→ scripts/perfBaseline.hash.json`);
}

rmSync(tmpDir, { recursive: true, force: true });
