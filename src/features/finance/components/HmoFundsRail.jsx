import React from 'react';
import { describeRailStatus } from '@/features/finance/lib/hmo-pipeline-view.js';

const SEGMENT = {
  done: 'bg-emerald-500',
  current: 'bg-indigo-500',
  todo: 'bg-slate-200',
};

const STATUS_TEXT = {
  action: 'text-slate-700',
  waiting: 'text-slate-500',
  done: 'text-emerald-700',
};

/**
 * The funds of the month (stage 7 S7): each with its four-step progress and what comes next,
 * ordered by what needs the office first. A fund that is done is greyed.
 */
export default function HmoFundsRail({ funds = [], withoutLessons = [], selectedId, onSelect, monthLabel, loading, children }) {
  return (
    <aside className="flex w-full shrink-0 flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-3 lg:w-[270px]" aria-label="גורמים מממנים">
      <div className="px-1 text-xs font-semibold text-slate-500">{`גורמים מממנים · ${monthLabel}`}</div>

      {funds.length === 0 && !loading && (
        <div className="px-1 py-3 text-sm text-slate-500">אין שיעורים של גורמים מממנים בחודש הזה.</div>
      )}

      {funds.map((fund) => {
        const status = describeRailStatus(fund);
        const selected = fund.provider.id === selectedId;
        const done = status.tone === 'done';
        return (
          <button
            key={fund.provider.id}
            type="button"
            onClick={() => onSelect(fund.provider.id)}
            aria-current={selected ? 'true' : undefined}
            data-testid={`hmo-fund-${fund.provider.id}`}
            className={`flex flex-col gap-1.5 rounded-xl px-3 py-2 text-start transition-colors ${
              selected ? 'bg-indigo-50 ring-2 ring-indigo-500' : 'hover:bg-slate-50'
            } ${done && !selected ? 'opacity-60' : ''}`}
          >
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold text-slate-900">{fund.provider.name}</span>
              <span className="text-xs text-slate-500">{fund.lesson_count === 1 ? 'שיעור אחד' : `${fund.lesson_count} שיעורים`}</span>
            </div>
            <div className="grid grid-cols-4 gap-1" aria-hidden="true">
              {fund.progress.steps.map((step) => (
                <span key={step.key} className={`h-1.5 rounded-full ${SEGMENT[step.status]}`} />
              ))}
            </div>
            <div className={`text-xs ${STATUS_TEXT[status.tone] || 'text-slate-500'}`}>{status.text}</div>
          </button>
        );
      })}

      {withoutLessons.length > 0 && (
        <div className="px-1 pt-1 text-xs text-slate-400">
          {`ללא שיעורים החודש: ${withoutLessons.map((provider) => provider.name).join(', ')}`}
        </div>
      )}

      {children}
    </aside>
  );
}
