# ADR-007 — Event store SQLite natif (`node:sqlite`)

- **Statut** : Accepté (IUI-2)

## Contexte

Le cœur IUI-1 sérialise et restaure un graphe complet en mémoire. Pour la durabilité locale sans dépendance externe (cohérent avec `IR-3B` `snapshot-store.ts` dans `inference-registry`), un stockage transactionnel append-only du journal `InteractionEvent` et de ses checkpoints est nécessaire.

## Décision

1. Utiliser le module natif `node:sqlite` (`DatabaseSync`) avec tables `STRICT` (`graphs`, `events`, `checkpoints`), `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=2000`, `PRAGMA journal_mode=WAL` (hors `:memory:`), et versionnage `PRAGMA user_version=1`.
2. Chaque événement est stocké avec son `checksum` SHA-256 canonique et un séquencement contigu (`PRIMARY KEY (graph_id, seq)`), avec contrôle de révision optimiste `expectedLastSeq` (`REVISION_CONFLICT`, INV-08).
3. `loadGraph()` rejoue systématiquement les événements vérifiés via `replayEvents()` (INV-09) et vérifie la cohérence avec l'éventuel checkpoint (`INTEGRITY_ERROR` en cas de divergence ou d'altération).

## Conséquences

- Zéro dépendance npm supplémentaire.
- Détection déterministe des corruptions ou modifications hors contrat en base.
