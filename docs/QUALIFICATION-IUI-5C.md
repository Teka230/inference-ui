# Qualification IUI-5C — Agent-Native Universe

**Verdict : NO GO** pour une qualification complète de l'univers agent-native. Le chemin en mémoire du scénario principal est qualifié; la persistance durable de l'univers et la validation TypeScript restent des critères non satisfaits.

## Commandes et résultats

Exécutées depuis le worktree `inference-ui-iui-5c` :

| Commande | Résultat |
| --- | --- |
| `npm test` | **PASS**, 39 tests, 0 échec. Inclut les tests IUI-1 à IUI-3 et le scénario IUI-5C. |
| `node --experimental-strip-types --test tests/universe-qualification.test.ts` | **PASS**, 2 tests, 0 échec. |
| `node --experimental-strip-types examples/iui-5c-agent-universe.ts` | **PASS**; proposition `simulated`, approbation/surface `qualified`, replay graph revision 4. |
| `npm run typecheck` | **NON EXÉCUTABLE** : `tsc: command not found`. Aucun outil ou package n'a été installé. |
| `git diff --check` | **PASS**. |

Le test E2E existant cherchait les dépôts Inference Connect/Registry uniquement à côté du checkout primaire. Il résout désormais les deux dispositions de checkout sans modifier ces dépôts; ses faux endpoints Ollama restent locaux au test.

## Qualification observée

- Deux branches d'exploration sont créées dans un workspace; une surface de comparaison est proposée par un adaptateur déterministe puis appliquée seulement après décision humaine.
- La surface et sa sélection sont adressables avec type, révision, provenance et grants. Une modification de slot fait évoluer la révision via `InteractionRuntime.mutateSurface()` sans `chat_turn` ni appel externe.
- L'exploration sœur reçoit ensuite sa propre surface. La révision et l'état de la surface de comparaison ne changent pas.
- Le grant agent est limité à la sélection et à `modify`. Une tentative agent d'émettre un grant est rejetée et journalisée. La surface et la sélection n'apparaissent pas dans la branche sœur.
- La révision périmée est refusée (`STALE_SURFACE_UPDATE`) et l'état demeure celui de la mutation courante.
- Le replay du graphe et la reconstruction en processus des projections adressables donnent le même état; le compteur du simulateur ne change pas au replay.
- Les sorties préécrites sont marquées `simulated`; autorisation, application, garde OCC, isolation et replay sont marqués/traités comme `qualified`.

## Primitives uniquement déclarées ou partielles

- `connect` : pas de source de données ni d'appel à Inference Connect depuis le protocole.
- `compose` : pas de layout engine; le canvas et les descripteurs déclaratifs existent sans arrangement moteur.
- `remove` : aucun retrait effectif; il faut encore un flux complet de demande puis décision humaine.
- `invoke` : pas d'appel à un outil réel ou réseau.
- `subscribe` : listeners en processus seulement; pas de durabilité ni bus réseau.
- `checkpoint` : la décision humaine de proposition est présente, mais pas de primitive checkpoint durable qui bloque/reprend toutes les actions sensibles.
- `extension` L3 : manifeste inspectable seulement; aucun comportement généré n'est exécuté.
- Création de fenêtres OS, rendu système et exécution de fenêtres ne sont pas fournis; `window` désigne un viewport logique.

Ces actions refusent explicitement `DECLARED_ONLY` quand une opération effective est demandée. Elles ne rapportent pas un succès simulé.

## Écart bloquant / risques

`InteractionRuntime` et `SqliteEventStore` persistent/rejouent les objets IUI existants. `AgentUniverse` conserve cependant son registre adressable, ses grants, ses propositions et son journal dans des structures en mémoire. Un redémarrage ne restaure donc pas l'ensemble workspace + grants + objets adressables depuis SQLite. Cette différence est incompatible avec la persistance attendue pour l'univers partagé et empêche un verdict GO.

La compilation stricte n'a pas été vérifiée dans cet environnement (`tsc` absent). Le rapport ne transforme pas ce manque d'outil en PASS.

## Portée

Aucun MCP, navigateur, modèle externe ou service Ollama n'a été appelé. Le test E2E complet emploie les ports et endpoints mockés déjà présents dans le dépôt. Aucun changement n'a été fait à `explorer/`, aux dépôts voisins ou au checkout primaire.
