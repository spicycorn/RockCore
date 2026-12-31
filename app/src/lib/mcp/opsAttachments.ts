/**
 * 附件与批量挂接（照片只做留档，不与数据行绑定）。
 * 每条 `run()` 只调界面已经在用的同一个 store action 或 lib 函数，不复制业务逻辑。
 */
import { useApp } from '../../store/app';
import { isTauri, listFilesInDir, readFileBytes, writeFileBytes } from '../tauri';
import { matchHoleByFileName } from '../../engine/attachmentMatch';
import { addAttachments, deleteAttachment, getAttachment, listAttachments } from '../../db/repos';
import { ATTACH_WRITE_BATCH, attachmentMime, readAttachment } from '../attachments';
import { int, num, obj, str } from './support';
import type { ControlOp } from './types';

/** 字节 → base64（分块处理，避免大文件一次性转换把栈与内存撑爆） */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(out);
}

/** base64 → 字节 */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 按扩展名给 MIME；认不出来就标成 octet-stream，不编造类型 */
export function guessMime(path: string): string {
  const ext = (path.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    pdf: 'application/pdf',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xls: 'application/vnd.ms-excel',
    csv: 'text/csv',
    txt: 'text/plain',
    md: 'text/markdown',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    dwg: 'application/acad',
  };
  return map[ext] ?? 'application/octet-stream';
}

/** 附件相关工具的共同前置：库必须就绪，且必须有目标钻孔 */
export function attachmentTarget(boreholeId?: unknown): {
  db: NonNullable<ReturnType<typeof useApp.getState>['db']>;
  holeId: number;
} {
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  const holeId = boreholeId == null ? s.boreholeId : Number(boreholeId);
  if (holeId == null || Number.isNaN(holeId)) {
    throw new Error('必须指定 boreholeId，或先在界面上用 borehole_select 选一个孔');
  }
  return { db: s.db, holeId };
}

/** 批量挂接的单文件大小上限（MB）：与界面上「批量挂接附件」的默认值同一个数 */
export const BATCH_ATTACH_MAX_MB = 30;

/**
 * 批量挂接的扫描与匹配：复用界面的**同一批真源**——
 * 目录扫描用 `list_files_in_dir`，孔号匹配用 `engine/attachmentMatch.matchHoleByFileName`，
 * 读取与分批写库用 `lib/attachments`。MCP 这边不另写一份匹配规则，避免"界面上匹配、MCP 里另一套"。
 */
export async function scanAttachRows(dir: string, depth: number, maxFiles: number) {
  if (!isTauri()) throw new Error('扫描目录要桌面版：浏览器开发模式访问不了本机文件系统');
  const s = useApp.getState();
  if (s.db == null) throw new Error('数据库尚未就绪');
  if (s.boreholes.length === 0) throw new Error('当前项目还没有钻孔，先建孔再挂附件');
  const numbers = s.boreholes.map((b) => b.number);
  const listing = await listFilesInDir(dir, depth, maxFiles);
  const rows = listing.files.map((f) => ({
    path: f.path,
    fileName: f.name,
    sizeBytes: f.size,
    mtimeMs: f.mtime_ms,
    matched: matchHoleByFileName(f.name, numbers),
  }));
  return { db: s.db, rows, numbers };
}

