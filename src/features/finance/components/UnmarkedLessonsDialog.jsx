import React from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { formatCurrency } from '@/lib/currency.js';
import { formatLineDate } from '@/features/finance/lib/wallet-statement.js';

/**
 * The unmarked lessons a balance includes. They already count at the expected price; marking them
 * is done in the calendar, so attendance and pay change together.
 */
export default function UnmarkedLessonsDialog({ open, onOpenChange, lessons = [], total = 0 }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" dir="rtl">
        <DialogHeader className="text-right">
          <DialogTitle>{`${lessons.length === 1 ? 'שיעור אחד' : `${lessons.length} שיעורים`} שלא סומנו · ${formatCurrency(total)}`}</DialogTitle>
          <DialogDescription>
            הם כבר נספרים ביתרה לפי המחיר הצפוי. סימון נוכחות או היעדרות קובע את החיוב הסופי.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-slate-200">
          {lessons.map((lesson, index) => (
            <div
              key={lesson.id}
              className={`flex items-center gap-3 px-4 py-2.5 text-sm ${index > 0 ? 'border-t border-slate-100' : ''}`}
            >
              <span className="w-16 shrink-0 text-slate-600">{formatLineDate(lesson.date)}</span>
              <span className="min-w-0 flex-1 truncate">
                {[lesson.service_name, lesson.instructor_name].filter(Boolean).join(' · ')}
              </span>
              <span className="font-semibold">{formatCurrency(-lesson.amount)}</span>
              <Link
                to={`/calendar?date=${lesson.date}&lesson=${lesson.lesson_instance_id}`}
                className="rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs text-indigo-800 hover:bg-indigo-100"
              >
                סימון ביומן
              </Link>
            </div>
          ))}
        </div>

        <p className="text-xs text-slate-500">הסימון נעשה ביומן, כדי שהשכר והנוכחות יתעדכנו יחד.</p>

        <DialogFooter className="sm:justify-start">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>סגירה</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
