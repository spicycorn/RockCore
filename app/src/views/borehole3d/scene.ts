// 三维场景的底座：场景尺寸与缺口色常量、单孔模型形状、资源释放与悬停提示文本。

import * as THREE from 'three';
import { type BoreholeRow, type SegmentRow } from '../../db';
import { finalIntegrityLevel } from '../../engine/segmentFacts';
import { integrityLevelLabel, RockClass, rockClassText } from '../../engine/enums';

export const GAP_COLOR = '#9ca3af';

export const SCENE_SIZE = 200;

export interface Band {
  d0: number;
  d1: number;
  color: string;
  gap: boolean;
  seg: SegmentRow | null;
}

export interface HoleModel {
  b: BoreholeRow;
  zenith: number;
  azimuth: number;
  total: number;
  bands: Band[];
  /** 场景坐标（已中心化缩放） */
  collar: THREE.Vector3;
  /** 场景单位 / 米 */
  scale: number;
}

/** 递归释放几何体/材质/精灵纹理（重建与卸载时防泄漏） */
export function disposeObject(root: THREE.Object3D): void {
  root.traverse((x) => {
    const m = x as THREE.Mesh;
    // 共享的几何体/材质不能随单个孔的销毁一起释放，否则下一个孔就没材质了
    if (m.geometry != null && m.geometry.userData.shared !== true) m.geometry.dispose();
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    for (const mm of Array.isArray(mat) ? mat : mat != null ? [mat] : []) {
      (mm as THREE.SpriteMaterial).map?.dispose?.();
      if (mm.userData.shared !== true) mm.dispose();
    }
  });
}

export function bandTooltip(h: BoreholeRow, band: Band): string[] {
  const s = band.seg;
  if (s == null) {
    return [`${h.number}　${band.d0.toFixed(1)} – ${band.d1.toFixed(1)} m`, '未记录段（无回次数据）'];
  }
  const cls = s.rock_class == null ? '未分类' : rockClassText(s.rock_class as RockClass);
  return [
    `${h.number}　段 ${s.seq}　${s.depth_start.toFixed(1)} – ${s.depth_end.toFixed(1)} m`,
    `RQD=${s.rqd.toFixed(1)}%　完整性：${integrityLevelLabel[finalIntegrityLevel(s)]}`,
    `围岩类别：${cls}`,
  ];
}
