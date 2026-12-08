# ADR-010 — Objets adressables et primitives symétriques

- **Statut** : Accepté (IUI-5C)

## Décision

Le protocole adresse workspace, canvas, window logique, surface, conversation, branche, tool opaque, artefact et sélection. Une sélection référence une surface et sa révision; ses sélecteurs sont déclaratifs (`pointer` ou `slot`). Le steering porte acteur, cible, intention, action, révision attendue, références de contexte, politique, corrélation et niveau de construction optionnel, sans `chat_turn` requis.

Les niveaux configuration, composition et extension n'ajoutent pas de runtime. La proposition d'extension reste un manifeste inspectable, sans exécution. Connect, compose, remove effectif, invoke externe, abonnements persistants et checkpoint complet répondent explicitement `DECLARED_ONLY`.

## Conséquences

La mutation d'une sélection passe par `InteractionRuntime.mutateSurface()` et son contrôle OCC. Les intentions approfondir/comparer/corriger sont des valeurs de steering, pas des primitives séparées.
