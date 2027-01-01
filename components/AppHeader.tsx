'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Settings } from 'lucide-react';
import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import { cn } from '@/lib/format';

export function AppHeader({
  back,
  onBack,
  title,
  subtitle,
  right,
  brand = false,
  showSettings = false,
  className,
}: {
  back?: string;
  onBack?: () => void;
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  brand?: boolean;
  showSettings?: boolean;
  className?: string;
}) {
  const router = useRouter();
  return (
    <header className={cn('glass-header', className)}>
      <div className="pt-safe mx-auto flex w-full max-w-3xl items-center gap-3 px-4 pb-3 sm:px-6">
        {back || onBack ? (
          <button
            type="button"
            onClick={() => {
              if (onBack) onBack();
              else if (back) router.push(back);
            }}
            className="icon-btn -ml-1 shrink-0"
            aria-label="Go back"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
        {brand ? <Logo /> : null}
        {title ? (
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[17px] font-bold tracking-tight text-ink">{title}</h1>
            {subtitle ? <p className="truncate text-xs text-muted">{subtitle}</p> : null}
          </div>
        ) : (
          <div className="min-w-0 flex-1" />
        )}
        {right}
        {showSettings ? (
          <Link href="/settings" className="icon-btn shrink-0" aria-label="Settings">
            <Settings className="h-5 w-5" aria-hidden="true" />
          </Link>
        ) : null}
      </div>
    </header>
  );
}
