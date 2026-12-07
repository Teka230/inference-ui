# ADR-002 — Le chat turn comme type d'interaction parmi d'autres

- **Statut** : Accepté (IUI-1)

## Contexte

Si le `chat_turn` est l'unité fondamentale du système, toute action utilisateur (ajuster un filtre dans une surface, approuver une exécution, fusionner deux pistes) finit par être modélisée artificiellement comme un « message ».

## Décision

`chat_turn` est uniquement l'une des variantes de `InteractionNodePayload` (`InteractionNodeKind`), au même titre que :
- `surface_mutation` (`triggerInference: false`, mutation locale sans inférence)
- `surface_projection`
- `inference_dispatch` (`dispatchedRunIds` : `0..N` runs)
- `approval_request` / `approval_decision`
- `artifact_emission`
- `convergence`
- `system_note`

Un `InteractionGraph` complet peut fonctionner de bout en bout sans aucun nœud `chat_turn`.

## Conséquences

- Les interactions UI locales ne polluent pas le contexte d'inférence comme de faux messages utilisateur (INV-05).
- La porte reste ouverte pour fonctionner sans fenêtre de chat, tout en permettant d'ajouter un `chat_turn` à n'importe quel point d'une branche.