/** 批量挂接的目录快照指纹：路径+大小+修改时间；预览与提交各算一次并比对，防中途目录变过 */
export async function attachSnapshotDigest(
  rows: ReadonlyArray<{ path: string; sizeBytes: number; mtimeMs: number }>,
): Promise<string> {
  const joined = rows
    .map((r) => `${r.path}\u0000${r.sizeBytes}\u0000${r.mtimeMs}`)
    .sort()
    .join('\n');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(joined));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const ATTACHMENT_OPS: ControlOp[] = [
  {
    name: 'attachment_list',
    description:
      '列出某个钻孔的附件（只给元信息：id、文件名、类型、大小、上传时间——不把二进制塞进对话）。说法：「ZK3 有哪些照片和 PDF」',
    inputSchema: obj({ boreholeId: int('钻孔 id；省略＝当前钻孔') }),
    requiredMode: 'read',
    run: async ({ boreholeId }: { boreholeId?: number }) => {
      const { db, holeId } = attachmentTarget(boreholeId);
      const rows = await listAttachments(db, holeId);
      return { boreholeId: holeId, count: rows.length, attachments: rows };
    },
  },

  {
    name: 'attachment_read',
    description:
      '把一个附件写到指定路径（落盘给人看或用其它工具打开）。不把二进制回给调用方，避免上下文被图片/文档撑爆。说法：「把那张岩心照片导出来看看」',
    inputSchema: obj({ attachmentId: int('附件 id（用 attachment_list 查）'), destPath: str('目标文件绝对路径') }, [
      'attachmentId',
      'destPath',
    ]),
    requiredMode: 'read',
    run: async ({ attachmentId, destPath }: { attachmentId: number; destPath: string }) => {
      const s = useApp.getState();
      if (s.db == null) throw new Error('数据库尚未就绪');
      const full = await getAttachment(s.db, Number(attachmentId));
      if (full == null) throw new Error(`找不到附件 id=${attachmentId}（先用 attachment_list 确认）`);
      const bytes = base64ToBytes(full.data_b64);
      await writeFileBytes(String(destPath), bytes);
      return { path: String(destPath), bytes: bytes.byteLength, fileName: full.file_name };
    },
  },

  {
    name: 'attachment_add',
    description:
      '把一个本机文件作为附件挂到指定钻孔（整批一个事务：要么全成要么全不入库）。需 data 档 + 已成功备份。说法：「把这份编录 PDF 挂到 ZK3 上」',
    inputSchema: obj(
      {
        filePath: str('本机文件绝对路径'),
        boreholeId: int('钻孔 id；省略＝当前钻孔'),
        fileName: str('入库显示名；省略＝用文件名'),
      },
      ['filePath'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ filePath, boreholeId, fileName }: { filePath: string; boreholeId?: number; fileName?: string }) => {
      if (!isTauri()) throw new Error('读本机文件要桌面版：浏览器开发模式访问不了文件系统');
      const { db, holeId } = attachmentTarget(boreholeId);
      const src = String(filePath);
      const buf = await readFileBytes(src);
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength === 0) throw new Error('文件是空的，不入库（避免留一个打不开的附件）');
      const name = fileName == null ? src.split(/[\\/]/).pop() || src : String(fileName);
      await addAttachments(db, holeId, [
        { fileName: name, mime: guessMime(name), sizeBytes: bytes.byteLength, dataB64: bytesToBase64(bytes) },
      ]);
      return { boreholeId: holeId, fileName: name, bytes: bytes.byteLength };
    },
  },

  {
    name: 'attachment_remove',
    description:
      '删除一个附件（只删库里这一条附件记录，不动钻孔、回次与分段）。高危：必须回传与库里一致的文件名 expectFileName 做二次核对。需 data 档 + 已成功备份。说法：「那张糊掉的照片删掉」',
    inputSchema: obj({ attachmentId: int('附件 id'), expectFileName: str('与库里完全一致的文件名（防误删）') }, [
      'attachmentId',
      'expectFileName',
    ]),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({ attachmentId, expectFileName }: { attachmentId: number; expectFileName: string }) => {
      const s = useApp.getState();
      if (s.db == null) throw new Error('数据库尚未就绪');
      const id = Number(attachmentId);
      const full = await getAttachment(s.db, id);
      if (full == null) throw new Error(`找不到附件 id=${id}（可能已删除），请先 attachment_list 再试`);
      if (String(expectFileName) !== full.file_name) {
        throw new Error(
          `文件名核对不一致，已中止：你要删「${expectFileName}」，但 id=${id} 在库里是「${full.file_name}」`,
        );
      }
      await deleteAttachment(s.db, id);
      return { deleted: 'attachment', id, fileName: full.file_name };
    },
  },

  {
    name: 'batch_attach_preview',
    description:
      '扫一个目录，按文件名里的孔号**预览**批量挂接结果（匹配到哪个孔、哪些没匹配、各多大），**一个字节都不写**。' +
      '先预览再提交，避免把上千个文件挂错孔。返回的 snapshotDigest 要在 batch_attach_commit 原样带回：' +
      '提交时目录有任何增删改会被拒绝。说法：「这个目录里的照片能对上哪些孔」',
    inputSchema: obj(
      {
        dir: str('目录绝对路径'),
        depth: num('递归深度，默认 3'),
        maxFiles: num('最多扫描文件数，默认 5000'),
        maxMb: num(`单文件大小上限 MB，默认 ${BATCH_ATTACH_MAX_MB}（只影响 willAttach 计数）`),
      },
      ['dir'],
    ),
    requiredMode: 'read',
    run: async ({
      dir,
      depth,
      maxFiles,
      maxMb,
    }: {
      dir: string;
      depth?: number;
      maxFiles?: number;
      maxMb?: number;
    }) => {
      const { rows } = await scanAttachRows(
        String(dir),
        Math.round(Number(depth) || 3),
        Math.round(Number(maxFiles) || 5000),
      );
      const matched = rows.filter((r) => r.matched != null);
      const maxBytes = (Number(maxMb) || BATCH_ATTACH_MAX_MB) * 1024 * 1024;
      const typed = matched.filter((r) => attachmentMime(r.fileName) != null);
      return {
        dir: String(dir),
        total: rows.length,
        matched: matched.length,
        unmatched: rows.length - matched.length,
        willAttach: typed.filter((r) => r.sizeBytes <= maxBytes).length,
        unsupportedType: matched.length - typed.length,
        overSizeLimit: typed.length - typed.filter((r) => r.sizeBytes <= maxBytes).length,
        snapshotDigest: await attachSnapshotDigest(rows),
        byHole: matched.reduce<Record<string, number>>((acc, r) => {
          acc[String(r.matched)] = (acc[String(r.matched)] ?? 0) + 1;
          return acc;
        }, {}),
        // 未匹配的名单只给前 50 条，避免把整个目录塞进对话
        unmatchedSample: rows
          .filter((r) => r.matched == null)
          .slice(0, 50)
          .map((r) => r.fileName),
      };
    },
  },

  {
    name: 'batch_attach_commit',
    description:
      '按文件名里的孔号把一批文件**实际挂接**到对应钻孔（与界面「批量挂接」同一匹配器、同一读取校验、同一分批写库）。' +
      '只挂能匹配上孔的文件，匹配不上的**一律跳过并回报名单**，绝不猜孔。' +
      '**务必带回 batch_attach_preview 的 snapshotDigest**：预览之后目录有任何增删改会整批拒绝，防止挂到一半文件已换。' +
      '需 data 档 + 已成功备份。说法：「把这个目录的岩心照片按孔号自动挂上去」',
    inputSchema: obj(
      {
        dir: str('目录绝对路径'),
        depth: num('递归深度，默认 3'),
        maxFiles: num('最多扫描文件数，默认 5000'),
        maxMb: num(`单文件大小上限 MB，默认 ${BATCH_ATTACH_MAX_MB}（与界面默认一致）`),
        snapshotDigest: str('batch_attach_preview 返回的 snapshotDigest，原样带回'),
      },
      ['dir'],
    ),
    requiredMode: 'data',
    requiresBackup: true,
    run: async ({
      dir,
      depth,
      maxFiles,
      maxMb,
      snapshotDigest,
    }: {
      dir: string;
      depth?: number;
      maxFiles?: number;
      maxMb?: number;
      snapshotDigest?: string;
    }) => {
      const { db, rows } = await scanAttachRows(
        String(dir),
        Math.round(Number(depth) || 3),
        Math.round(Number(maxFiles) || 5000),
      );
      let staleWarning: string | undefined;
      if (snapshotDigest != null) {
        const nowDigest = await attachSnapshotDigest(rows);
        if (nowDigest !== String(snapshotDigest)) {
          throw new Error(
            `预览之后目录有变化（文件增删、改名或内容改动），已中止挂接：请重新 batch_attach_preview，用新 snapshotDigest 再提交。当前扫到 ${rows.length} 个文件`,
          );
        }
      } else {
        staleWarning = '未带 snapshotDigest：跳过了「预览后目录未变」校验，建议先 preview 再原样带回提交';
      }
      const s = useApp.getState();
      const maxBytes = (Number(maxMb) || BATCH_ATTACH_MAX_MB) * 1024 * 1024;
      const matched = rows.filter((r) => r.matched != null);
      const skipped = rows.filter((r) => r.matched == null).map((r) => r.fileName);
      const failed: Array<{ fileName: string; reason: string }> = [];
      let attached = 0;
      for (const holeNumber of [...new Set(matched.map((r) => String(r.matched)))]) {
        const hole = s.boreholes.find((b) => b.number === holeNumber);
        if (hole == null) {
          for (const r of matched.filter((x) => String(x.matched) === holeNumber)) {
            failed.push({ fileName: r.fileName, reason: `项目里找不到钻孔 ${holeNumber}` });
          }
          continue;
        }
        const items: Array<{ fileName: string; mime: string; sizeBytes: number; dataB64: string }> = [];
        for (const r of matched.filter((x) => String(x.matched) === holeNumber)) {
          const out = await readAttachment(r.path, maxBytes);
          if (!out.ok) {
            failed.push({ fileName: r.fileName, reason: out.reason });
            continue;
          }
          items.push(out.item);
          if (items.length >= ATTACH_WRITE_BATCH) {
            await addAttachments(db, hole.id, items.splice(0, items.length));
            attached += ATTACH_WRITE_BATCH;
          }
        }
        if (items.length > 0) {
          await addAttachments(db, hole.id, items);
          attached += items.length;
        }
      }
      // 附件列表由附件面板自己按当前孔重新取；这里不越权去刷别人的本地状态
      return {
        dir: String(dir),
        attached,
        failedCount: failed.length,
        failedSample: failed.slice(0, 50),
        skippedUnmatched: skipped.length,
        skippedSample: skipped.slice(0, 50),
        warning: staleWarning,
      };
    },
  },
];
