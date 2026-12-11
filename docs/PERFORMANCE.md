# Mesures de performance

Comparaison du commit `d338385` avec l'intégration des lectures groupées,
du curseur JDBC, des lots d’écriture et de la file d’attente du pool.
Les deux processus utilisent StarMade-Decoder 2.2.0, Node.js 20.20.2,
OpenJDK 24.0.2 et le même pilote HSQLDB. La charge combine la fixture
du dépôt et une table synthétique indexée de 20 000 lignes. Les mesures
écartent deux itérations de chauffe. Un seul démarrage froid est relevé
par processus. Le p95 est indicatif sur les petites séries.

| Poste | Avant p50 / p95 (ms) | Après p50 / p95 (ms) | Facteur p50 |
| --- | ---: | ---: | ---: |
| Démarrage à froid | 2702,861 | 2836,574 | 0.95× |
| Lecture d’entité, cache chaud | 0,020 / 0,047 | 0,020 / 0,076 | 1.02× |
| Lecture d’entité, sans cache | 10,896 / 15,034 | 7,312 / 12,710 | 1.49× |
| 190 entités complètes | 1235,554 / 1269,309 | 29,228 / 40,543 | 42.27× |
| Réserver puis rendre une connexion | 2,253 / 3,090 | 0,279 / 1,401 | 8.07× |
| Transaction vide | 3,642 / 5,104 | 1,997 / 7,101 | 1.82× |
| Scan complet, 20 000 lignes | 1332,632 / 1499,346 | 85,245 / 175,009 | 15.63× |
| Première page de 1 000 lignes sur 20 000 | 1385,671 / 1482,069 | 18,786 / 22,566 | 73.76× |
| 250 lectures, concurrence 4 | 3479,061 / 3514,396 | 409,552 / 469,892 | 8.49× |
| 250 écritures transactionnelles | 149,304 / 194,018 | 16,629 / 27,225 | 8.98× |
| 100 allocations concurrentes sur une séquence | 2164,336 / 2185,955 | 651,563 / 805,689 | 3.32× |
| Analyse du schéma, cache vidé | 1937,360 / 2142,453 | 1641,673 / 1716,999 | 1.18× |
| Analyse du schéma, cache chaud | 0,765 / 1,024 | 0,684 / 0,924 | 1.12× |
| Rapport JSON de schéma | 45,567 / 49,844 | 40,746 / 46,252 | 1.12× |

Les opérations avant/après passent par les API Node du dépôt. La lecture
groupée est comparée à 190 appels `findById` sans cache et les lots natifs
à `TransactionContext.executeBatch` dans une transaction. Les tests de
mesure vérifient ordre, contenu des pages et compteurs après validation
des écritures. La mesure de première page s'arrête après 1 000 lignes.
Les mesures de schéma incluent les mêmes options et le rapport inclut
l'écriture du JSON sur disque.

Le démarrage est dominé par l'ouverture JVM/JDBC sur cette installation.
L'écart observé sur le démarrage et le cache chaud demande davantage
de répétitions. La cible de 100× sur chaque poste reste ouverte. Le
prototype initial atteignait 229× sur la première page en utilisant
directement un lecteur spécialisé. L'API intégrée paie la validation,
les métadonnées JDBC et la conversion des types génériques.

Pour les plans de charge, distinguer la première page, le débit complet,
les lectures à froid ou en cache, la contention du pool et la latence
des transactions. Maintenir les mêmes contraintes de fraîcheur et de
précision dans les comparaisons.


## Allocation d'identifiants

Le premier essai complet a révélé une contention sur les mises à jour
conditionnelles d'une même séquence. Le contrôleur met désormais ses
allocations unitaires en file par séquence, tout en conservant la mise
à jour conditionnelle en base pour coordonner plusieurs contrôleurs ou
processus. Le test exige toujours 100 identifiants distincts et contigus,
la valeur finale 100 et une durée inférieure à cinq secondes.

Le cache de requêtes préparées côté JVM et les changements de cycle de
vie au démarrage restent à étudier. Le rapport distingue le gain de
latence mesuré des optimisations qui exigeraient de changer les garanties
de fraîcheur ou de réutiliser un processus déjà démarré.

## Reproduction

Build the baseline and candidate checkouts with the same JDK and provide the
same StarMade-Decoder version to both. Set `HSQLDB_JAR` and the JDK library path
needed by the local JDBC bridge. Run one checkout at a time from the candidate:

```sh
node tools/benchmark-jdbc.mjs /path/to/baseline
node tools/benchmark-jdbc.mjs /path/to/candidate
```

Each run writes JSON timing records to standard output and destroys its copy
of the fixture after the last operation.
