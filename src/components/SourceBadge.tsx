import React from 'react';
import { OrderSource } from '../utils/packingLogic';

interface SourceBadgeProps {
  source: OrderSource;
  size?: 'xs' | 'sm';
}

export const SourceBadge: React.FC<SourceBadgeProps> = ({
  source,
  size = 'xs',
}) => {
  const sizeClass =
    size === 'sm' ? 'text-[11px] px-2 py-0.5' : 'text-[10px] px-1.5 py-0.5';

  const toneClass =
    source === 'Shopee'
      ? 'bg-orange-500/12 text-orange-700 border-orange-500/30 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/35'
      : source === 'TikTok'
      ? 'bg-neutral-900/10 text-neutral-900 border-neutral-900/25 dark:bg-white/10 dark:text-white dark:border-white/25'
      : 'bg-neutral-200/75 text-neutral-600 border-neutral-300 dark:bg-neutral-800 dark:text-neutral-300 dark:border-neutral-700';

  const dotClass =
    source === 'Shopee'
      ? 'bg-orange-500'
      : source === 'TikTok'
      ? 'bg-rose-500'
      : 'bg-neutral-400 dark:bg-neutral-500';

  return (
    <span
      data-testid={`source-badge-${source.toLowerCase()}`}
      className={`inline-flex items-center gap-1 rounded-md border font-semibold leading-none whitespace-nowrap ${sizeClass} ${toneClass}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
      <span>{source}</span>
    </span>
  );
};
