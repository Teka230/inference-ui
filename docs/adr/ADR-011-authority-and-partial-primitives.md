# ADR-011 — Grants, autonomie et primitives partielles

- **Statut** : Accepté (IUI-5C)

## Décision

Un grant lie acteur, objet, actions, périmètre et mode manuel/partagé/autonome. Les agents ne peuvent jamais en émettre ni élargir. Le mode manuel ne permet que des propositions; partagé et autonome restent bornés par les actions et l'objet accordés. La création de surface proposée par un agent, connect, remove, extension L3 et changement d'autonomie sont sensibles.

Les sorties de l'adaptateur préécrit portent `simulated`; les décisions d'autorisation, OCC, isolation et replay portent `qualified`. Une primitive indisponible refuse avec un code typé; elle ne rapporte pas un succès fictif.

## Conséquences et limite

L'approbation humaine d'une proposition de surface et la mutation accordée sont qualifiées en mémoire. La présente tranche ne persiste pas les grants et objets d'univers dans SQLite et ne fournit pas un checkpoint durable. Ces limites empêchent de qualifier une restauration complète d'un workspace après redémarrage.
