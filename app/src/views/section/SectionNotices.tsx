// 铺剖面时的三类提示：发现什么就说什么，不替用户补数据，也不静默少画。
import { Banner } from '../../components/ui';
import type { SectionModel } from '../../engine/sectionModel';

interface SectionNoticesProps {
  model: SectionModel;
}

export function SectionNotices({ model }: SectionNoticesProps) {
  return (
    <>
      {model.warnings.length > 0 && (
        <Banner tone="warn" title="铺剖面时发现这些">
          <ul className="list-disc pl-4 leading-6">
            {model.warnings.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </Banner>
      )}
      {model.boundaryErrors.length > 0 && (
        <Banner tone="warn" title="界线数据读不出来（不会替你补点，也不会静默少画）">
          <ul className="list-disc pl-4 leading-6">
            {model.boundaryErrors.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </Banner>
      )}
      {model.excluded.length > 0 && (
        <Banner tone="info" title={`没进剖面的孔（${model.excluded.length} 个）`}>
          <ul className="list-disc pl-4 leading-6">
            {model.excluded.map((e) => (
              <li key={e.id}>
                {e.number}：{e.reason}
              </li>
            ))}
          </ul>
        </Banner>
      )}
    </>
  );
}
