-- Totals for the goals in docs/goals.md. Reads only, and returns no text a person wrote.
-- period: a month (2026-12), or a week named by its Monday (2026-12-28). Both in UTC.
-- Runs unchanged on PostgreSQL and on the local SQLite file.
-- matched: rows the measure is about. total: rows it is measured against.

-- Of the changes the AI saved to an artifact that already existed, those the person took back.
-- Deleting an artifact deletes its turns, so results thrown away whole are missing here.
-- Revision 1 is the creation, which has nothing to go back to.
SELECT 'ai_change_undone' AS measure,
       substr("createdAt", 1, 7) AS period,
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

-- The rest reads ai_artifact_week, which outlives a revoked share and a deleted artifact. It starts on the
-- day the server was updated to a version that has it; what happened before is not in it.

-- Of the people who made or handed over an artifact in the week, those who handed one over: a share with a
-- teammate, a link made or published again, or the numbers of a week reported in an artifact that has either.
SELECT 'people_delivered',
       w.week,
       count(DISTINCT CASE WHEN w.event IN ('shared', 'linked') THEN a."ownerId" END),
       count(DISTINCT a."ownerId")
FROM ai_artifact_week w
JOIN ai_artifact a ON a.id = w."artifactId"
WHERE w.event <> 'opened'
GROUP BY w.week

UNION ALL

-- Of the artifacts made in the week, those handed over then or later.
SELECT 'artifact_delivered',
       w.week,
       sum(CASE WHEN EXISTS (SELECT 1 FROM ai_artifact_week d
                             WHERE d."artifactId" = w."artifactId" AND d.event IN ('shared', 'linked'))
                THEN 1 ELSE 0 END),
       count(*)
FROM ai_artifact_week w
WHERE w.event IN ('made_app', 'made_mcp')
GROUP BY w.week

UNION ALL

-- Of the artifacts first shared with a teammate in the week, those that a teammate opened then or later.
-- Opening a link without an account is not recorded.
SELECT 'share_opened',
       f.week,
       sum(CASE WHEN EXISTS (SELECT 1 FROM ai_artifact_week o
                             WHERE o."artifactId" = f."artifactId" AND o.event = 'opened'
                               AND o.week >= f.week)
                THEN 1 ELSE 0 END),
       count(*)
FROM (SELECT "artifactId", min(week) AS week FROM ai_artifact_week
      WHERE event = 'shared' GROUP BY "artifactId") f
GROUP BY f.week

UNION ALL

-- Of the artifacts made in the week, those made through someone's own AI (MCP).
SELECT 'made_by_mcp',
       week,
       sum(CASE WHEN event = 'made_mcp' THEN 1 ELSE 0 END),
       count(*)
FROM ai_artifact_week
WHERE event IN ('made_app', 'made_mcp')
GROUP BY week

UNION ALL

-- Of the artifacts made in the month and not deleted, those whose current page or sheet reads a company metric.
SELECT 'artifact_reads_metric',
       substr("createdAt", 1, 7),
       sum(CASE WHEN kind = 'html' AND content LIKE '%vanillameta.metric(%'
                  OR kind = 'sheet' AND upper(content) LIKE '%"=%METRIC(%' THEN 1 ELSE 0 END),
       count(*)
FROM ai_artifact
WHERE "deletedAt" IS NULL
GROUP BY substr("createdAt", 1, 7)

ORDER BY 1, 2;
