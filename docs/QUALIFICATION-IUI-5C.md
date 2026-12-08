# Qualification IUI-5C-Q — primitives de l'AgentUniverse

**Verdict IUI-5C-Q : GO pour les primitives fonctionnelles en mémoire.** Le typecheck strict et la suite de tests passent. Ce verdict ne qualifie pas la durabilité de l'univers : elle relève d'IUI-5D.

## Vérifications exécutées

Depuis le worktree `inference-ui-iui-5c`, branche `codex/iui-5c-agent-native-universe`, commit de base `9ff5f3d` :

| Commande | Résultat observé |
| --- | --- |
| `npm install --save-dev typescript@^5.9.3 @types/node@^22.19.0` | **PASS**, installation locale sans dépendance de production; lockfile créé. |
| `npm run typecheck` | **PASS**, TypeScript strict sur `src/`, `examples/` et `tests/`. |
| `npm test` | **PASS**, 39 tests, 0 échec. |

Le test E2E de l'écosystème, le serveur Explorer et le test d'intégration Registry ont utilisé des ports loopback dans cette session. Aucun échec `ENOTFOUND` ni `listen EPERM` n'a bloqué les vérifications.

## Primitives fonctionnelles qualifiées

Le scénario `tests/universe-qualification.test.ts` vérifie :

- objets adressables (workspace, surfaces et sélections) associés au graphe et à une provenance;
- proposition agent marquée `simulated`, appliquée seulement après approbation humaine;
- grants ciblés par acteur, objet, action, scope et mode; un agent ne peut pas émettre un grant;
- synchronisation de la révision de surface avec `InteractionRuntime` après modification d'une sélection;
- isolation des branches sœurs : la surface de l'une n'apparaît pas dans l'autre;
- refus `STALE_SURFACE_UPDATE` lorsque la révision attendue est périmée, sans écraser l'état courant;
- rejeu déterministe du graphe et reconstruction des objets, grants et propositions depuis le journal en mémoire, sans nouvel appel à l'adaptateur simulé.

Les erreurs de types révélées par la première exécution ont été corrigées sans relâcher le mode strict ni affaiblir les tests. `AgentUniverse.steer()` conserve le type du résultat de l'opération; l'approbation d'une proposition de surface expose explicitement le résultat `AgentProposal | AddressableObject`. Les types `Invocation` de l'E2E sont importés depuis Inference Connect, sans alias `any`. Les définitions locales de `node:sqlite` ont été retirées au profit des types Node natifs.

## Hors périmètre IUI-5C-Q : persistance de l'univers

`InteractionRuntime` et `SqliteEventStore` persistent le graphe et son journal d'interaction. Les objets adressables, relations d'univers, grants, révocations, propositions et révisions d'univers restent en mémoire dans `AgentUniverse`. Leur disparition au redémarrage est une limite connue, reportée à IUI-5D; elle ne constitue ni un échec des primitives qualifiées ici ni une preuve de durabilité.

Ce rapport ne qualifie donc pas la restauration de l'environnement de travail après fermeture du processus. IUI-5D devra la prouver indépendamment, notamment pour le périmètre exact des grants, les révocations, les décisions de propositions, l'intégrité des références croisées et l'absence d'effet externe au replay.

## Commandes de reproduction

```sh
cd /Users/teka/TKProjets/.worktrees/inference-ui-iui-5c
npm install
npm run typecheck
npm test
```
