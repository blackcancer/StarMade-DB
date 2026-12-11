# Développer avec le SDK

Commencez par vérifier l'installation, puis ouvrez le monde avec
`withDatabase()`. La connexion est en lecture seule par défaut et se
ferme à la fin du callback, même si celui-ci échoue.

```sh
starmade-db doctor /srv/StarMade my_world
starmade-db schema explain FLEETS.COMMAND
starmade-db schema diff /srv/StarMade my_world FLEETS
starmade-db explore /srv/StarMade my_world 42
starmade-db binary /srv/StarMade my_world FLEETS.COMMAND 42 current
starmade-db entity /srv/StarMade my_world 9007199254740993 /tmp/review/ship.ent
```

`doctor` teste les prérequis sans ouvrir le monde. Il signale les
configurations JVM et JDBC, le pilote HSQLDB, le répertoire du monde
et la présence de l'auxiliaire de lecture. `schema diff` renvoie le code 2
en présence d'écarts. Son contrat compare les colonnes, leurs familles
de types et la nullabilité renseignée dans le modèle.

```typescript
import { createTestWorld, withDatabase } from 'starmade-db';

const world = await createTestWorld();
try {
    const ids = await world.seedFleet();
    await withDatabase(world.config, async db => {
        const [view] = await db.findFleets([ids.fleet], { include: ['members.entity'] });
        const first = await db.page('ENTITIES', ['ID', 'UID'], { limit: 1 });
        const next = await db.page('ENTITIES', ['ID', 'UID'], {
            limit: 1,
            cursor: first.nextCursor
        });
        console.log(view?.members, first.rows, next.rows);
    });
} finally {
    await world.close();
}
```

La fixture HSQLDB utilise un sous-ensemble synthétique du schéma, avec
un joueur, un numéro de faction, deux entités et une flotte. Les identifiants
sont déterministes et configurables. Utilisez `db.controller('FLEETS')`
pour retrouver le contrôleur existant. `findFleets()` conserve l'ordre
des clés et distingue les relations omises des résultats absents.

`select()` propose les colonnes et filtres typés de chaque table. Les
identifiants BIGINT sont lus en chaînes décimales exactes.
`page()` fonctionne sur les tables à clé primaire numérique simple
et le jeton reprend strictement après la dernière clé rendue. Chaque page
lit l'état courant de la base. `selectWithDiagnostics()` sépare l'attente
du pool, le temps JDBC et le temps total et indique le nombre de lignes.
`describeSDKError(error, 'select')` extrait le code et le SQLSTATE disponible.
Pour une erreur Decoder, il fournit aussi la position, le chemin, le champ,
le format et la version lorsqu'ils sont disponibles.

## Diagnostiquer et éditer une cellule binaire

`tryInspectBinary(field, bytes, profile)` retourne les données décodées ou
un diagnostic structuré avec le code et la position. La commande `binary`
ajoute la révision SHA-256 à sa sortie. Elle affiche `null` si la ligne est
absente ou si la cellule contient SQL NULL. Si le codec rejette les octets,
la CLI affiche la révision et le diagnostic sur stderr et renvoie le code 1.

`readBinaryCell()` distingue une ligne absente (`null`), une cellule
SQL NULL (`revision: null`) et des octets présents, même corrompus.
`prepareBinaryEdit()` compare la révision observée et valide que les octets
candidats se décodent avec le profil donné. Examinez `plan.before` et
`plan.after` avant d'appeler `apply()`. La session doit être ouverte
en écriture avec `autoCommit: true`, la valeur par défaut d'`autoCommit`.

```typescript
import { FleetCommandObject } from 'starmade-decoder';
import { withDatabase } from 'starmade-db';

await withDatabase({ ...world.config, connection: { readOnly: false } }, async db => {
    const field = 'FLEETS.COMMAND';
    const current = await db.readBinaryCell(field, ids.fleet);
    if (!current) return;
    const candidate = FleetCommandObject.create(BigInt(ids.fleet), 'IDLE').toBytes();
    const plan = await db.prepareBinaryEdit(field, ids.fleet, current.revision, candidate);
    console.log(plan.before.inspection, plan.after.inspection);
    await plan.apply();
});
```

L'écriture SQL compare la clé et les octets exacts, longueur comprise.
Une cellule modifiée ou supprimée entre la lecture et l'application déclenche
`ConflictError` (`CONFLICT_ERROR`). Relisez-la pour revoir l'édition.
La révision porte sur le contenu courant de la cellule. Des octets identiques
retrouvent la même révision, même après une réécriture.
Les clés acceptent une chaîne décimale, un `bigint` ou un entier JavaScript sûr.

## Inspecter une entité et ses ressources

`inspectEntity(id)` renvoie une projection de `ENTITIES` avec UID,
nom, type, secteur et faction. Passez un second argument pour lui associer
un chemin local ou des octets que vous avez choisis. Le résultat conserve
la ligne SQL si l'ouverture du document échoue. La CLI renvoie alors un
diagnostic JSON et le code 1. Pour un fichier sans extension reconnue,
utilisez l'API et fournissez `options.format`.

```typescript
const view = await db.inspectEntity(ids.escort, {
    source: tagFile,
    options: { format: 'tag', maxInputBytes: 32_000 },
    tagPaths: { maxDepth: 12, maxNodes: 1_000 }
});
if (view?.resource?.ok && view.resource.kind === 'document') {
    console.log(view.resource.value.format, view.resource.tags);
}
```

