# Qualification IUI-6 — steering contextuel et autonomie

**Verdict IUI-6 : GO.** Le scénario déterministe est passé dans deux processus Node distincts. Il prouve l'ouverture humaine d'un steering lié à une révision, l'application d'une modification autorisée dans une seule sélection, le plafond partagé imposé par le grant, le checkpoint durable et le refus des actions hors périmètre. `npm test` et `npm run typecheck` passent.

## Autorité et persistance

- `universe_events` reste le seul journal de l'univers. Les événements d'ouverture, de proposition manuelle et de checkpoint réutilisent ses séquences, transactions et checksums.
- Le steering référence le grant humain existant; il n'émet aucune permission. Chaque application vérifie à nouveau l'agent, le grant actif, la cible et les révisions.
- Le mode effectif est plafonné au grant. Une reprise humaine d'un checkpoint ne modifie pas ce mode.
- `InteractionRuntime` reste l'autorité de l'état des surfaces. Le replay reconstruit uniquement l'état; il n'appelle aucun adaptateur, ne crée aucun `chat_turn` et ne déclenche aucun réseau.
- Aucun changement de schéma SQLite ni `user_version` n'est nécessaire.

## Scénario qualifié

Le programme [iui-6-contextual-steering.ts](../examples/iui-6-contextual-steering.ts) démarre un processus seed qui crée deux explorations, émet un grant `modify` partagé sur une sélection, ouvre un steering `correct` en demandant `autonomous`, applique une modification autorisée, refuse l'auto-élévation et l'auto-attribution d'un grant, puis ouvre un checkpoint sensible. Ce processus ferme la base.

Un second processus restaure le steering avec son intention, son mode effectif `shared` et son checkpoint toujours `open`. Il vérifie que la modification reste bloquée, que l'autre exploration demeure isolée, que le grant n'a pas changé et qu'aucun tour de chat n'a été ajouté. Des tests dédiés couvrent aussi le mode `manual` (proposition persistée sans application), l'ouverture périmée et le grant révoqué après reprise humaine.

## Preuves exécutées

| Vérification | Résultat observé |
| --- | --- |
| `npm run typecheck` | **PASS**, TypeScript strict. |
| `npm test` | **PASS**, 48 tests, 0 échec. |
| `npm run example:iui6` | **PASS**, seed et restauration dans deux processus distincts. |

Ces preuves qualifient le noyau et le scénario déterministe. Elles ne qualifient pas une interface de steering, une intégration Agent Governance Plane, un connecteur live, un moteur de layout, une invocation réseau ni un abonnement durable; ces capacités restent `DECLARED_ONLY` ou hors périmètre.

## À essayer

**Lancement**

```sh
cd /Users/teka/TKProjets/.worktrees/inference-ui-iui-5c
npm run example:iui6
```

**Parcours** : lancer la commande, puis lire les deux lignes émises, l'une par chaque processus.

**Attendu** : le seed ferme le processus avec une action sensible suspendue; le nouveau processus restaure le même steering et le checkpoint ouvert, sans réseau ni tour de chat.

**Preuve** : commande exécutée avec succès dans ce worktree. Il s'agit d'une preuve runtime du scénario déterministe CLI, pas d'une qualification UI manuelle.
