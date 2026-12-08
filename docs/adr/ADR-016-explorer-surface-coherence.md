# ADR-016 — Cohérence entre le graphe Explorer et les surfaces adressables

- **Statut** : Accepté (IUI-9)

## Contexte

L'Explorer modifie le graphe par `InteractionRuntime`. Une surface adressable porte sa propre révision. Si le graphe avance seul, `AgentUniverse.restore` refuse l'état au redémarrage.

## Décision

1. Quand un runtime est rattaché à un univers persistant, le suivi d'une surface créée ou modifiée est écrit dans le même transaction que l'événement de graphe.
2. Le suivi recopie la révision, la provenance et la branche. Il conserve les grants et la tombe. Il met à jour la révision de surface mémorisée par une sélection du même parent.
3. Une surface créée par une commande Explorer existante devient adressable. `POST /api/universe` reste refusé.
4. Sans store, le même suivi s'abonne au runtime en mémoire. Le replay du graphe ne notifie pas ce suivi.

## Conséquences

- Une édition de surface commitée sur le runtime du workspace reste restaurable, que l'appel vienne de l'Explorer ou d'un autre hôte de ce runtime.
- Le panneau d'univers relit cette révision. Il ne gagne aucune commande.
- Les branches, conversations et artefacts créés hors de l'univers ne sont pas adressés par ce suivi.
