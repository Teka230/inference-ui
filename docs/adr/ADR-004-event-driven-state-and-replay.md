# ADR-004 — Architecture event-driven, garde de révision et replay pur

- **Statut** : Accepté (IUI-1)

## Contexte

Plusieurs branches et plusieurs `InferenceRunReference` évoluent de manière asynchrone, parfois sans nouvelle action utilisateur. Une réponse tardive d'une inférence ne doit jamais écraser une surface déjà modifiée par l'utilisateur ou réaffectée à un autre run (INV-06), et le replay doit être strictement déterministe sans relancer d'effets externes (INV-09).

## Décision

1. **Journal append-only** : toute mutation passe par `InteractionEvent` (`seq === graph.revision + 1`), réduite par la fonction pure `applyEvent(graph, event)`.
2. **Event bus** : `InteractionRuntime.subscribe(listener)` diffuse les événements validés aux observateurs (ex. projection UI future) après commit atomique.
3. **Contrôle de révision optimiste (OCC)** : `expectedGraphRevision`, `expectedBranchRevision`, `expectedSurfaceRevision` rejettent les écritures concurrentes obsolètes (`REVISION_CONFLICT`, INV-08).
4. **Garde contre les réponses tardives (INV-06)** : une mutation de surface portée par `sourceRunId` échoue si le run est terminal (`TERMINAL_RUN`), cible une autre branche/surface (`SURFACE_TARGET_MISMATCH`), ou si `surface.revision` / `surface.activeRunId` a divergé (`STALE_SURFACE_UPDATE`).
5. **Replay pur (INV-09)** : `replayEvents()` et `runtime.replay()` ne notifient aucun abonné et n'appellent aucun port externe.

## Conséquences

- État auditable, sérialisable avec checksum SHA-256 et vérifiable par replay.
- Toute dérive entre l'état sérialisé et le journal d'événements est détectée à la restauration (`INTEGRITY_ERROR`).
