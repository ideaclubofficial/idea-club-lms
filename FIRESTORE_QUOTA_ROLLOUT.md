# Firestore quota optimization rollout

Bounded loaders are enabled by default and work on the Spark/free plan without
Cloud Functions. `settings/main.studentSearchIndexVersion` gates only the optional
indexed cross-student search.

## 1. Deploy infrastructure

Cloud Functions v2 requires the Firebase project to be on the Blaze plan even if
daily Firestore usage remains inside the no-cost quota. Confirm billing and a budget
alert before deploying the search-index triggers.

For the Spark/free plan, deploy only indexes and rules. The web app uses bounded
direct queries and leaves the optional search index disabled:

```sh
firebase deploy --only firestore:indexes,firestore:rules
```

On Blaze, deploy the optional index-maintenance triggers afterward:

```sh
firebase deploy --only functions
```

Wait until every composite index reports `Enabled` in Firebase Console.

## 2. Preview and backfill

The command is dry-run by default. It never writes unless `--write` is present.
Each run is capped at 15,000 writes and each batch at 400 writes.

```sh
npm run backfill:student-search -- --max-writes=15000
npm run backfill:student-search -- --write --max-writes=15000
```

If the output reports `completed:false`, continue from the exact cursor printed as
`resumeAfter`:

```sh
npm run backfill:student-search -- --write --resume-after=LAST_STUDENT_ID --max-writes=15000
```

The completed run writes `studentSearchIndexVersion: 1`, which enables indexed
cross-student search. Bounded startup loading is already enabled independently.

## 3. Monitor

Verify Firestore Usage and the staff/student flows, then continue monitoring for
48 hours. Run and verify a Firestore backup before backfilling legacy data.
The staff JSON export is a report for the collections shown in the app.

## Rollback

Set `settings/main.quotaOptimizedLoadingDisabled` to `true`. Existing search-index
documents and canonical payment fields are backward-compatible and do not need to
be deleted. The legacy loader remains available while the flag is off.

## Back up Firestore before changing legacy records

Use Node.js 20+ and Google Application Default Credentials with read access to
the source Firestore project. The export reads all documents in the default
database and discovers subcollections, including those under missing parents.
It reads all pages at one timestamp and retains the Firestore REST field types
and full document paths. The output contains private data. Store it in a
restricted location and keep it out of Git.

```sh
mkdir -p backups
node scripts/firestore-backup.js export --project ideaclub-webapp --file backups/before-migration.json
```

A failed read stops the export. The final file is created only after all
reads complete and the document inventory is validated. The command refuses
to overwrite an existing backup. The JSON covers Firestore document data.
Firebase Auth accounts, Storage objects, and Drive files have separate backup
procedures. References to those files remain in the Firestore documents.

Start a local Firestore emulator with a fresh demo project. Verify the backup
by restoring into that empty emulator and reading back every document.

```sh
firebase emulators:start --only firestore --project demo-idea-club-restore
node scripts/firestore-backup.js restore-test --project demo-idea-club-restore --emulator 127.0.0.1:8080 --file backups/before-migration.json
```

The restore command accepts only a loopback emulator and a demo project.
It verifies counts and document fields, rebasing references within the
source database to the demo database. Firestore assigns new system creation
and update metadata to restored documents. If the restore is interrupted,
start a fresh emulator database for the next attempt.
