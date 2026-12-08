# ADR-013 — Steering contextuel et plafond d'autonomie

- **Statut** : Accepté (IUI-6)

## Contexte

ADR-009 définit le steering ponctuel et l'autorité des grants. ADR-012 rend l'AgentUniverse durable dans le journal `universe_events`. Il manque un objet durable qui relie un agent, une cible révisionnée, une intention et un mode demandé à un grant existant.

## Décision

1. `ContextualSteering` est ouvert par un acteur humain et persisté comme événement `steering_opened` dans `universe_events`. Il capture l'agent, la cible et sa révision, l'intention typée (`deepen`, `compare`, `correct`), le mode demandé et effectif, le grant existant, les références de contexte et la corrélation. L'ouverture ne crée aucun `chat_turn`.
2. Le grant reste l'unique autorité. L'ouverture exige un grant actif `modify` de l'agent nommé sur la cible. Le mode effectif est le plus restrictif entre le mode demandé et celui du grant. Chaque application vérifie à nouveau le grant, sa révocation, l'identité de l'agent, la cible et ses révisions.
3. En mode `manual`, une modification devient une proposition durable rattachée au steering; elle ne modifie pas la surface. En modes `shared` et `autonomous`, seule la modification non sensible d'une sélection, permise par le grant et limitée à la cible, s'applique. Le mot `autonomous` n'élargit aucune action.
4. `remove`, `connect`, `create` (y compris une surface proposée par l'agent), `checkpoint` et les demandes de changement de mode ouvrent un checkpoint. L'ouverture suspend l'action et ne change ni le mode ni le grant. Un checkpoint ouvert bloque les actions suivantes de l'agent. Seul un humain peut reprendre ou rejeter; une reprise ne change pas le mode effectif. Un grant révoqué bloque la reprise d'action. L'API `grant()` refuse directement toute tentative d'émission par un agent.
5. Replay reconstruit steerings, propositions et checkpoints depuis `universe_events`. Il n'appelle aucun adaptateur, ne crée aucune interaction ni capacité. Aucun second stockage ni changement de `user_version` n'est introduit.

## Conséquences

- Les événements de steering utilisent les checksums, séquences et transactions du journal existant.
- Une ouverture ou application sur une révision cible périmée échoue fermé.
- Le périmètre IUI-6 implémenté comprend l'ouverture humaine, la modification de sélection non sensible, la proposition manuelle, le checkpoint et sa décision humaine. Les moteurs live, layout, réseau, abonnement durable et Agent Governance Plane restent hors périmètre.
