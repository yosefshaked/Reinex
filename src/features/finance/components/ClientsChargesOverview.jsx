import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input.jsx';
import { formatDateKey } from '@/lib/date-key-format.js';
import { formatCurrency } from '@/lib/currency.js';
import { formatMonthKey, formatSignedCurrency } from '@/features/finance/lib/pay-summary.js';
import { describeUnmarkedIncluded, filterOverviewRows, walletPath } from '@/features/finance/lib/wallet-statement.js';

const FILTERS = [
  { value: 'all', label: 'הכול' },
  { value: 'receivable', label: 'רק עם יתרה לגבייה' },
  { value: 'unmarked', label: 'רק עם שיעורים שלא סומנו' },
];

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_7rem_7rem] gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_8rem_8rem_8rem]';

/**
 * Financials › "חיובי לקוחות" (stage 7 S6): the amount to collect over all clients, how much of it
 * comes from unmarked lessons, the month's charges and payments, and one row per client.
 */
export default function ClientsChargesOverview({ overview = null, loading = false }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const rows = useMemo(() => filterOverviewRows(overview?.clients, { search, filter }), [filter, overview?.clients, search]);
  const totals = overview?.totals || {};
  const monthLabel = formatMonthKey(overview?.month) || 'החודש';

  if (loading && !overview) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-10 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        טוען...
      </div>
    );
  }

  return (
    <div className="space-y-3" dir="rtl">
      <section className="flex flex-wrap items-end gap-8 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
        <div>
          <div className="text-xs text-slate-500">יתרות לגבייה</div>
          <div className="text-2xl font-bold text-red-700">{formatCurrency(totals.receivable || 0)}</div>
          {totals.receivable_unmarked_count > 0 ? (
            <button
              type="button"
              onClick={() => setFilter('unmarked')}
              className="mt-0.5 text-xs text-amber-800 underline underline-offset-4 hover:text-amber-950"
            >
              {describeUnmarkedIncluded(totals.receivable_unmarked_amount, totals.receivable_unmarked_count)}
            </button>
          ) : null}
        </div>
        <div>
          <div className="text-xs text-slate-500">{`חויב ב${monthLabel}`}</div>
          <div className="text-lg font-semibold text-slate-900">{formatCurrency(totals.charged_in_month || 0)}</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">{`שולם ב${monthLabel}`}</div>
          <div className="text-lg font-semibold text-emerald-700">{formatCurrency(totals.paid_in_month || 0)}</div>
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="חיפוש לפי שם"
            aria-label="חיפוש לפי שם"
            className="h-9 w-56"
          />
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="סינון">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={filter === option.value}
                onClick={() => setFilter(option.value)}
                className={`rounded-full px-3 py-1.5 text-xs ${filter === option.value
                  ? 'bg-indigo-50 font-semibold text-indigo-800'
                  : 'border border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className={`${COLUMNS} bg-slate-50 px-5 py-2 text-xs font-semibold text-slate-500`}>
          <span>לקוח</span>
          <span>יתרה</span>
          <span>לא סומנו</span>
          <span className="hidden sm:block">{`חויב ב${monthLabel}`}</span>
          <span className="hidden sm:block">תשלום אחרון</span>
        </div>
        {rows.map((row) => (
          <Link
            key={row.client_profile_id}
            to={walletPath(row)}
            className={`${COLUMNS} border-t border-slate-100 px-5 py-2.5 text-sm text-slate-900 hover:bg-slate-50`}
          >
            <span className="truncate">{row.name || 'ללא שם'}</span>
            <span
              dir="ltr"
              className={`text-right font-semibold ${row.balance < 0 ? 'text-red-700' : row.balance > 0 ? 'text-emerald-700' : 'text-slate-600'}`}
            >
              {row.balance === 0 ? formatCurrency(0) : formatSignedCurrency(row.balance)}
            </span>
            <span className="text-amber-800">{row.unmarked_count > 0 ? `${row.unmarked_count} · ${formatCurrency(row.unmarked_amount)}` : '—'}</span>
            <span className="hidden sm:block">{formatCurrency(row.charged_in_month)}</span>
            <span className="hidden text-slate-500 sm:block">{row.last_payment_on ? formatDateKey(row.last_payment_on) : '—'}</span>
          </Link>
        ))}
        {rows.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">אין לקוחות להצגה.</div>
        ) : null}
      </section>
    </div>
  );
}
