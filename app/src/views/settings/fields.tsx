// 设置页的两个通用输入件：文本与数值（带单位、下限与说明气泡）。

import { useEffect, useState } from 'react';
import { Field, TextInput } from '../../components/ui';

/** 文本阈值输入：与 NumField 同一条约定——失焦或回车才落库，不每敲一个字写一次库 */
export function TextField({
  label,
  hint,
  value,
  onCommit,
  type,
}: {
  label: string;
  hint: string;
  value: string;
  onCommit: (raw: string) => void;
  type?: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => {
    setV(value);
  }, [value]);
  return (
    <Field label={label} hint={hint}>
      <TextInput
        type={type}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => onCommit(v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit(v);
        }}
      />
    </Field>
  );
}

/** 数字阈值输入：失焦或回车才落库（每敲一个字符写一次库既吵又没必要） */
export function NumField({
  label,
  hint,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max?: number;
  step?: number;
  onCommit: (raw: string) => void;
}) {
  const [v, setV] = useState(String(value));
  useEffect(() => {
    setV(String(value));
  }, [value]);
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        min={min}
        max={max}
        step={step ?? 1}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => onCommit(v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit(v);
        }}
        className="h-7 w-24 rounded border border-line bg-white px-1.5 text-[0.8125rem] text-slate-700"
      />
    </Field>
  );
}
