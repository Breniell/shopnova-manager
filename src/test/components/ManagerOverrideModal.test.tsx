import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ManagerOverrideModal } from '@/components/ui/ManagerOverrideModal';
import { useAuthStore } from '@/stores/useAuthStore';
import { generateSalt, hashPinPbkdf2 } from '@/lib/crypto';
import { loadSecurityJournal } from '@/lib/securityJournal';

const caissier = { id: 'c1', prenom: 'Paul', nom: 'Ndi', role: 'caissier' as const, pin: 'x', color: '#000' };

async function submit(pin: string) {
  fireEvent.change(screen.getByPlaceholderText('••••'), { target: { value: pin } });
  fireEvent.click(screen.getByRole('button', { name: 'Autoriser' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Autoriser' })).toBeInTheDocument());
}

beforeEach(async () => {
  localStorage.clear();
  const salt = generateSalt();
  const gerant = {
    id: 'g1', prenom: 'Awa', nom: 'Fall', role: 'gérant' as const, color: '#000',
    pin: await hashPinPbkdf2('2580', salt), salt, hashAlgo: 'pbkdf2' as const,
  };
  useAuthStore.setState({
    users: [gerant, caissier], currentUser: caissier, isAuthenticated: true, loginAttempts: {},
  });
});

const renderModal = (onAuthorized = vi.fn()) => {
  render(<ManagerOverrideModal open onClose={vi.fn()} onAuthorized={onAuthorized}
    context={{ productName: 'Riz', requestedPrice: 900, floor: 1000 }} />);
  return onAuthorized;
};

describe('ManagerOverrideModal', () => {
  it('bloque après 5 PIN faux, même si le 6e est le bon', async () => {
    const onAuthorized = renderModal();
    for (let i = 1; i <= 5; i++) {
      await submit(`000${i}`);
      await waitFor(() => expect(useAuthStore.getState().loginAttempts.g1?.count).toBe(i));
    }
    await submit('2580');
    expect(onAuthorized).not.toHaveBeenCalled();
    // Le verrou vaut aussi pour l'écran de connexion.
    expect((await useAuthStore.getState().login('g1', '2580')).locked).toBe(true);
    const journal = await loadSecurityJournal();
    expect(journal.filter(e => e.type === 'login_locked')).toHaveLength(1);
    expect(journal[0]).toMatchObject({ userId: 'c1', target: 'Awa Fall' });
  });

  it('accepte le bon PIN, garde le caissier connecté et note qui a autorisé', async () => {
    const onAuthorized = renderModal();
    await submit('2580');
    await waitFor(() => expect(onAuthorized).toHaveBeenCalledWith({ userId: 'g1', userName: 'Awa Fall' }));
    expect(useAuthStore.getState().currentUser?.id).toBe('c1');
    expect((await loadSecurityJournal())[0]).toMatchObject({ type: 'override_granted', userId: 'c1', target: 'Riz' });
  });
});
