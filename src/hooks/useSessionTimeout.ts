import { useEffect } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '@/stores/useAuthStore';
import { useTranslation } from '@/i18n';

const CHECK_EVERY_MS = 5_000;
const WARN_BEFORE_MS = 60_000;
const TOAST_ID = 'session-timeout';

/**
 * Ferme la session d'une caisse laissée sans surveillance.
 *
 * On compare l'heure, on ne compte pas sur un minuteur : un `setTimeout` est
 * gelé pendant la veille du PC. Le matin, le premier mouvement le remettait à
 * zéro AVANT qu'il n'expire, et la session de la veille restait ouverte.
 * L'expiration est donc vérifiée avant de compter une activité.
 */
export function useSessionTimeout(timeoutMinutes: number = 15) {
  const logout = useAuthStore(s => s.logout);
  const { t } = useTranslation();
  const warning = t('common.sessionEnding');

  useEffect(() => {
    const limit = timeoutMinutes * 60 * 1000;
    let lastActivity = Date.now();
    let warned = false;

    /** Vrai si la session vient d'expirer. */
    const check = (): boolean => {
      const idle = Date.now() - lastActivity;
      if (idle >= limit) {
        toast.dismiss(TOAST_ID);
        logout('idle');
        return true;
      }
      if (idle >= limit - WARN_BEFORE_MS && !warned) {
        warned = true;
        toast.warning(warning, { id: TOAST_ID, duration: WARN_BEFORE_MS });
      }
      return false;
    };

    const onActivity = (event: Event) => {
      if (check()) {
        // Le geste qui réveille le poste ne doit pas agir dans la session expirée.
        event.stopPropagation();
        if (event.cancelable) event.preventDefault();
        return;
      }
      lastActivity = Date.now();
      if (warned) {
        warned = false;
        toast.dismiss(TOAST_ID);
      }
    };
    const onWake = () => { check(); };

    const options = { capture: true, passive: false } as const;
    const events = ['mousedown', 'keydown', 'touchstart', 'wheel'];
    events.forEach(e => window.addEventListener(e, onActivity, options));
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    const interval = setInterval(check, CHECK_EVERY_MS);

    return () => {
      clearInterval(interval);
      events.forEach(e => window.removeEventListener(e, onActivity, options));
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [logout, timeoutMinutes, warning]);
}
