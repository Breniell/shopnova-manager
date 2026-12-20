/**
 * Journal de sécurité - qui a fait quoi, quand, depuis quelle caisse.
 *
 * Les ventes, règlements et remboursements avaient déjà une trace immuable ;
 * les actions sur les ACCÈS (connexion, PIN, rôle, suppression d'un compte,
 * autorisation gérant, restauration, remise à zéro) n'en laissaient aucune.
 *
 *   • Écriture locale d'abord : l'événement survit à une coupure réseau.
 *   • Puis copie dans `boutiques/{id}/security_events`, que `firestore.rules`
 *     rend non modifiable et non supprimable, y compris par le propriétaire.
 *   • La copie locale sert de tampon : elle reste effaçable par quelqu'un qui a
 *     la main sur la machine. Seule la copie en ligne fait foi.
 *   • Ne contient jamais de PIN, de mot de passe ni de code marchand.
 *
 * Journaliser ne doit jamais empêcher de travailler : rien ici ne lève d'erreur.
 * L'échec d'envoi ne passe pas par l'outbox, qui alerterait le caissier.
 */
import { getBoutiqueId, getLocalSnapshotTenantId, getRegisterCode } from '@/services/boutiqueService';
import { fsLoadSecurityEvents, fsSaveSecurityEvent } from '@/services/firestoreService';

export const SECURITY_EVENT_TYPES = [
  'login', 'login_failed', 'login_locked', 'logout', 'session_expired', 'access_revoked',
  'user_created', 'user_updated', 'user_pin_changed', 'user_deleted',
  'override_granted', 'payment_code_changed',
  'backup_exported', 'backup_restored', 'shop_reset',
] as const;

export type SecurityEventType = typeof SECURITY_EVENT_TYPES[number];

export interface SecurityEvent {
  id: string;
  type: SecurityEventType;
  /** Date de la caisse (ISO) : un événement hors ligne garde son heure réelle. */
  at: string;
  userId: string;
  userName: string;
  register: string;
  /** Compte ou objet concerné, quand ce n'est pas l'auteur lui-même. */
  target?: string;
  detail?: string;
}

interface StoredEvent extends SecurityEvent {
  synced?: boolean;
  attempts?: number;
}

interface Person { id: string; prenom: string; nom: string }

const STORAGE_PREFIX = 'legwan-security-journal';
const MAX_LOCAL_EVENTS = 500;
const MAX_FAILURES_PER_FLUSH = 3;

const storageKey = () => `${STORAGE_PREFIX}:${getLocalSnapshotTenantId()}`;

function load(key = storageKey()): StoredEvent[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function save(events: StoredEvent[], key = storageKey()): void {
  let kept = events;
  if (kept.length > MAX_LOCAL_EVENTS) {
    // Sacrifier d'abord ce qui est déjà en sécurité en ligne.
    const excess = kept.length - MAX_LOCAL_EVENTS;
    const dropped = new Set(
      [...kept.filter(e => e.synced), ...kept.filter(e => !e.synced)].slice(0, excess).map(e => e.id),
    );
    kept = kept.filter(e => !dropped.has(e.id));
  }
  try { localStorage.setItem(key, JSON.stringify(kept)); } catch { /* stockage plein */ }
}

export const personName = (person: Person) => `${person.prenom} ${person.nom}`.trim().slice(0, 200);

export function recordSecurityEvent(
  type: SecurityEventType,
  actor: Person | null | undefined,
  info: { target?: string; detail?: string } = {},
): void {
  try {
    const event: StoredEvent = {
      id: crypto.randomUUID(),
      type,
      at: new Date().toISOString(),
      userId: actor?.id ?? 'system',
      userName: actor ? personName(actor) || actor.id : 'Legwan',
      register: getRegisterCode(),
      ...(info.target ? { target: info.target.slice(0, 200) } : {}),
      ...(info.detail ? { detail: info.detail.slice(0, 500) } : {}),
    };
    save([...load(), event]);
    void flushSecurityJournal();
  } catch (error) {
    console.warn('[journal] event not recorded:', error);
  }
}

let activeFlush: Promise<void> | null = null;

async function drain(): Promise<void> {
  const boutiqueId = getBoutiqueId();
  // Ne jamais verser le journal d'une boutique dans celui d'une autre.
  if (boutiqueId !== getLocalSnapshotTenantId()) return;
  const key = storageKey();
  let failures = 0;
  const tried = new Set<string>();

  for (;;) {
    // Relu à chaque tour : des événements arrivent pendant l'attente réseau.
    // Les moins essayés d'abord, pour qu'un refus ne bloque pas les suivants.
    const next = load(key)
      .filter(e => !e.synced && !tried.has(e.id))
      .sort((a, b) => (a.attempts ?? 0) - (b.attempts ?? 0))[0];
    if (!next || failures >= MAX_FAILURES_PER_FLUSH) return;
    tried.add(next.id);

    const { synced: _synced, attempts = 0, ...event } = next;
    let patch: Partial<StoredEvent>;
    try {
      if (!await fsSaveSecurityEvent(boutiqueId, event)) return; // mode local
      patch = { synced: true };
    } catch {
      failures++;
      patch = { attempts: attempts + 1 };
    }
    save(load(key).map(e => e.id === next.id ? { ...e, ...patch } : e), key);
  }
}

/** Envoie ce qui attend. Sans effet hors ligne ou en mode purement local. */
export function flushSecurityJournal(): Promise<void> {
  activeFlush ??= drain().catch(() => {}).finally(() => { activeFlush = null; });
  return activeFlush;
}

/** Journal visible par le gérant : copie en ligne + événements encore locaux. */
export async function loadSecurityJournal(max = 200): Promise<SecurityEvent[]> {
  let remote: SecurityEvent[] = [];
  try { remote = await fsLoadSecurityEvents(getBoutiqueId(), max); } catch { /* hors ligne */ }
  const byId = new Map<string, SecurityEvent>();
  for (const { synced: _synced, attempts: _attempts, ...event } of load()) byId.set(event.id, event);
  for (const event of remote) byId.set(event.id, event);
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}
