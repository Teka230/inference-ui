# Qualification IUI-LAB-1

Verdict : GO. 64 tests locaux passent, dont les trois du document. Le fichier `tests/ecosystem-e2e.test.ts` ne se charge pas : le checkout voisin `inference-connect` est au milieu d'une fusion. Ce lot ne le modifie pas.

| Critère | Attendu |
| --- | --- |
| Document principal | les paragraphes restent affichés et inchangés |
| Résultat distinct | une surface séparée, visible à côté du passage |
| Deux passages | les deux résultats coexistent |
| Contextes | le snapshot d'un passage exclut l'exploration de l'autre ; l'historique projeté est la paire passage / note |
| Vocabulaire | la page ne parle pas de branche |
| Moteur | aucun nouvel objet de gouvernance |

Le checkout `/Users/teka/TKProjets/inference-ui` ne fait pas partie de ce lot.
