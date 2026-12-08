# ADR-019 — Décision humaine d'un checkpoint de steering

- **Statut** : Accepté (IUI-12)

## Contexte

L'Explorer montrait les steerings sans permettre à un humain de trancher un checkpoint ouvert. Le moteur savait déjà enregistrer une reprise ou un refus sans exécuter l'action suspendue.

## Décision

1. L'Explorer affiche chaque checkpoint ouvert : agent, intention, objet ciblé et action suspendue. Les boutons envoient `resume` ou `reject` à `POST /api/steerings/:id/decision`.
2. Cette route transmet la chaîne reçue à `decideSteeringCheckpoint`. Elle ne classe pas les transitions autorisées et n'exécute pas l'action du checkpoint.
3. Le moteur n'accepte la décision que d'un humain, sur un checkpoint encore ouvert, et seulement si la cible a la révision capturée à l'ouverture du checkpoint. Sinon il refuse, notamment par `INVALID_CHECKPOINT` ou `STALE_CHECKPOINT`.
4. Une décision acceptée est journalisée une seule fois. Une seconde décision n'ajoute pas d'événement `steering_checkpoint_decided`. La reprise et le refus laissent l'action suspendue inexécutée.
5. `invoke` reste un refus `DECLARED_ONLY`. `POST /api/universe` reste refusé.

## Conséquences

Un redémarrage retrouve la décision et l'objet que l'action suspendue visait. Un checkpoint ouvert avant ce lot, sans révision capturée, reste décidable : l'ancien journal ne devient pas périmé rétroactivement.
