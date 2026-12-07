# IUI-1A — Audit préalable de l'écosystème

Date de l'audit : 2026-12-07.

Périmètre inspecté sans modification :
- `/Users/teka/TKProjets/inference-registry` (+ branches distantes `Teka230/inference-registry`)
- `/Users/teka/TKProjets/inference-connect` (+ branches distantes `Teka230/inference-connect`)
- Vérification d'existence d'un dépôt `inference-ui` (local et GitHub `Teka230`) : **aucun dépôt `inference-ui` préexistant**.

---

## 1. Inference Registry (`inference-registry`)

### État observé
- **Local `main`** : `daea4b6` (`feat: bootstrap evidence-aware inference registry alpha`), `package.json` `0.1.0-alpha.0`, Apache-2.0, `node >=22.16.0`, zéro dépendance npm.
- **Remote `Teka230/inference-registry`** : 21 PRs ouvertes (`feat/ir-2a-discovery-sdk` à `feat/ir-6c-explorer-demo`, dernier commit observé sur `feat/ir-6c-explorer-demo` : `2a2be91`).
- **Tests locaux sur `main`** : `20/20` tests passés (`npm test`).

### Contrats & Responsabilités
- **Taxonomie** (`schemas/taxonomy.json`) : 89 capacités réparties sur 10 domaines (`input.*`, `output.*`, `model.*`, `execution.*`, `session.*`, `tool.*`, `agent.*`, `resource.*`, `security.*`, `observability.*`), distinguant `model`, `access`, `harness`, `transport`, `profile`.
- **Profils scopés** (`schemas/inference-profile.schema.json`, `inference-profile/v1`) : séparent `support` (`native | emulated | unsupported | unknown`), `availability`, `authorization`, `qualification` (`passed | failed | untested | stale`), `constraints`, et `evidence` liée à `scope.fingerprint`.
- **Scope exact** : `{ engineId, connectorId, engineVersion, protocolVersion, providerId, modelId, profileId, accountRef, consumerRef, workspaceRef, sessionRef, fingerprint }`.
- **Évolution IR-2..IR-6 (sur les branches distantes)** :
  - `Snapshot` & `ResourceDescriptor` (`IR-3A`), `SnapshotStore` SQLite (`IR-3B`), `resolveSnapshots` (`IR-3C`).
  - `compareCatalog` (`IR-4A`), `searchCatalog` (`IR-4B`, `compatibility-search/v1` retournant `eligible | candidate | unknown | excluded`), API HTTP locale `POST /v1/catalog/compare` et `POST /v1/catalog/search` (`IR-4C`).
  - Pont MCP lecture seule (`IR-5A/5B`: `registry_taxonomy`, `registry_compare`, `registry_search`), Explorer UI (`IR-6A/6B/6C`).

### Limites & Contraintes d'intégration pour Inference UI
1. **Lecture seule / non décisionnaire** : le Registry filtre et qualifie la compatibilité, il ne choisit ni ne classe les moteurs pour l'orchestrateur et n'octroie aucune autorisation d'exécution.
2. **Preuves expirables** : `match()` et `searchCatalog()` exigent des preuves non expirées (`contract_test | live_probe | observation`) au même `scopeFingerprint`.
3. **Contrainte IUI-1** : Inference UI ne doit référencer les capacités/profils que par identifiant opaque (`profileRef`, `requiredCapabilities`, etc.) et laisser le Registry autoritaire sur la découverte.

---

## 2. Inference Connect (`inference-connect`)

### État observé
- **Local `main`** : `6d701dc` (`feat: define IC-0 execution contracts and lifecycle invariants`), `package.json` `0.1.0-alpha.0`, Apache-2.0, `node >=22.16.0`, zéro dépendance npm.
- **Remote `Teka230/inference-connect`** : 18 PRs ouvertes (`feat/ic-1a-connector-sdk` à `feat/ic-3d2-ollama-embeddings`, dernier commit observé sur `feat/ic-3d2-ollama-embeddings` : `ba381d5`).
- **Tests locaux sur `main`** : `11/11` tests passés (`npm test`).

### Contrats & Mécanismes clés observés
- **Contrats d'exécution** (`src/contracts.ts`) :
  - `ConnectorDescriptor` (`connector/v1`), `Activation` (`activation/v1`), `Binding` (`execution-binding/v1`), `UseContext`, `UsagePolicy` (`usage-policy/v1`), `Invocation` (`invocation/v1`), `Receipt` (`execution-receipt/v1`), `Approval` (`approval/v1`), `Artifact` (`artifact/v1`), `Conversation` (`conversation/v1`).
  - **9 Ports** : `discovery | activation | invocation | events | session | approval | control | artifact | usage`.
- **Machine à états & Cycle de vie** (`src/lifecycle.ts`) :
  - États : `'created' | 'authorizing' | 'running' | 'awaiting_approval' | 'cancelling' | 'disconnected' | 'completed' | 'failed' | 'cancelled'`.
  - Séquences strictement consécutives (`event.seq === current.seq + 1`), états terminaux immuables (`completed | failed | cancelled`).
- **Streaming** (`src/execution-manager.ts` sur branches `feat/ic-core-qualification-stream`..`ic-3d2`) :
  - `manager.stream(id, signal)` est un générateur asynchrone pull-based, **mono-consommateur** (`r.busy` lock), sans rétention automatique des événements.
  - Une fermeture anticipée de l'itérateur marque l'exécution `disconnected` (et non `cancelled`).
- **Approbations** :
  - `approval_required` suspend le flux (`awaiting_approval`), lié à un `executionId` et `nativeRequestRef`, avec `expiresAt` vérifié.
  - `decide(id, approvalId, decision, signal)` acquitte l'envoi de la décision mais ne fabrique pas d'événement local : seul l'événement acquitté (`approval_decided`) fait repartir la machine à états.
- **Annulation & Réconciliation** :
  - `cancel_requested` fait passer à `cancelling` sans être terminal ; `cancelled` requiert l'acquittement distant.
  - `disconnected` bloque tout redémarrage silencieux et impose `reconciled` avec observation distante explicite (une approbation distante ne peut pas être reconstruite localement si absente/expirée).
- **Contexte & Sessions** (`feat/ic-3c2-conversation-context` et `IC-0`) :
  - `ConversationContext` (`{ system?, history? }`) est possédé par l'appelant (`caller-owned`) et explicitement décrit comme *"never an assertion of a native provider session"*.
  - `SessionPort` (`read`, `resume`) est optionnel (ex. ACP peut continuer sans port `session` lisible).

### Limites & Contraintes d'intégration pour Inference UI
1. **Pas de store durable ni de buffer de replay dans `execution-manager.ts`** : Inference Connect ne stocke pas l'historique produit ; Inference UI doit donc posséder le graphe d'interaction, son journal d'événements et ses snapshots de contexte.
2. **Mono-consommateur et verrou `r.busy`** : un seul stream actif par `executionId`, et le contrôle concurrent (`decide`/`interrupt`) pendant un stream actif est une limite connue d'IC-CORE.
3. **Séparation stricte Branche ↔ Session native** : `Invocation.conversation` est construit côté appelant ; une `Branch` logique d'Inference UI doit donc assembler son `ContextSnapshot` isolé à partir des ancêtres causaux du graphe, sans supposer qu'une session native existe chez le provider (INV-10).
4. **Aucune modification autorisée** : Inference UI modélise `InferenceRunReference` et les transitions compatibles avec `State` et `ExecutionEvent` d'Inference Connect sans toucher à `inference-connect`.
