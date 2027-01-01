'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2 } from 'lucide-react';
import { cn } from '@/lib/format';

export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn('section-label', className)}>{children}</h2>;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin', className)} aria-hidden="true" />;
}

export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-8 w-[52px] shrink-0 items-center rounded-full border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-accent/25 disabled:opacity-40',
        checked ? 'border-accent/50 bg-accent' : 'border-line/10 bg-raised',
      )}
    >
      <span
        className={cn(
          'inline-block h-6 w-6 rounded-full bg-white shadow-md transition-transform duration-200',
          checked ? 'translate-x-[23px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  );
}

export function Notice({
  tone = 'info',
  title,
  children,
  action,
  className,
}: {
  tone?: 'info' | 'error' | 'success' | 'warning';
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const styles: Record<string, string> = {
    info: 'border-accent/25 bg-accent/10 text-ink',
    error: 'border-bad/30 bg-bad/10 text-ink',
    success: 'border-ok/30 bg-ok/10 text-ink',
    warning: 'border-warn/30 bg-warn/10 text-ink',
  };
  const icons: Record<string, ReactNode> = {
    info: <Info className="h-[18px] w-[18px] text-accent" aria-hidden="true" />,
    error: <AlertTriangle className="h-[18px] w-[18px] text-bad" aria-hidden="true" />,
    success: <CheckCircle2 className="h-[18px] w-[18px] text-ok" aria-hidden="true" />,
    warning: <AlertTriangle className="h-[18px] w-[18px] text-warn" aria-hidden="true" />,
  };
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('rounded-2xl border p-4 text-sm', styles[tone], className)}>
      <div className="flex gap-3">
        <span className="mt-0.5 shrink-0">{icons[tone]}</span>
        <div className="min-w-0 flex-1">
          {title ? <p className="font-semibold leading-snug">{title}</p> : null}
          {children ? <div className={cn('leading-relaxed text-ink/80', title && 'mt-1')}>{children}</div> : null}
          {action ? <div className="mt-3">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}

