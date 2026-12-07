# ADR-006 — Ponts en lecture/exécution vers Inference Registry et Inference Connect

- **Statut** : Accepté (IUI-2)

## Contexte

Inference UI doit interagir avec `inference-registry` (découverte et compatibilité) et `inference-connect` (exécution réelle) sans modifier ces deux dépôts, sans introduire de dépendance npm et sans créer d'autorité concurrente.

## Décision

1. **RegistryBridge (`src/registry-bridge.ts`)** :
   - Encapsule un `RegistryPort` (avec adaptateur HTTP loopback par défaut `createHttpRegistryPort` supportant `POST /v1/catalog/search` et `POST /v1/match`).
   - Expose uniquement `checkCompatibility()` et `verifyProfileEligible()` (fail-closed) : ne classe pas, ne choisit pas de fournisseur et ne modifie aucun profil.
2. **ConnectBridge & Context Projector (`src/connect-bridge.ts`)** :
   - `projectContextSnapshotToConversation()` projette un `ContextSnapshot` isolé (INV-01) vers le contrat `ConversationContext` (IC-3C2 : paires alternées `user`/`assistant`, max 128 messages, max 262 144 octets UTF-8, rapport explicite des pertes).
   - `createConnectBridge()` pilote `start`, `stream`, `decide`, `interrupt`, `reconcile`, `release` via `ConnectExecutionPort` sans jamais fabriquer localement d'`approval_decided` ni de `cancelled`, et protège les surfaces par les gardes INV-06.

## Conséquences

- Les trois briques restent découplées par contrats explicites et testables avec des ports simulés en mémoire ou HTTP loopback.
- `runtime.replay()` n'invoque jamais les ponts externes (INV-09).
