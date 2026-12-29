-- Totals for the goals in docs/goals.md, by month (UTC). Reads only, and returns no text a person wrote.
-- Runs unchanged on PostgreSQL and on the local SQLite file.
-- matched: rows the measure is about. total: rows it is measured against.

-- Of the changes the AI saved to an artifact that already existed, those the person took back.
-- Deleting an artifact deletes its turns, so results thrown away whole are missing here.
-- Revision 1 is the creation, which has nothing to go back to.
SELECT 'ai_change_undone' AS measure,
       substr("createdAt", 1, 7) AS month,
       sum(CASE WHEN undone THEN 1 ELSE 0 END) AS matched,
       count(*) AS total
FROM ai_artifact_turn
WHERE revision > 1
GROUP BY substr("createdAt", 1, 7)

UNION ALL

-- Of the AI calls for artifacts that ran to an end, those that failed. A cancelled call and one refused by
-- a quota are not failures of the AI, and a reserved one has not ended. A call cut off by a server restart is recorded as an error.
SELECT 'ai_call_failed',
       substr(CAST("createdAt" AS varchar(32)), 1, 7),
       sum(CASE WHEN status = 'error' THEN 1 ELSE 0 END),
       count(*)
FROM ai_usage_ledger
WHERE feature IN ('artifact-create', 'artifact-edit') AND status IN ('ok', 'error')
GROUP BY substr(CAST("createdAt" AS varchar(32)), 1, 7)

UNION ALL

-- Of the artifacts made in the month and not deleted, those with a share or a link that was not
-- taken back. A link past its date counts: it was handed out.
SELECT 'artifact_delivered',
       substr(a."createdAt", 1, 7),
       sum(CASE WHEN EXISTS (SELECT 1 FROM ai_artifact_share s WHERE s."artifactId" = a.id)
                  OR EXISTS (SELECT 1 FROM ai_artifact_link l WHERE l."artifactId" = a.id)
                THEN 1 ELSE 0 END),
       count(*)
FROM ai_artifact a
WHERE a."deletedAt" IS NULL
GROUP BY substr(a."createdAt", 1, 7)

ORDER BY 1, 2;
