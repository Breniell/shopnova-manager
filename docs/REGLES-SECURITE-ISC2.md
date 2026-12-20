# Règles de sécurité ISC2 CC appliquées à Legwan

Décembre 2026. Les trois examens blancs fournis (418, 500 et 600 questions,
605 questions distinctes) ont été relus et chaque règle comparée au code.

Beaucoup de questions portent sur l'organisation d'une entreprise (comités,
gardiennage, câblage, types d'incendie) ou sur du vocabulaire : elles ne se
programment pas dans un logiciel de caisse. Ce document ne retient que ce qui
s'applique à Legwan.

État : **en place** (déjà vrai avant), **corrigé** (avec cette livraison),
**reste à faire** (décision ou travail à prévoir).

## 1. Accès et identités

| Règle | Dans Legwan | État |
|---|---|---|
| Moindre privilège, refus par défaut | Rôles gérant et caissier ; toute collection non déclarée est fermée (`firestore.rules`) | En place |
| Verrouillage après échecs répétés | 5 essais puis 5 minutes, partagé entre les caisses | En place à la connexion |
| …sur **toute** saisie de PIN | L'autorisation gérant à la caisse acceptait des essais illimités. Elle utilise maintenant le même compteur (`authorizePin`) | Corrigé |
| Session fermée si le poste est sans surveillance | 15 minutes. Après une veille du PC, la session restait ouverte : l'heure réelle est maintenant vérifiée, avec un avertissement une minute avant | Corrigé |
| Retrait immédiat des accès au départ | Un compte supprimé ou rétrogradé depuis un autre poste gardait sa session ouverte. Elle est fermée, ou son rôle ajusté, dès la synchronisation | Corrigé |
| Mots de passe difficiles à deviner | Les PIN du type 1234, 0000, 1212 sont refusés à la création et au changement. Ceux déjà en service continuent de marcher | Corrigé |
| Toujours un administrateur | Le dernier gérant ne peut être ni supprimé ni rétrogradé (l'écran l'empêchait déjà, la règle est maintenant dans le code) | Corrigé |
| Secrets hachés et salés | PBKDF2-SHA-256, 200 000 itérations, sel par utilisateur | En place |
| PIN plus long | 4 chiffres. 6 chiffres pour les gérants serait nettement plus solide | Reste à faire |
| Pas d'identité partagée | Les caisses d'une boutique partagent l'identité cloud du propriétaire ; le rôle est donc contrôlé par l'application, pas par le serveur. Les identités individuelles sont prévues par les règles, pas encore distribuées | Reste à faire |

## 2. Traçabilité

| Règle | Dans Legwan | État |
|---|---|---|
| Registres financiers inaltérables | Règlements, remboursements, mouvements de stock, clôtures | En place |
| Savoir qui a fait quoi, et quand | **Journal de sécurité** : connexions, échecs, blocages, déconnexions, comptes, PIN, rôles, autorisations gérant, codes marchands, sauvegardes, remises à zéro | Corrigé |
| Journal protégé de ceux qu'il surveille | Ajout seul, y compris pour le propriétaire ; lecture réservée au gérant | Corrigé |
| Pas de secret dans les journaux | Ni PIN, ni mot de passe, ni code marchand | Corrigé |
| Revue régulière | Paramètres → Utilisateurs → Journal de sécurité | À faire par le gérant |

Limites à connaître :

- Le journal n'est protégé qu'une fois les règles Firestore **déployées**. Avant,
  les événements attendent sur la caisse et partent ensuite tout seuls.
- La copie locale (500 événements) est effaçable par quelqu'un qui contrôle le PC.
- L'heure est celle du PC, pour dater correctement un événement hors ligne.
- Le nom de l'auteur est fourni par l'application tant que les caisses partagent
  l'identité du propriétaire.
- Il est absent des sauvegardes et n'a pas de durée de conservation automatique.

## 3. Séparation des tâches

| Règle | Dans Legwan | État |
|---|---|---|
| Une action sensible demande une autre personne | Vente sous le plancher et remise excessive : PIN d'un gérant | En place, maintenant journalisé |
| Le caissier ne modifie ni stock, ni plafond de crédit, ni comptes | Interface et `firestore.rules` | En place |
| Pas de droit accordé par défaut | Un client créé par un caissier n'a **pas de plafond**, donc crédit illimité | Reste à faire (décision) |

## 4. Continuité

| Règle | Dans Legwan | État |
|---|---|---|
| Sauvegardes automatiques et vérifiées | Toutes les 24 h et avant chaque mise à jour, 14 conservées, empreinte SHA-256 | En place |
| Copie hors du poste | Cloud Firestore ; export manuel chiffré AES | En place |
| Perte de données maximale (RPO) | En ligne : presque nulle. Hors ligne : jusqu'à 24 h si le PC est perdu | À valider |
| Délai de reprise (RTO) | Réinstallation puis compte de récupération : objectif 1 heure | À valider par un essai |
| Essai de restauration | Une sauvegarde jamais restaurée n'est pas une preuve. Un essai par trimestre, sur un autre PC | À faire |
| Sauvegardes locales chiffrées | Les sauvegardes automatiques sont en clair sur le disque. Activer BitLocker sur les caisses | Reste à faire |

## 5. Correctifs et exceptions

| Règle | Dans Legwan | État |
|---|---|---|
| Vulnérabilités bloquantes | La CI refuse une alerte haute ou critique (`npm run security:prod`) | En place |
| Exception avec motif et date de fin | `scripts/audit-gate.mjs` | En place |
| Détection entre deux livraisons | L'audit ne tourne que lors d'un envoi de code | Reste à faire |

## 6. En cas d'incident

Ordre à suivre : contenir, préserver les preuves, corriger, restaurer, en tirer
les leçons. Ne pas réinstaller un poste avant d'avoir gardé ses traces.

| Situation | Contenir | Vérifier | Rétablir |
|---|---|---|---|
| PIN connu d'un tiers | Changer le PIN | Journal, ventes et remises depuis la date probable | Prévenir l'équipe, PIN personnel pour chacun |
| Départ d'un employé | Supprimer son compte le jour même | Session de caisse clôturée, écart de caisse | Changer tout PIN partagé |
| PC volé ou perdu | Changer le mot de passe du compte de récupération et les PIN | Journal, filtré sur le code de cette caisse | Réinstaller, restaurer la boutique |
| Code marchand modifié | Remettre le bon code, suspendre le Mobile Money | Journal : « Code marchand modifié » et son auteur | Contacter l'opérateur avec les références |
| Données effacées ou fausses | Ne plus rien saisir | Journal : « Données remises à zéro », « Sauvegarde restaurée » | Restaurer la dernière sauvegarde saine |
| Clé de service exposée | La révoquer dans la console Firebase | Journaux Google Cloud | Nouvelle clé, rangée hors du dossier du projet |

## 7. Risques restants, à décider

Un risque accepté doit avoir un responsable et une date de revue.

| Risque | Proposition | Responsable | Revue |
|---|---|---|---|
| PIN gérant à 4 chiffres | Passer à 6 | À désigner | 31/03/2027 |
| Crédit illimité pour un client créé par un caissier | Plafond à 0 jusqu'à validation du gérant | À désigner | 31/03/2027 |
| Identité cloud partagée entre caisses | Identités individuelles (`npm run staff:claims`) | À désigner | 30/06/2027 |
| Sauvegardes locales en clair | BitLocker sur les caisses | À désigner | 31/03/2027 |
| `service-account.json` dans le dossier du projet | Le ranger ailleurs ; il est ignoré par git | À désigner | 31/01/2027 |
