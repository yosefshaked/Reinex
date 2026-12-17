import React, { useEffect, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.jsx';
import {
  checkProgress,
  describeOpenFund,
  describeOpenMonth,
  describeProgress,
  summarizeOpenFund,
} from '@/features/finance/lib/hmo-open-months.js';

// A check that ends sooner shows its result with no loading state at all, so nothing flashes.
const REVEAL_DELAY_MS = 500;

function SkeletonRow() {
  return (
    <div className="space-y-1.5 px-3 py-2" aria-hidden="true">
      <div className="h-3 w-24 animate-pulse rounded bg-slate-200" />
      <div className="h-2.5 w-40 animate-pulse rounded bg-slate-100" />
    </div>
  );
}

function FundRow({ fund, summary, onPickMonth }) {
  const [open, setOpen] = useState(false);
  const text = describeOpenFund(summary);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-start text-xs text-slate-700 ${
            text.overdue ? 'bg-red-50' : 'bg-amber-50'
          } ${open ? 'ring-2 ring-indigo-600' : 'hover:brightness-95'}`}
          data-testid={`hmo-open-fund-${fund.provider.id}`}
        >
          <span className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-900">{fund.provider.name}</span>
            <span className="flex-1" />
            {text.missing && <span className={`whitespace-nowrap font-semibold ${text.overdue ? 'text-red-700' : 'text-amber-800'}`}>{text.missing}</span>}
          </span>
          <span className="flex text-slate-500">
            <span>{text.months}</span>
            <span className="flex-1" />
            {text.oldest && <span>{text.oldest}</span>}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="left" className="flex w-80 flex-col gap-2 rounded-2xl p-3" dir="rtl">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-bold text-slate-900">{`${fund.provider.name} · חודשים פתוחים`}</span>
          <span className="flex-1" />
          <button type="button" onClick={() => setOpen(false)} className="text-sm text-slate-400 hover:text-slate-600" aria-label="סגירה">✕</button>
        </div>
        {summary.months.map((item) => {
          const month = describeOpenMonth(item);
          return (
            <button
              key={item.month}
              type="button"
              onClick={() => {
                setOpen(false);
                onPickMonth(fund.provider.id, item.month);
              }}
              className="flex items-center gap-2 rounded-xl border border-slate-200 px-2.5 py-2 text-start text-sm text-slate-900 hover:bg-slate-50"
            >
              <span className="flex flex-col gap-px">
                <span className="font-semibold">{month.title}</span>
                <span className="text-xs text-slate-500">{month.detail}</span>
              </span>
              <span className="flex-1" />
              {month.missing && <span className={`whitespace-nowrap font-semibold ${month.overdue ? 'text-red-700' : 'text-amber-800'}`}>{month.missing}</span>}
              <span className="text-slate-400" aria-hidden="true">‹</span>
            </button>
          );
        })}
        <div className="text-xs text-slate-400">מהישן לחדש. בחירה פותחת את הקופה באותו חודש.</div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * "פתוחים מחודשים קודמים" at the bottom of the funds rail (stage 7 S7): one line per fund with open
 * months before this one. It loads on its own (useHmoOpenMonths) and never holds the rest of the
 * screen; while it loads it shows real progress and a placeholder per fund still being checked, and a
 * fund's line appears once all its months are in.
 */
export default function HmoOpenMonths({ candidates, results, candidatesFailed, onRetry, onPickMonth }) {
  const [revealed, setRevealed] = useState(false);
  const progress = checkProgress(candidates, results);
  // eslint-disable-next-line no-restricted-syntax -- not money: the share of months checked
  const percent = progress ? Math.round((progress.done / progress.total) * 100) : 0;
  const loading = !candidatesFailed && (!candidates || (progress && !progress.finished));

  useEffect(() => {
    if (!loading) return undefined;
    setRevealed(false);
    const timer = setTimeout(() => setRevealed(true), REVEAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading, candidates]);

  if (loading && !revealed) return null;

  const funds = candidates?.funds || [];
  const rows = funds.map((fund) => ({ fund, summary: summarizeOpenFund(fund, results) }));
  const visible = rows.filter(({ summary }) => summary.state !== 'done' || summary.months.length > 0);
  const failed = candidatesFailed || rows.some(({ summary }) => summary.state === 'failed');

  return (
    <section className="flex flex-col gap-1 border-t border-slate-100 pt-2" aria-label="פתוחים מחודשים קודמים" aria-busy={loading}>
      <div className="px-1 text-xs font-semibold text-slate-500">פתוחים מחודשים קודמים</div>

      {loading && (
        <div className="space-y-1 px-1" role="status">
          <div className="text-xs text-slate-500">{progress ? describeProgress(progress) : 'בודק חודשים קודמים…'}</div>
          <div className="h-1 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-indigo-400 transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      )}

      {!candidates && loading && <SkeletonRow />}

      {visible.map(({ fund, summary }) => {
        if (summary.state === 'pending') return <SkeletonRow key={fund.provider.id} />;
        if (summary.state === 'failed') {
          return (
            <div key={fund.provider.id} className="px-3 py-2 text-xs text-slate-600">
              <span className="font-semibold text-slate-900">{fund.provider.name}</span>
              <span>{' · לא נטען'}</span>
            </div>
          );
        }
        return <FundRow key={fund.provider.id} fund={fund} summary={summary} onPickMonth={onPickMonth} />;
      })}

      {failed && !loading && (
        <button type="button" onClick={onRetry} className="px-1 text-start text-xs text-indigo-700 underline decoration-dotted">
          {candidatesFailed ? 'הבדיקה לא נטענה · ניסיון חוזר' : 'ניסיון חוזר'}
        </button>
      )}

      {!loading && !failed && visible.length === 0 && (
        <div className="px-1 text-xs text-slate-400">אין חודשים פתוחים מחודשים קודמים ✓</div>
      )}
    </section>
  );
}
