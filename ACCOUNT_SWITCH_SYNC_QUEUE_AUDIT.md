# Audit — changement de compte et file de synchronisation

Date : 2026-11-30  
Branche : `comptiva/monthly-stability-audit`  
Périmètre : `index.html` — session Firebase Auth, stockage local par UID, file d'écriture Firestore.

## Contrôles effectués

1. **Isolation locale par compte** — `krediUseAccountStore(uid)` sélectionne les clés `comptiva_user_v1_<uid>` et `comptiva_subscription_v1_<uid>`. Le mode invité utilise des clés distinctes.
2. **Marqueur de synchronisation** — le marqueur `comptiva_pending_<uid>` est lu et écrit avec l'UID explicite.
3. **Écriture cloud** — `krediQueueCloudSave()` capture l'UID avant de programmer l'écriture et vérifie que cet UID est encore actif avant l'envoi.
4. **Après écriture** — le résultat n'est appliqué à l'état courant que si l'utilisateur actif possède toujours le même UID.
5. **Changement de session pendant une écriture** — le bloc `finally` libère le verrou global et relance la file pour l'utilisateur actuellement actif si des changements restent à synchroniser.
6. **Déconnexion** — le code persiste d'abord les données locales et conserve le marqueur de synchronisation si une écriture est en attente. Si le marqueur ne peut pas être enregistré, la déconnexion est annulée.

## Résultat

- Aucun chemin démontré dans le code inspecté qui envoie le contenu du compte A vers le document Firestore du compte B.
- Aucun changement de code appliqué : aucun défaut reproductible n'a été établi par cette inspection statique.
- Ce résultat ne constitue **pas** une validation complète de l'isolation ni de la synchronisation.

## Tests réels encore nécessaires

- Compte A avec une modification locale en attente, puis déconnexion et connexion au compte B.
- Écriture Firestore du compte A encore en cours au moment du changement de compte.
- Connexion/déconnexion rapide pendant le chargement du SDK Firestore.
- Réseau coupé avant et pendant l'écriture, puis rétabli avec un autre compte.
- Fermeture de l'onglet pendant une synchronisation en attente, puis reconnexion.
- Vérifier dans Firestore que chaque document `users/<uid>/comptivaData/main` ne reçoit que les données du même UID.

## Limites

Les tests navigateur multi-comptes et l'inspection des règles Firestore actives n'ont pas été exécutés. Les règles Firestore actives ne sont pas présentes dans le dépôt inspecté ; l'autorisation serveur doit donc être vérifiée séparément.

Aucune fusion, publication ou mise en production n'a été effectuée.
