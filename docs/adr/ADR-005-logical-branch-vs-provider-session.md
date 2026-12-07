# ADR-005 — Découplage entre branche logique et session native du provider

- **Statut** : Accepté (IUI-1)

## Contexte

Certains providers possèdent des sessions natives (`Codex`, `Claude`), d'autres sont stateless (`Ollama` / APIs HTTP), et certains agents ACP exposent une continuation sans historique lisible (cf. `AUDIT-IUI-1A`). Lier 1:1 une `Branch` d'Inference UI à une session native empêcherait le multi-modèle, le fork libre ou la convergence non destructive.

## Décision

- `Branch` possède sa propre identité de contexte (`contextScopeId`) et un champ explicite `nativeSessionBinding: { mode: 'none' | 'ephemeral' | 'attached', providerSessionRef, connectorId? }` (INV-10).
- Le contexte soumis à une inférence est dérivé côté Inference UI via `ContextSnapshot` (ancêtres causaux + branches sœurs exclues, INV-01), en cohérence avec `ConversationContext` (`caller-owned`) d'Inference Connect.
- **Autorités préservées** : Inference Connect garde l'autorité sur l'exécution réelle (`executionId`, `State`, `Approval`, `Artifact`); Inference Registry garde l'autorité sur la découverte et la qualification des capacités (`profileRef`).

## Conséquences

- Une branche logique peut orchestrer plusieurs connecteurs/modèles différents successivement ou en parallèle.
- Aucun fallback silencieux ni aucune duplication de la machine d'exécution d'Inference Connect n'est introduit dans Inference UI.
