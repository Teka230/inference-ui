# ADR-014 — Effets locaux des primitives de l'univers

## Contexte

IUI-5C a déclaré `connect`, `compose`, `remove` et `subscribe` sans leur donner d'effet local. IUI-5D a ajouté le journal `universe_events`; IUI-6 a ajouté les checkpoints de steering. La reprise d'un checkpoint est une décision de contrôle, pas l'exécution de son action suspendue.

## Décision

1. `AgentUniverse` conserve l'autorité des liens typés, de l'ordre déclaratif des surfaces d'un canvas, des tombes et des abonnements durables.
2. Chaque effet est écrit dans `universe_events` dans la transaction SQLite qui entoure l'opération. Aucun stockage supplémentaire ni changement de schéma n'est requis.
3. Le replay reconstruit ces projections sans notifier de listener, appeler d'adaptateur, créer de `chat_turn` ni exécuter d'effet externe. Les listeners sont attachés au processus courant et ne voient que les événements postérieurs à leur attachement.
4. Les humains peuvent appliquer les quatre primitives locales. Les agents peuvent composer ou s'abonner uniquement avec un grant actif correspondant, dans `shared` ou `autonomous`; `manual` reste proposition seule. Les agents ne peuvent ni s'accorder de grant ni franchir les vérifications de workspace, révision et tombes.
5. `connect` et `remove` exigent une invocation humaine distincte. Un checkpoint repris n'exécute pas son action. `invoke` reste `DECLARED_ONLY`.
6. `remove` pose une tombe réversible uniquement par une évolution explicite future; les objets du graphe et les événements antérieurs ne sont pas effacés.

## Conséquences

Un redémarrage restaure exactement ces effets locaux depuis le journal existant. Les liens ne déclenchent aucun adaptateur, l'ordre n'embarque pas de coordonnées, et les abonnements persistés ne constituent pas un bus ni un rejeu de notifications.

## Qualification

Le scénario déterministe IUI-7 couvre écriture, fermeture, restauration en processus distinct, notification uniquement après rattachement d'un listener, refus de `remove` agent sans décision humaine et refus explicite de `invoke`.
