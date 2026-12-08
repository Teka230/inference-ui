# Inference UI — Contrats & Invariants (IUI-1)

## 1. Quatre objets fondamentaux (cardinalité N:M, jamais 1:1 forcé)

| Objet | Contrat | Responsabilité |
| --- | --- | --- |
| Graphe d'interaction | `InteractionGraph` | Structure DAG causale, branches, révisions, journal d'événements et snapshots de contexte. |
| Exécution d'inférence | `InferenceRunReference` | Référence locale d'une exécution réelle pilotée par Inference Connect (`executionId`, `status`, `lastExecutionSeq`, cible optionnelle de surface). |
| Surface interactive | `SurfaceReference` | État et descripteur d'une interface interactive (`component-based`, `declarative`, `code-based`), avec révision propre. |
| Artefact | `ArtifactReference` | Résultat produit (`code`, `document`, `image`, `file`, `data`, `other`), hash/attribution et provenance. |

Une même `Branch` peut contenir `0..N` surfaces, `0..N` runs et `0..N` artefacts. Un seul `InteractionNode` (`inference_dispatch`) peut déclencher `0..N` `InferenceRunReference` simultanés. Une `SurfaceReference` peut évoluer sans créer de `chat_turn` ni d'`InferenceRunReference`.

---

## 2. Les 10 contrats exportés (`src/contracts.ts`)

1. `InteractionGraph` (`inference-ui/v1`)
2. `InteractionNode` (`interaction-node/v1`) — `chat_turn` est un `InteractionNodeKind` parmi 10 (`root`, `chat_turn`, `surface_mutation`, `surface_projection`, `inference_dispatch`, `approval_request`, `approval_decision`, `artifact_emission`, `convergence`, `system_note`).
3. `InteractionEdge` (`interaction-edge/v1`) — arêtes causales (`sequence`, `branch_fork`, `convergence_input`) vs arête informationnelle non causale (`reference`).
4. `Branch` (`branch/v1`) — possède `originNodeId`, `headNodeId`, `revision`, `contextScopeId`, `nativeSessionBinding` (`none | ephemeral | attached`) et `lastError`.
5. `InteractionEvent` (`interaction-event/v1`) — union discriminée de 11 événements ordonnés (`seq` strictement consécutif, horodatage, `actor`, `causationEventId?`).
6. `ContextSnapshot` (`context-snapshot/v1`) — ancêtres causaux résolus, branches incluses, branches sœurs explicitement exclues, références triées, digest SHA-256 canonique.
7. `ContextReference` (`context-reference/v1`) — référence typée (`node | surface | artifact | run | external`) avec `branchId`, `role` (`ancestor | convergence_source | attached`) et `provenanceNodeId`.
8. `InferenceRunReference` (`inference-run-ref/v1`) — aligné 1:1 sur les 9 états `State` d'Inference Connect (`created`, `authorizing`, `running`, `awaiting_approval`, `cancelling`, `disconnected`, `completed`, `failed`, `cancelled`) + liaison optionnelle `(targetSurfaceId, targetSurfaceRevision)`.
9. `SurfaceReference` (`surface-ref/v1`) — porte `mode` et `descriptor` discriminé :
   - `component-based`: `{ mode: 'component-based', componentId, props }`
   - `declarative`: `{ mode: 'declarative', dialect, spec }` (ex. A2UI-compatible)
   - `code-based`: `{ mode: 'code-based', runtime, sandboxPolicy, entryRef, digest? }`
10. `ArtifactReference` (`artifact-ref/v1`) — lie `branchId`, `sourceNodeId`, `executionId`, `nativeTurnRef`, `sha256`, `origin` et `provenance`.

---

## 3. Matrice des invariants QA (INV-01 à INV-10)

