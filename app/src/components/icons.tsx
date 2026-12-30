/**
 * 线描图标（计划 12·S3）：14px 网格、stroke 走 currentColor，跟随文字颜色与字号档位。
 * 不引图标库——桌面离线软件，多一个依赖就多一分体积与风险。
 */

import type { ReactNode } from 'react';

export type IconName =
  | 'import'
  | 'runs'
  | 'segments'
  | 'model3d'
  | 'chart'
  | 'stats'
  | 'report'
  | 'section'
  | 'settings'
  | 'manual'
  | 'project'
  | 'borehole'
  | 'folder'
  | 'file'
  | 'photo'
  | 'ok'
  | 'warn'
  | 'block'
  | 'idle'
  | 'chevronLeft'
  | 'chevronRight'
  | 'save'
  | 'cancel'
  | 'refresh'
  | 'download'
  | 'search';

/** 图标 → 路径内容（<path>/<circle> 等）；<Icon name> 与导航元数据都从这里取，键必须齐全 */
const PATHS: Record<IconName, ReactNode> = {
  import: <path d="M3 9h8m0 0-3-3m3 3-3 3M13 4h6v16h-6" />,
  runs: <path d="M3 5h18M3 10h18M3 15h11M3 19h11" />,
  segments: <path d="M4 4h16v4H4zM4 10h16v4H4zM4 16h16v4H4z" />,
  model3d: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 3v18M4 7.5l8 4.5 8-4.5" />,
  chart: <path d="M4 3v18M4 21h16M7 4h6v4H7zM7 9h6v5H7zM7 15h6v4H7z" />,
  report: <path d="M5 3h14v18H5zM5 8h14M5 12h14M5 16h14M9 8v13" />,
  section: <path d="M3 5h18M6 5v14M12 5v14M18 5v14M6 9h2M12 13h2M18 8h2" />,
  stats: <path d="M4 20V10M9 20V4M14 20v-7M19 20v-4M2 20h20" />,
  settings: (
    <path d="M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
  ),
  manual: (
    <path d="M12 5.5A3.5 3.5 0 008.5 2H3v17h5.5A3.5 3.5 0 0112 21.5 3.5 3.5 0 0115.5 19H21V2h-5.5A3.5 3.5 0 0012 5.5zM12 5.5V21" />
  ),
  project: <path d="M3 6h6l2 2h10v11H3z" />,
  borehole: <path d="M12 3v14M8 17h8M12 21h.01M9 6h6M9 10h6" />,
  folder: <path d="M3 6h5l2 2h11v11H3z" />,
  file: <path d="M6 3h8l4 4v14H6zM14 3v4h4" />,
  photo: <path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6" />,
  ok: <path d="M4 12.5l5 5L20 6.5" />,
  warn: <path d="M12 3l10 18H2zM12 9v6M12 18h.01" />,
  block: <path d="M12 3a9 9 0 100 18 9 9 0 000-18zM7 12h10" />,
  idle: <path d="M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l3 2" />,
  chevronLeft: <path d="M14 6l-6 6 6 6" />,
  chevronRight: <path d="M10 6l6 6-6 6" />,
  save: <path d="M5 3h11l3 3v15H5zM9 3v6h7M8 14h8v7H8z" />,
  cancel: <path d="M6 6l12 12M18 6L6 18" />,
  refresh: <path d="M4 12a8 8 0 0114-5M20 12a8 8 0 01-14 5M18 3v4h-4M6 21v-4h4" />,
  download: <path d="M12 3v11m0 0-4-4m4 4 4-4M4 19h16" />,
  search: <path d="M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5" />,
};

export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function hasIcon(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(PATHS, name);
}

/** 尺寸跟随字号档位：用 em 而不是 px，字号调大图标一起长，不会出现"字大图小看不清" */
export function Icon({ name, className = '', title }: { name: IconName; className?: string; title?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={title == null}
      focusable="false"
    >
      <title>{title}</title>
      {PATHS[name]}
    </svg>
  );
}
