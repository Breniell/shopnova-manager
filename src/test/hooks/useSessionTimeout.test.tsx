import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook } from '@testing-library/react';
import { useSessionTimeout } from '@/hooks/useSessionTimeout';
import { useAuthStore } from '@/stores/useAuthStore';
import { loadSecurityJournal } from '@/lib/securityJournal';

const MIN = 60_000;
const connected = () => useAuthStore.getState().isAuthenticated;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  const user = { id: 'g1', prenom: 'Awa', nom: 'Fall', role: 'gérant' as const, pin: 'x', color: '#000' };
  useAuthStore.setState({ users: [user], currentUser: user, isAuthenticated: true, loginAttempts: {} });
});
afterEach(() => { vi.useRealTimers(); });

describe('useSessionTimeout', () => {
  it('ferme la session après 15 minutes sans activité, et le journalise', async () => {
    renderHook(() => useSessionTimeout(15));
    act(() => { vi.advanceTimersByTime(14 * MIN); });
    expect(connected()).toBe(true);
    act(() => { vi.advanceTimersByTime(MIN + 5_000); });
    expect(connected()).toBe(false);
    expect((await loadSecurityJournal())[0].type).toBe('session_expired');
  });

  it("repart de zéro à chaque activité", () => {
    renderHook(() => useSessionTimeout(15));
    act(() => { vi.advanceTimersByTime(14 * MIN); });
    fireEvent.keyDown(window, { key: 'a' });
    act(() => { vi.advanceTimersByTime(14 * MIN); });
    expect(connected()).toBe(true);
  });

  it('après une veille, le premier clic ferme la session au lieu de la prolonger', () => {
    renderHook(() => useSessionTimeout(15));
    const onClick = vi.fn();
    document.body.addEventListener('mousedown', onClick);
    // La veille gèle les minuteurs mais pas l'horloge.
    vi.setSystemTime(Date.now() + 8 * 60 * MIN);
    act(() => { fireEvent.mouseDown(document.body); });
    document.body.removeEventListener('mousedown', onClick);
    expect(connected()).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
  });
});
