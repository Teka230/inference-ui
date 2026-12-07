# ADR-008 — Projection DAG en lecture seule et Explorateur local

- **Statut** : Accepté (IUI-3)

## Contexte

Pour rendre l'espace d'interaction non linéaire observable et manipulable sans retomber dans un chatbot linéaire, une couche de projection et une interface locale sont nécessaires, tout en préservant la séparation stricte entre le cœur headless (`InteractionGraph`, `InteractionRuntime`) et sa représentation visuelle.

## Décision

1. **Projection pure (`src/projection.ts`)** :
   - `projectGraph()` calcule un layout DAG déterministe (`laneIndex` × profondeur topologique `depth`) et des résumés lisibles sans jamais stocker de coordonnées `(x, y)` ni de viewport dans `InteractionGraph`.
   - `projectBranchWorkspace()` expose l'isolation des contextes (`includedBranchIds` vs `excludedSiblingBranchIds`, **INV-01**), les surfaces (`component-based`, `declarative`, `code-based`), les runs, les artefacts et la timeline.
   - `projectToReactFlow()` fournit un adaptateur pur sans dépendance React.
2. **Gateway loopback + SSE (`src/explorer-server.ts`)** :
   - `InteractionRuntime` (+ `SqliteEventStore`) reste l'unique autorité. Le navigateur ne maintient aucun shadow state métier et envoie des mutations protégées par OCC (`expectedSurfaceRevision` / `expectedBranchRevision`, **INV-08**).
   - Sécurité alignée sur `inference-registry` (`IR-6A`) : bind `127.0.0.1`, CSP stricte (`default-src 'none'`), rejet cross-site, header custom `x-iui-explorer: 1`, SSE sur `/api/events`.
3. **Client vanilla (`explorer/`)** :
   - HTML/CSS/JS sans build ni dépendance, rendu DOM uniquement via `createElement` / `createElementNS` / `textContent` (aucun `innerHTML`, `eval`, ni stockage navigateur).
   - Les surfaces `code-based` sont affichées en métadonnées uniquement (aucune exécution sandbox).

## Conséquences

- Le cœur IUI-1/IUI-2 reste 100 % indépendant du rendu.
- L'explorateur peut tourner aussi bien avec un dispatcher simulé (testant `INV-06` et les approbations) qu'avec le vrai `ExecutionManager` + `createOllamaConnector` (`npm run explorer:ollama`).
