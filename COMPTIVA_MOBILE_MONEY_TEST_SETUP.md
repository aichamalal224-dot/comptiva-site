# COMPTIVA — Configuration des numéros Mobile Money (TEST)

Cette configuration concerne exclusivement le Worker Cloudflare `comptiva-business-test` et le projet Firebase `comptiva-test`.

## Variables publiques facultatives du Worker TEST

Définir dans les variables d'environnement du Worker TEST uniquement :

| Variable | Description |
|---|---|
| `COMPTIVA_ORANGE_MONEY_NUMBER` | Numéro de réception Orange Money |
| `COMPTIVA_ORANGE_MONEY_NAME` | Nom du bénéficiaire Orange Money |
| `COMPTIVA_MTN_MONEY_NUMBER` | Numéro de réception MTN MoMo |
| `COMPTIVA_MTN_MONEY_NAME` | Nom du bénéficiaire MTN MoMo |

Aucun numéro réel n'est requis pour les tests automatisés. Si une valeur manque ou si le numéro est invalide, le moyen correspondant reste `configured: false` et aucun numéro n'est retourné.

## Endpoint TEST

`GET /api/payments/config`

La réponse donne le montant (75 000 GNF), la durée (30 jours), les deux moyens et les coordonnées publiques configurées. Elle indique toujours `manualVerificationRequired: true` et `automaticActivation: false`.

## Sécurité et limites

- Ne jamais ajouter de PIN, OTP, mot de passe ou clé API Mobile Money à ces variables.
- Les secrets d'un éventuel prestataire devront être stockés dans les secrets Cloudflare, jamais dans les variables publiques ni dans le dépôt Git.
- Cet endpoint ne déclenche aucun transfert, ne vérifie aucun paiement et n'active aucun abonnement.
- L'activation demeure réservée au compte Créateur après vérification réelle du paiement reçu.
- L'interface COMPTIVA TEST charge les coordonnées Orange Money et MTN MoMo depuis `GET /api/payments/config` avec CORS, sans identifiants ni cookies. L'ancien panneau local de démonstration a été retiré. La création et le suivi des demandes restent traités par les fonctions Firebase sécurisées historiques ; aucun prestataire de paiement ni transfert automatique n'est connecté. La validation du paiement et l'activation restent manuelles par le compte Créateur.
- Ne pas recopier ces variables vers le Worker de production sans autorisation explicite et audit séparé.
