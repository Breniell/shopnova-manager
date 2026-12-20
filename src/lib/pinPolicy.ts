/**
 * PIN trop faciles à deviner : les premiers qu'un collègue essaie.
 *
 * Contrôlé à la CRÉATION et au changement seulement. Un PIN faible déjà en
 * service continue d'ouvrir la caisse : bloquer une boutique au démarrage
 * serait pire que le risque corrigé.
 */
export function isWeakPin(pin: string): boolean {
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((d, i) => d - digits[i]);
  const constantStep = steps.every(s => s === steps[0]) && Math.abs(steps[0]) <= 1; // 0000, 1234, 4321
  const half = pin.length / 2;
  const repeated = Number.isInteger(half) && pin.slice(0, half) === pin.slice(half); // 1212
  return constantStep || repeated;
}