Les chemins Tag utilisent les indices dans l'ordre binaire. Les Tag
anonymes ou homonymes ont chacun une adresse. Pour un Tag
`SERIALIZABLE` personnalisé, passez `options.tags.factories`, une table
d'extensions locale à l'opération.

`inspectEntityResource(resource)` propose la même inspection sans
connexion JDBC. Choisissez le mode selon les données recherchées.

| `kind` | Entrée et résultat |
| --- | --- |
| `document` | Chemin ou octets d'un document avec son modèle Decoder. C'est le mode par défaut. |
| `blueprint-manifest` | Dossier ou archive `.sment`. Le résultat contient les entités, leurs ressources, l'état du scan dans `end.status` et `streamRegion()` pour lire une région listée. |
| `blueprint-check` | Dossier ou archive complète. Le résultat contient `issues` pour les incohérences d'en-tête, de géométrie, de logique et d'amarrage. `references.config` permet de signaler les blocs inconnus. |
| `smd3-slot` | Adaptateur stable `{ size, readAt }` et numéro de slot. Seuls la table et l'enregistrement choisi sont lus. Un slot vide donne `value: null`. |

`blueprint-check` accepte aussi `remap: { source, target }` pour proposer
une correspondance par nom des blocs présents. Chaque résultat précise
si la correspondance est résolue, absente ou en collision. Une fois les
correspondances résolues revues, passez les entrées approuvées à
`prepareBlueprintBlockRemap()` de StarMade-Decoder avec les octets de
l'archive. Examinez `changes`, `resources` et `diagnostics` avant de publier.

`prepareEntityTagEdit(bytes, path, replacement, options)` prévisualise un
Tag remplacé en conservant son nom et son type. `preparePlayerInventoryEdit()`
prévisualise les changements de slots d'un document `player-state`. Le codec
conserve l'enveloppe du fichier et le patch refuse des octets différents
avec `E_CONFLICT`. Pour un fichier local, le patch est compatible avec
`publishDocumentPatch()` du Decoder.

```typescript
import { readFile } from 'node:fs/promises';
import { ItemStack, publishDocumentPatch } from 'starmade-decoder';
import { preparePlayerInventoryEdit } from 'starmade-db';

const source = await readFile(playerStateFile);
const patch = preparePlayerInventoryEdit(source, [
    { slot: 2, item: new ItemStack(2, 5, 3) }
]);
console.log(patch.changes);
publishDocumentPatch(playerStateFile, patch);
```

`inspectBlockDefinitionEdit(block, update)` affiche les champs avant et
après modification, ou retourne tous les champs invalides. Utilisez
`prepareCataloguePatch()` du Decoder pour préparer un lot d'éditions sur
un catalogue déjà chargé, y compris les ajouts et suppressions de blocs.

## Prévisualiser une édition

Sur un instantané propre et hors ligne, `previewWrite(snapshot, observe, edit)`
réalise l'édition dans une copie temporaire. Retournez un objet simple ou
une projection depuis `observe` pour voir exactement les données qui vous
intéressent. Les erreurs remontent au code appelant, et la copie est
supprimée à la fin. Pour une contrainte testée sur plusieurs écritures,
effectuez le lot dans `TransactionManager.executeTransaction()` et laissez
l'erreur sortir du callback pour déclencher le rollback.

Voici une recette d'écriture sur la copie jetable. Le différentiel ne
contient que les colonnes demandées par l'observation :

```typescript
import { previewWrite } from 'starmade-db';

const edit = await previewWrite(
    world.config,
    db => db.select('FLEETS', ['ID', 'NAME'], { where: { ID: ids.fleet } }),
    async db => {
        await db.queries.executeParameterizedQuery(
            'UPDATE FLEETS SET NAME = ? WHERE ID = ?', ['Nouvelle flotte', ids.fleet]
        );
    }
);
console.log(edit.before, edit.after);
```

`inspectBinary(field, bytes, profile)` affiche le contenu décodé.
`diffBinary(field, before, after, profile)` donne les valeurs décodées,
les représentations hexadécimales et les positions modifiées. Utilisez
`current` pour les contrats actuels et `legacy-sdk` pour les anciennes
colonnes encodées par le SDK. L'explorateur CLI suit les relations d'une
flotte et imprime un exemple TypeScript à recopier.

Pour éditer les arguments d'une commande, utilisez le modèle immuable du
décodeur et le même profil pour les deux versions :

```typescript
import { FleetCommandObject } from 'starmade-decoder';
import { diffBinary } from 'starmade-db';

const before = FleetCommandObject.create(1n, 'IDLE', [{ kind: 'long', value: 7n }]);
const after = before.withArgs([{ kind: 'long', value: 9n }]);
const changes = diffBinary('FLEETS.COMMAND', before.toBytes(), after.toBytes(), 'current');
console.log(changes.offsets);
```

Pour interrompre un flux et rendre le curseur au pool :

```typescript
for await (const page of db.queries.executeStreamingQuery(
    'SELECT ID, UID FROM ENTITIES ORDER BY ID', 100
)) {
    console.log(page.rows);
    break;
}
```

Régénérez les types après une modification des modèles avec `npm run build`
puis `node scripts/generate-sdk-types.mjs`.

Le [guide API](API.md) couvre aussi les lots d'écriture et l'arrêt anticipé
d'un flux. Les recettes intégrées sont vérifiées dans `tests/sdk/`.
