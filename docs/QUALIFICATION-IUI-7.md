# Qualification IUI-7

Verdict : GO — critères automatisés satisfaits sur `codex/iui-7-local-primitives`.

| Critère | État |
| --- | --- |
| Liens typés locaux restaurés du journal `universe_events` | PASS — processus seed puis processus restore |
| Ordre déclaratif du canvas restauré | PASS — ordre vérifié après redémarrage |
| Tombes conservées sans effacer le graphe | PASS — deux surfaces tombées, historique des surfaces conservé |
| Abonnements durables restaurés sans notification au replay | PASS — aucun listener livré pendant la restauration |
| Listener courant reçoit uniquement les changements postérieurs à son rattachement | PASS — livraison observée après une composition ultérieure |
| Mode `manual` persiste une proposition sans appliquer l'effet | PASS — propositions compose et subscribe restaurées en pending |
| `invoke` reste refusé explicitement | PASS — `DECLARED_ONLY`, aucun faux succès |
| Reprise de checkpoint IUI-6 inchangée | PASS — reprise conserve le mode, n'exécute pas `remove`; suite IUI-6 existante verte |
| `npm test` | PASS — 51/51 |
| `npm run typecheck` | PASS — code de sortie 0 |
| `npm run example:iui7` | PASS — seed puis restauration dans deux processus |

La qualification couvre les tests automatisés et l'exemple déterministe en deux processus. Aucun parcours UI ou runtime interactif n'est inclus dans ce lot.
