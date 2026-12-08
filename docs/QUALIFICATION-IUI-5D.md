# Qualification IUI-5D — persistance de l'AgentUniverse

**Verdict IUI-5D : GO.** Le graphe et l'univers sont restaurés depuis leurs journaux distincts après fermeture complète du processus. Les tests prouvent la restauration des objets et révisions, des relations, des grants avec leurs champs exacts, des révocations et des statuts de propositions. Les contrôles d'intégrité refusent une référence croisée manquante ou un journal altéré; une écriture composée interrompue ne laisse aucun état partiel à recharger.

## Autorité et mécanisme

- `InteractionEvent` reste l'autorité du graphe, des branches et surfaces. Il est stocké dans les tables existantes `graphs`, `events` et `checkpoints`.
- Le journal d'univers est séparé dans la table SQLite `universe_events` (`STRICT`) et restaure les objets adressables, leurs relations et révisions, les grants/révocations et les propositions/décisions.
- `user_version=1` migre de façon additive vers `2`; le test conserve un graphe v1 existant. Les versions inconnues restent refusées par `INTEGRITY_ERROR`.
- Les événements des deux journaux partagent une transaction `BEGIN IMMEDIATE` pour les opérations composées. Chaque événement d'univers porte un checksum SHA-256 calculé sur son JSON canonique.
- `AgentUniverse.restore(store)` rejoue les journaux sans appeler d'adaptateur, puis valide les références workspace/graph/branch/surface/grant. Une référence absente ou divergente échoue fermé.
- Une proposition de surface fondée sur une révision du graphe dépassée devient `stale`; une décision et une révocation persistées restent définitives au redémarrage.

Le nouveau contrat est décrit dans [ADR-012](adr/ADR-012-persistent-agent-universe.md). ADR-007, ADR-009, ADR-010 et ADR-011 restent inchangés.

## Preuves exécutées

Depuis la branche `codex/iui-5d-persistent-universe` :

| Vérification | Résultat observé |
| --- | --- |
| `npm run typecheck` | **PASS**, TypeScript strict. |
| `npm test` | **PASS**, 44 tests, 0 échec. |
| `npm run example:iui5d` | **PASS**, processus seed fermé puis nouveau processus Node ayant restauré et repris une modification autorisée. |
| `git diff --check` | **PASS**. |

Les tests de `tests/universe-persistence.test.ts` couvrent un workspace à plusieurs branches/surfaces, ses relations logiques, la révision restaurée, le périmètre exact des grants, la reprise d'une action autorisée, la révocation, un agent sans grant, les propositions approuvée/rejetée/périmée, l'absence d'effet adaptateur au replay, l'interruption d'une écriture composée, la migration v1→v2, la référence graph absente et le checksum du journal d'univers.

L'interruption est injectée par un trigger SQLite qui fait échouer l'écriture d'un objet après l'événement de surface du graphe. Après fermeture et réouverture, aucun des deux journaux ne présente la surface partielle. Le test d'E2E et les tests loopback historiques passent aussi dans cette session; aucun `ENOTFOUND` ni `listen EPERM` n'a bloqué le verdict.

## Ce qui revient au redémarrage

Reviennent à l'identique depuis la base :

- graphes, branches, surfaces, leurs états et révisions;
- workspace, canvas, fenêtre logique, conversation, outil opaque, sélection et autres objets adressables persistés;
- liens d'autorité, de branche, de surface, de sélection et de fenêtre;
- grants avec acteur, objet, actions, scope, mode, émetteur et statut révoqué;
- propositions avec leur statut `pending`, `approved`, `rejected` ou `stale`.

Les listeners, adaptateurs, processus de modèle, abonnements et fenêtres OS ne sont pas restaurés. Ils ne sont pas nécessaires pour restaurer l'état métier; le replay n'exécute aucun appel externe.

## Reproduction

```sh
cd /Users/teka/TKProjets/.worktrees/inference-ui-iui-5c
npm install
npm run typecheck
npm test
npm run example:iui5d
```
