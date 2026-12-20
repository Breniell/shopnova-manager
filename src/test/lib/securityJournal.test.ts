import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn() }));
vi.mock('@/services/boutiqueService', () => ({
  getBoutiqueId: () => 'shop1',
  getLocalSnapshotTenantId: () => 'shop1',
  getRegisterCode: () => 'AB12',
}));
vi.mock('@/services/firestoreService', () => ({
  fsSaveSecurityEvent: mocks.save, fsLoadSecurityEvents: mocks.load,
}));

import { flushSecurityJournal, loadSecurityJournal, recordSecurityEvent } from '@/lib/securityJournal';

const awa = { id: 'g1', prenom: 'Awa', nom: 'Fall' };
const sentTypes = () => mocks.save.mock.calls.map(([, event]) => event.type);

beforeEach(async () => {
  await flushSecurityJournal();
  localStorage.clear();
  mocks.save.mockReset().mockResolvedValue(true);
  mocks.load.mockReset().mockResolvedValue([]);
});

describe('journal de sécurité', () => {
  it("note l'auteur, la caisse et l'objet, et n'envoie qu'une fois", async () => {
    recordSecurityEvent('user_deleted', awa, { target: 'Paul Ndi' });
    await flushSecurityJournal();
    await flushSecurityJournal();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith('shop1', expect.objectContaining({
      type: 'user_deleted', userId: 'g1', userName: 'Awa Fall', register: 'AB12', target: 'Paul Ndi',
    }));
    // Les champs internes feraient refuser le document par firestore.rules.
    expect(mocks.save.mock.calls[0][1]).not.toHaveProperty('attempts');
  });

  it('garde un événement refusé et le renvoie plus tard', async () => {
    mocks.save.mockRejectedValueOnce(new Error('permission-denied'));
    recordSecurityEvent('login', awa);
    await flushSecurityJournal();
    expect(await loadSecurityJournal()).toHaveLength(1);
    await flushSecurityJournal();
    expect(sentTypes()).toEqual(['login', 'login']);
  });

  it('ne martèle pas le serveur quand tout est refusé', async () => {
    mocks.save.mockRejectedValue(new Error('permission-denied'));
    for (let i = 0; i < 10; i++) recordSecurityEvent('login', awa);
    await flushSecurityJournal();
    expect(mocks.save.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("n'empêche jamais de travailler, même sans stockage", () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('plein'); });
    expect(() => recordSecurityEvent('login', awa)).not.toThrow();
    spy.mockRestore();
  });

  it('borne la copie locale à 500 événements', async () => {
    mocks.save.mockResolvedValue(false);
    for (let i = 0; i < 510; i++) recordSecurityEvent('login', awa, { detail: String(i) });
    const events = await loadSecurityJournal(1000);
    expect(events).toHaveLength(500);
    expect(events.some(e => e.detail === '0')).toBe(false);
    expect(events.some(e => e.detail === '509')).toBe(true);
  });
});
