# ADR-010 — Persistance de l'AgentUniverse

- **Statut** : Accepté (IUI-5D)

## Contexte

ADR-007 conserve le graphe `InteractionRuntime` dans `graphs`, `events` et `checkpoints`, au moyen de `node:sqlite`, de tables `STRICT`, du checksum SHA-256 canonique, de transactions `BEGIN IMMEDIATE` et de WAL hors mémoire. IUI-5C a ajouté l'adressage au-dessus du graphe, avec un journal en processus séparé. La durabilité du graphe ne rend pas les objets, grants et propositions de l'univers durables.

## Décision

1. `InteractionEvent` reste l'autorité du graphe, de ses branches, surfaces, runs, artefacts et événements d'interaction.
2. `AgentUniverse` conserve l'autorité de ses objets adressables, relations, grants et révocations, propositions et révisions. Son journal est stocké dans `universe_events`, table SQLite `STRICT` distincte des événements d'interaction.
3. La base évolue de `PRAGMA user_version=1` à `2` par une migration additive. Une base v1 reste ouvrable et conserve son journal de graphe; les versions inconnues échouent avec `INTEGRITY_ERROR`.
4. Les deux journaux partagent la même connexion et le même `BEGIN IMMEDIATE` lors d'une opération composée. Une surface n'est pas durable si son écriture graphique et sa projection adressable ne peuvent pas être validées ensemble.
5. Chaque événement d'univers porte un checksum SHA-256 du JSON canonique. Le replay reconstruit uniquement l'état; il ne rappelle aucun adaptateur et ne déclenche aucun effet externe.
6. La restauration rejoue les deux journaux puis vérifie leurs références croisées. Une référence absente ou divergente échoue fermé, sans retirer le grant concerné ni élargir le périmètre d'accès.
7. Les révocations et les décisions sont des événements durables. Une proposition de surface fondée sur une révision du graphe dépassée devient `stale` et ne peut pas être appliquée.

## Conséquences

- Une application restaure l'univers par `AgentUniverse.restore(store)` après ouverture du `SqliteEventStore`.
- Les grants conservent leur acteur, objet, actions, scope, mode, émetteur et statut de révocation. L'autorisation ignore les grants révoqués.
- `InteractionRuntime` reste la source de vérité des surfaces. L'univers valide l'identité et la révision des surfaces adressables au redémarrage.
- Les listeners et sessions d'adaptateur restent en processus et ne sont pas restaurés. Le replay n'exécute pas de modèle, MCP, réseau ou outil.
