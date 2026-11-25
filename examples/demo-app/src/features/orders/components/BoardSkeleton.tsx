const COLUMN_KEYS = ['pending', 'signed', 'refund'] as const;

export default function BoardSkeleton() {
  return (
    <div className="grid grid-cols-3 gap-4" aria-busy="true" aria-label="订单加载中">
      {COLUMN_KEYS.map((column) => (
        <section
          key={column}
          className="flex min-h-[420px] flex-col rounded-2xl border border-slate-200/70 bg-slate-100/50 p-3"
        >
          <div className="flex items-center gap-2 px-1 pb-3">
            <span className="h-2 w-2 rounded-full bg-slate-300" />
            <span className="h-3 w-16 rounded bg-slate-200" />
          </div>
          <div className="flex-1 space-y-2.5">
            {[0, 1, 2].map((card) => (
              <div key={card} className="h-[140px] animate-pulse rounded-xl bg-white shadow-2xs" />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
