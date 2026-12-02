# COMPTIVA — audit ventes, achats et mouvements de stock

Date : 30 novembre 2026  
Branche : `comptiva/monthly-stability-audit`

## Vérification du chemin d'enregistrement

Fichier examiné : `index.html`, fonction `saveForm(e)`.

### Contrôles statiques exécutés

| Contrôle | Résultat |
|---|---|
| Copie complète de la base créée avant les mutations | PASS |
| Vente avec produit suivi : stock diminué avant ajout de la vente | PASS |
| Vente à crédit : dette liée à l'identifiant de la vente | PASS |
| Achat : ligne d'achat ajoutée avant augmentation du stock | PASS |
| Échec de sauvegarde locale : restauration de la base précédente | PASS |
| Deux soumissions du même formulaire : deuxième soumission bloquée | PASS |
| Fonction d'annulation/suppression de vente trouvée dans le chemin audité | ABSENTE |

Résultat : 6 contrôles positifs sur 6 protections/ordres d'opération vérifiés. Le contrôle de présence d'une fonction de suppression/annulation n'a pas trouvé de gestionnaire dédié dans le bloc audité.

## Risques et limites

1. **Atomicité locale seulement.** La vente, la dette et le stock sont regroupés dans l'objet local puis sauvegardés. Cela ne constitue pas une transaction Firestore multi-document ou une transaction serveur.
2. **Concurrence multi-appareils.** Deux appareils peuvent partir du même stock et envoyer des états complets concurrents. Le verrou de formulaire ne coordonne pas les appareils.
3. **Annulation / correction de vente.** Aucun flux de contre-écriture ou d'annulation de vente n'a été trouvé dans le code examiné. Il ne faut donc pas supprimer manuellement une vente ou ajuster le stock isolément. Une future annulation devra créer un mouvement inverse traçable, empêcher le double remboursement et restaurer le stock une seule fois.
4. **Réconciliation du stock.** Le stock initial est saisi dans la fiche produit et les historiques existants peuvent être partiels. On ne peut donc pas recalculer sûrement tout le stock à partir des seules ventes et achats sans migration/solde d'ouverture explicite.
5. **Sauvegarde cloud.** `saveDB()` confirme d'abord l'enregistrement local et met ensuite la synchronisation en file. Son retour positif n'est pas une confirmation de transaction Firebase.

## Décision de correction

Aucun changement métier risqué n'a été ajouté : ajouter maintenant une annulation improvisée ou recalculer le stock à partir d'historiques incomplets pourrait créer une perte de stock ou un faux remboursement.

La correction robuste à planifier est un journal immuable de mouvements (vente, achat, annulation, ajustement), avec clé d'idempotence et transaction serveur. L'annulation doit référencer l'opération initiale et être appliquée au plus une fois. Les essais doivent couvrir double soumission, requêtes concurrentes, panne réseau et reprise.

## Statut

- Enregistrement groupé vente / dette / stock dans la base locale : **vérifié statiquement**.
- Rollback après échec local : **vérifié statiquement**.
- Transaction serveur et idempotence multi-appareils : **non validées**.
- Annulation de vente avec contre-mouvement : **non disponible dans le chemin audité**.
- Réconciliation complète du stock : **non validée**.
- Tests navigateur, Firebase Emulator et appareils réels : **non effectués dans cet audit**.

Aucune modification de code, fusion ou publication n'a été effectuée pendant cet audit.


## Mise à jour après relecture de la branche multi-magasins — 2 décembre 2026

La conclusion précédente indiquant qu'aucun gestionnaire d'annulation n'existait est dépassée : le code actuel contient `comptivaCancelUnpaidCreditSale()` et `cancelUnpaidCreditSale()`. Le parcours autorise uniquement l'annulation d'une vente à crédit non remboursée, exige une dette liée unique, refuse toute présence de remboursement, restaure le stock suivi et conserve l'opération avec `cancelledAt`, `cancellationReason` et `stockRestoredAt`. Des tests ciblés existent pour ce helper.

Cette correction reste toutefois locale au modèle `db` : elle passe par `saveDB()` et la file de synchronisation générale, pas par une opération métier serveur idempotente. Elle ne prouve donc pas une annulation sûre face à deux appareils concurrents.

### Écart confirmé dans l'application multi-magasins

- Le formulaire principal `saveForm()` crée encore une vente en modifiant localement `db.sales`, puis décrémente éventuellement `db.products` et crée une dette locale. Il appelle ensuite `saveDB()`.
- `saveDB()` confirme d'abord l'écriture locale ; la file cloud fusionne ensuite le document global `users/{uid}/comptivaData/main` dans une transaction de synchronisation. Cette transaction protège la fusion des instantanés, mais elle n'est pas une transaction métier dédiée à la vente, à la dette et au mouvement de stock dans les sous-collections d'un magasin.
- Les Cloud Functions actuelles exposent les transferts, les remboursements partagés, les commandes, la migration et le tableau de bord ; aucune callable `recordStoreSale`, `createSale` ou `cancelSale` n'est exportée.
- `multi-store-app.js` fournit les écrans de transferts, remboursements partagés, tâches patron/vendeur et migration ; il ne fournit pas de formulaire vendeur d'enregistrement de vente.
- Les règles Firestore du magasin ne définissent pas de collections `sales`, `debts` ou `payments` accessibles directement aux vendeurs. Les vendeurs ne peuvent donc pas simplement réutiliser le document global privé du patron.

### Décision

Le parcours d'annulation local existant est conservé et ne doit pas être présenté comme transactionnel multi-appareils. Le flux de vente vendeur/magasin reste **non intégré et non validé pour le lancement multi-magasins**.

### Correction nécessaire pour clôturer ce chantier

1. Ajouter une callable serveur de vente authentifiée qui vérifie l'adhésion, le magasin, le produit et les permissions depuis Firestore.
2. Enregistrer dans une seule transaction la vente, la dette éventuelle, le mouvement de stock et la clé d'idempotence.
3. Ajouter le flux d'annulation serveur en contre-écriture, avec refus des annulations déjà traitées et prise en compte des remboursements/retours.
4. Ajouter l'écran vendeur de vente et le relier au magasin actif, sans exposer les coûts d'achat ou les marges.
5. Couvrir double soumission, deux vendeurs simultanés, stock insuffisant, vente à crédit, paiement mixte, reprise après coupure réseau, annulation et changement de magasin dans Firebase Emulator.
6. Prévoir la migration contrôlée des données historiques avant de basculer les comptes existants vers les nouvelles collections.

Aucun flux de vente réel n'a été exécuté, aucune donnée commerçant n'a été modifiée et aucun déploiement ou merge n'a été effectué pendant cette mise à jour.
