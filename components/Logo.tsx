import Link from 'next/link';
import { Tv } from 'lucide-react';
import { cn } from '@/lib/format';

export function Logo({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <Link href="/" className={cn('group flex items-center gap-3 no-select', className)} aria-label="REMOTE ANDROID TV home">
      <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-accent text-white shadow-glow transition group-active:scale-95">
        <Tv className="h-[21px] w-[21px]" strokeWidth={2.4} aria-hidden="true" />
      </span>
      {compact ? null : (
        <span className="flex flex-col leading-none">
          <span className="text-[10px] font-semibold uppercase tracking-[0.26em] text-muted">Remote</span>
          <span className="mt-1 text-[15px] font-bold tracking-tight text-ink">ANDROID TV</span>
        </span>
      )}
    </Link>
  );
}
