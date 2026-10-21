# Revue de sécurité du 21 octobre 2026

## Génération et entropie

Le générateur demande à `globalThis.crypto.getRandomValues()` 16 octets pour 12 mots ou 32 octets pour 24 mots. Il transmet ces octets à `@scure/bip39`. L’entropie BIP-39 affichée est respectivement de 128 ou 256 bits ; les 4 ou 8 bits de contrôle et la passphrase éventuelle sont exclus.

La génération des mots se déroule dans le navigateur. Elle échoue si la source cryptographique est absente ou lève une exception. Le panneau décrit ce procédé et la taille des données aléatoires ; il ne mesure pas l’entropie physique du système et ne certifie pas le navigateur. Une saisie manuelle ou une modification des mots efface cet indicateur de provenance.

Référence : [spécification Web Crypto, getRandomValues](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/#Crypto-method-getRandomValues).

## Bulletin Node.js du jour

Le [bulletin officiel du 21 octobre 2026](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases) publie les correctifs **24.22.1**, **26.12.1** et **22.23.4**. Le projet retient **24.22.1** pour `.nvmrc`, les trois workflows et les deux étapes Docker. Les actions GitHub sélectionnées déclarent également un runtime `node24` ; la version du runtime interne des actions dépend du runner GitHub.

Le bulletin couvre notamment DNS, TLS, Brotli et les permissions Node. **CVE-2026-106074** concerne les caches de `crypto.randomUUID()` et `randomInt()` enregistrés dans des snapshots de démarrage Node et des applications SEA, avec répétition des valeurs entre processus. Ce dépôt ne construit pas ces snapshots ni ces exécutables. La génération des mots utilise le Web Crypto du navigateur, pas ces caches Node. L’identifiant de lot de fragments utilise `randomUUID()`, mais ce n’est pas l’entropie de la phrase.

Cette distinction n’exonère pas les outils de construction ni le serveur statique Docker des autres correctifs Node. Les configurations sont mises à jour ; les déploiements existants doivent être reconstruits et redémarrés pour en bénéficier. Aucun service existant n’a été redémarré pendant cette revue. Le binaire système Node 20 n’a pas été remplacé : les vérifications locales emploient explicitement le binaire officiel 24.22.1 téléchargé, après contrôle SHA-256.

## Dépendances npm

L’audit initial signalait **21 alertes** (11 hautes, 3 modérées, 7 faibles). `npm audit fix --ignore-scripts`, sans `--force`, applique les mises à jour compatibles et laisse **11 alertes** (5 hautes, 6 faibles) :

| Chaîne | Alerte d’origine | Portée observée |
| --- | --- | --- |
| `gh-pages → globby → fast-glob → micromatch → braces` | [Déni de service par motifs imbriqués](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm), haute | Outil de déploiement local ; non importé dans le code de l’application. Les cinq alertes correspondent à cette chaîne. |
| `vite-plugin-node-polyfills → node-stdlib-browser → crypto-browserify → browserify-sign/create-ecdh → elliptic` | [Implémentation cryptographique risquée](https://github.com/advisories/GHSA-848j-6mx2-7j84), faible | Polyfills de construction. Certains sont intégrés au bundle navigateur : leur classement npm en dépendances de développement ne permet pas de conclure à une absence d’exposition dans le bundle. |

Les suggestions automatiques restantes demandent des rétrogradations (`gh-pages@6.1.1` et `vite-plugin-node-polyfills@0.2.0`). Elles n’ont pas été appliquées. Il reste à traiter ces chaînes séparément et à examiner leurs usages avant d’annoncer un audit npm entièrement propre.

L’audit `--omit=dev` ne signale aucune alerte connue. Ce résultat concerne uniquement les dépendances npm classées en production, pas l’ensemble du JavaScript produit, ni le système d’exploitation, ni le navigateur.

## Vérifications

- Suites `offline-regression.mjs` et `generation.mjs` exécutées sous Node 24.22.1, après mise à jour des dépendances.
- Tirages Web Crypto de 16/32 octets et refus d’une source absente ou défaillante vérifiés.
- Affichage de l’entropie testé avec un DOM simulé : 12/24 mots, français/anglais, saisie, collage, autocomplétion, changement de taille et génération automatique des fragments.
- Build Vite exécuté sous Node 24.22.1. Le contrôle visuel dans un navigateur et l’exécution distante des workflows restent distincts de ces tests locaux.
- Bundle autonome, `VERSION.txt` et les neuf entrées du manifeste vérifiés sous Node 24.22.1.
- Image Docker construite avec installation propre du lockfile, version 24.22.1 vérifiée. Serveur statique et fichiers de l’interface vérifiés par HTTP dans un conteneur isolé, sans réseau externe, sans privilèges et avec système de fichiers en lecture seule.

Cette revue est limitée aux chemins et aux alertes décrits ; elle ne constitue pas une certification de sécurité de l’application.
