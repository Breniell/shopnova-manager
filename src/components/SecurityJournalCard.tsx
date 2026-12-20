import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { NovaCard } from '@/components/ui/NovaCard';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { LOCALE_TO_BCP47, type SupportedLocale } from '@/i18n/types';
import { loadSecurityJournal, type SecurityEvent, type SecurityEventType } from '@/lib/securityJournal';

/** Événements qu'un gérant doit repérer d'un coup d'œil. */
const SENSITIVE = new Set<SecurityEventType>([
  'login_locked', 'access_revoked', 'user_deleted', 'payment_code_changed', 'backup_restored', 'shop_reset',
]);

/** Réservé au gérant : la page Paramètres qui l'affiche l'est déjà. */
export const SecurityJournalCard: React.FC = () => {
  const { t, locale } = useTranslation();
  const [events, setEvents] = useState<SecurityEvent[] | null>(null);

  const refresh = useCallback(() => {
    loadSecurityJournal().then(setEvents).catch(() => setEvents([]));
  }, []);
  useEffect(refresh, [refresh]);

  return (
    <NovaCard className="mt-6">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="nova-heading text-base text-foreground flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary" /> {t('settings.journal.title')}
          </h2>
          <p className="text-xs text-muted-foreground mt-1">{t('settings.journal.hint')}</p>
        </div>
        <button onClick={refresh} aria-label={t('settings.journal.refresh')} className="p-2 rounded-lg hover:bg-muted shrink-0">
          <RefreshCw className="w-4 h-4 text-muted-foreground" />
        </button>
      </div>
      {events?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('settings.journal.empty')}</p>
      )}
      {!!events?.length && (
        <ul className="max-h-96 overflow-y-auto divide-y divide-border">
          {events.map(event => (
            <li key={event.id} className="py-2 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
              <time dateTime={event.at} className="text-xs text-muted-foreground tabular-nums">
                {new Date(event.at).toLocaleString(LOCALE_TO_BCP47[locale as SupportedLocale] ?? 'fr-FR')}
              </time>
              <span className={cn('font-medium', SENSITIVE.has(event.type) ? 'text-destructive' : 'text-foreground')}>
                {t(`settings.journal.events.${event.type}`)}
              </span>
              <span className="text-muted-foreground">
                {[event.userName, event.target && `→ ${event.target}`, event.detail].filter(Boolean).join(' · ')}
              </span>
              <span className="text-xs text-muted-foreground ml-auto">{event.register}</span>
            </li>
          ))}
        </ul>
      )}
    </NovaCard>
  );
};