| ID | Invariant | Mécanisme d'application dans le code |
| --- | --- | --- |
| **INV-01** | Aucun contexte ne fuit entre branches sœurs | `resolveAncestors()` ne remonte que les arêtes causales (`sequence`, `branch_fork`, `convergence_input`) ; `buildContextSnapshot()` rejette un nœud hors lignée (`CONTEXT_ISOLATION_VIOLATION`) et liste explicitement `excludedSiblingBranchIds`. |
| **INV-02** | Une convergence ne détruit aucun historique | `branch_converged` ajoute un nœud `convergence` et des arêtes `convergence_input` sur la branche cible (existante ou nouvelle) sans modifier `headNodeId`, `nodes`, `surfaces`, `artifacts` ni `status` des branches sources. |
| **INV-03** | Deux inférences peuvent évoluer indépendamment | Chaque `InferenceRunReference` a son propre `executionId`, `status`, `lastExecutionSeq`, `pendingApproval` et `outputText`. Des deltas ou approbations entrelacés n'affectent pas les runs frères. |
| **INV-04** | Une erreur sur une branche ne bloque pas les autres | Une transition `failed` ou un `branch_status_changed` (`failed`) ne modifie que la branche concernée ; les branches sœurs et leurs runs/surfaces restent actifs. |
| **INV-05** | Une mutation d'interface ne déclenche pas forcément une inférence | `mutateSurface()` / `surface_mutated` (sans `sourceRunId`) met à jour `surface.state` et `surface.revision` sans créer d'`InferenceRunReference`. |
| **INV-06** | Une réponse tardive ne modifie pas la mauvaise surface | `surface_mutated` avec `sourceRunId` vérifie : run non terminal (`TERMINAL_RUN`), même `branchId` et `targetSurfaceId` (`SURFACE_TARGET_MISMATCH`), `activeRunId` et `targetSurfaceRevision === surface.revision` (`STALE_SURFACE_UPDATE`). |
| **INV-07** | Chaque résultat possède une provenance identifiable | Chaque nœud, branche, surface, run et artefact porte `provenance` (`graphId`, `branchId`, `nodeId`, `runId?`, `sourceBranchIds?`, `sourceNodeIds?`, `actor`, `eventId`, `eventSeq`, `at`), inspectable via `traceProvenance()`. |
| **INV-08** | Une interaction concurrente ne provoque pas de perte d'état | Contrôle de révision optimiste (OCC) sur `expectedGraphRevision`, `expectedBranchRevision`, `expectedSurfaceRevision` (`REVISION_CONFLICT`), commits atomiques multi-événements et isolation par `structuredClone` à chaque lecture/écriture. |
| **INV-09** | Le replay ne déclenche pas de nouvelle exécution externe | `replayEvents()` est une fonction pure ; `InteractionRuntime.replay()` reconstruit l'état depuis `events` sans notifier les abonnés ni invoquer de port externe. |
| **INV-10** | Une branche logique n'est pas nécessairement une session native du provider | `Branch.nativeSessionBinding` supporte `mode: 'none' | 'ephemeral' | 'attached'` ; les runs d'une même branche peuvent cibler différents connecteurs/modèles sans session native commune. |

## 4. IUI-5C — Agent Universe et steering (additif)

`AgentUniverse` adresse sans les recopier les objets du graphe existant. Les identifiants de `surface`, `branch` et `artifact` renvoient à leurs références canoniques; `workspace` possède un `InteractionRuntime`. `canvas` et `window` sont logiques, et `conversation` projette les nœuds `chat_turn` d'une branche.

`SteeringEnvelope` porte `actor`, `targetId`, `intent`, `action`, `expectedRevision`, `contextRefs`, politique d'autorisation, `correlationId` et `constructionLevel` optionnel. Les grants sont limités à un acteur, objet, ensemble d'actions, périmètre et mode `manual | shared | autonomous`. Un acteur agent ne peut pas émettre de grant. Les sélections identifient un sélecteur déclaratif et la révision de surface observée; une mutation utilise les gardes OCC du runtime.

Le journal d'adressage et les résultats de primitives séparent `simulated` des décisions `qualified`. `connect`, composition par moteur de layout, suppression effective, invocation externe, abonnement durable et checkpoint durable restent déclarés/refusés (`DECLARED_ONLY`). Le journal de l'univers et les grants ne sont pas encore restaurés par SQLite; INV-09 reste garanti pour le replay du graphe existant.
