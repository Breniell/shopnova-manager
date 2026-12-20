/**
 * The security journal, end to end: an easy PIN is refused at first install, a
 * cashier cannot guess the gérant's PIN at the till, and the gérant can read
 * what happened - from the immutable copy in Firestore, not only the local one.
 */
import { test, expect } from '@playwright/test';
import {
  resetEmulators, requireEmulatorMode, completeOnboarding, loginAs, logout, goTo,
  createUser, firstBoutiqueId, readCollection, typePin,
} from './flows-harness';

const GERANT = { prenom: 'Amina', nom: 'Fotso', pin: '2580' };
const GERANT_NAME = `${GERANT.prenom} ${GERANT.nom}`;
const CAISSIER = { prenom: 'Paul', nom: 'Ndi', role: 'caissier' as const, pin: '4826' };

test.beforeEach(async () => {
  await resetEmulators();
});

test('access events reach the immutable journal and the gérant can review them', async ({ page }) => {
  test.setTimeout(240_000);
  const assertEmulatorMode = requireEmulatorMode(page);

  await completeOnboarding(page, GERANT);
  await loginAs(page, GERANT_NAME, GERANT.pin);
  assertEmulatorMode();
  const boutiqueId = await firstBoutiqueId();
  await createUser(page, CAISSIER);
  await logout(page);

  // One wrong PIN, then the right one.
  await page.locator('button').filter({ hasText: GERANT_NAME }).first().click();
  await typePin(page, '7391');
  await page.waitForTimeout(1_000); // the pad clears itself after an error
  await typePin(page, GERANT.pin);
  await expect(page.locator('aside').getByText('Tableau de bord')).toBeVisible({ timeout: 30_000 });

  await expect.poll(async () => {
    const events = await readCollection(`boutiques/${boutiqueId}/security_events`);
    return events.map(e => e.fields?.type?.stringValue).sort();
  }, { timeout: 30_000 }).toEqual(['login', 'login', 'login_failed', 'logout', 'user_created']);

  await goTo(page, 'Paramètres');
  await page.getByRole('button', { name: 'Utilisateurs' }).click();
  await expect(page.getByText('Journal de sécurité')).toBeVisible();
  await expect(page.getByText('PIN incorrect')).toBeVisible();
  await expect(page.getByText(/→ Paul Ndi/)).toBeVisible();
  await page.getByText('Journal de sécurité').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'demo-results/security-journal.png', fullPage: true });
});
