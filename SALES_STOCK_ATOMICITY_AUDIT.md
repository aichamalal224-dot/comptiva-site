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
