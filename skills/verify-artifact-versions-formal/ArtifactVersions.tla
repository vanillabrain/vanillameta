---------------------------- MODULE ArtifactVersions ----------------------------
(* AI artifact revisions under concurrent writers on PostgreSQL (READ COMMITTED).
   One owner. Each action is one SQL statement on ai_artifact, ai_artifact_version
   or user, or a block that only reads or locks other tables (LockUser). The
   mapping table, what is folded or left out, and the sync commit are in SKILL.md. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Mcp,          \* MCP connections of the owner (mcp-server.ts safeWrite)
          Web,          \* browser sessions deleting or restoring on the artifact screen
          Deleter,      \* the owner deleting their account (UserService.deleteUser)
          McpTxns,      \* transactions each MCP connection runs
          MaxVersions,  \* MAX_VERSIONS in ai-artifacts.service.ts (100), scaled down
          MaxRev        \* largest expectedRevision a client sends

Arts == {"a1", "a2"}    \* a1 exists at start, a2 is the one vm_create_artifact makes
None == "none"
Procs == Mcp \cup Web \cup {Deleter}
Gone == [exists |-> FALSE, rev |-> 0, deleted |-> FALSE, content |-> 0]

VARIABLES
  art,        \* committed ai_artifact rows
  ver,        \* committed ai_artifact_version rows <<artifactId, revision, content>>
  hist,       \* ghost: every committed <<artifactId, revision, content>> of ai_artifact
  steps,      \* ghost: <<artifactId, revision>> replaced by a save that went on with it, so not kept
  userExists, \* committed user row
  userLock,   \* holder of SELECT ... FOR UPDATE on the user row
  rowLock,    \* holder of the row lock on each ai_artifact row
  tok,        \* next fresh content value
  created,    \* ghost: a2 has been chosen for creation
  pc, left, tx

vars == <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, pc, left, tx>>

NoTx == [op |-> None, a |-> None, expected |-> 0, cur |-> Gone, src |-> 0, back |-> 0,
         artW |-> [x \in Arts |-> Gone], wrote |-> {}, vins |-> {}, vdel |-> {},
         owned |-> {}, delUser |-> FALSE, stepOf |-> {}]

Init ==
  /\ art = [x \in Arts |-> IF x = "a1"
                            THEN [exists |-> TRUE, rev |-> 1, deleted |-> FALSE, content |-> 1]
                            ELSE Gone]
  /\ ver = {}
  /\ hist = {<<"a1", 1, 1>>}
  /\ steps = {}
  /\ userExists = TRUE
  /\ userLock = None
  /\ rowLock = [x \in Arts |-> None]
  /\ tok = 2
  /\ created = FALSE
  /\ pc = [p \in Procs |-> "idle"]
  /\ left = [p \in Procs |-> IF p \in Mcp THEN McpTxns ELSE 1]
  /\ tx = [p \in Procs |-> NoTx]

\* What statement s of transaction p sees: the latest committed rows plus p's own writes.
View(p, x) == IF x \in tx[p].wrote THEN tx[p].artW[x] ELSE art[x]
VerView(p) == (ver \cup tx[p].vins) \ tx[p].vdel
Free(p, x) == rowLock[x] \in {None, p}

Release(p) ==
  /\ rowLock' = [x \in Arts |-> IF rowLock[x] = p THEN None ELSE rowLock[x]]
  /\ userLock' = IF userLock = p THEN None ELSE userLock

Finish(p) ==
  /\ left' = [left EXCEPT ![p] = @ - 1]
  /\ pc' = [pc EXCEPT ![p] = IF left[p] = 1 THEN "done" ELSE "idle"]
  /\ tx' = [tx EXCEPT ![p] = NoTx]

\* An exception rolls the transaction back: nothing it wrote is kept.
Abort(p) ==
  /\ Release(p) /\ Finish(p)
  /\ UNCHANGED <<art, ver, hist, steps, userExists, tok, created>>

Step(p, next, t) ==
  /\ tx' = [tx EXCEPT ![p] = t]
  /\ pc' = [pc EXCEPT ![p] = next]

-------------------------------------------------------------------------------
\* Starting a transaction. MCP writes and deleteUser lock the user row first.
Begin(p) ==
  /\ pc[p] = "idle"
  /\ \/ /\ p \in Mcp
        /\ \/ /\ ~created                      \* vm_create_artifact (a fresh id)
              /\ created' = TRUE
              /\ Step(p, "lockUser", [NoTx EXCEPT !.op = "create", !.a = "a2"])
           \/ \E x \in Arts, e \in 1..MaxRev :  \* vm_update_artifact / vm_delete_artifact
                \E o \in {"update", "delete"} :
                  /\ Step(p, "lockUser", [NoTx EXCEPT !.op = o, !.a = x, !.expected = e])
                  /\ UNCHANGED created
           \/ \E x \in Arts, e \in 1..MaxRev : \E r \in 1..(e - 1) :  \* vm_restore_artifact
                /\ Step(p, "lockUser", [NoTx EXCEPT !.op = "restore", !.a = x, !.expected = e, !.src = r])
                /\ UNCHANGED created
     \/ /\ p \in Web                           \* AiArtifactsController, no user lock
        /\ \/ \E x \in Arts, e \in 1..MaxRev :     \* delete
                Step(p, "delUpd", [NoTx EXCEPT !.op = "delete", !.a = x, !.expected = e])
           \/ \E x \in Arts, e \in 1..MaxRev : \E r \in 1..(e - 1) :  \* restore
                Step(p, "resRead", [NoTx EXCEPT !.op = "restore", !.a = x, !.expected = e, !.src = r])
        /\ UNCHANGED created
     \/ /\ p = Deleter
        /\ Step(p, "lockUser", [NoTx EXCEPT !.op = "deleteUser"])
        /\ UNCHANGED created
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, left>>

FirstStep(op) == CASE op = "create" -> "create"
                   [] op = "update" -> "updRead"
                   [] op = "restore" -> "resRead"
                   [] op = "delete" -> "delUpd"
                   [] op = "deleteUser" -> "dFind"

\* lockSourceActor (MCP) / lockedAccount (deleteUser): findOne User with pessimistic_write.
\* It waits for another holder; a user deleted meanwhile is not found and the request fails.
LockUser(p) ==
  /\ pc[p] = "lockUser"
  /\ userLock = None
  /\ IF userExists
       THEN /\ userLock' = p
            /\ pc' = [pc EXCEPT ![p] = FirstStep(tx[p].op)]
            /\ UNCHANGED <<art, ver, hist, steps, userExists, rowLock, tok, created, left, tx>>
       ELSE Abort(p)

\* AiArtifactsService.create: insert(row).
Create(p) ==
  /\ pc[p] = "create"
  /\ rowLock' = [rowLock EXCEPT !["a2"] = p]
  /\ tok' = tok + 1
  /\ Step(p, "commit", [tx[p] EXCEPT !.wrote = @ \cup {"a2"}, !.artW["a2"] =
        [exists |-> TRUE, rev |-> 1, deleted |-> FALSE, content |-> tok]])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, created, left>>

\* AiArtifactsService.restore: findOneBy(AiArtifactVersion, {artifactId, revision}), then update with its content.
ResRead(p) ==
  /\ pc[p] = "resRead"
  /\ LET found == {w \in VerView(p) : w[1] = tx[p].a /\ w[2] = tx[p].src} IN
       IF found # {}
         THEN /\ Step(p, "updRead", [tx[p] EXCEPT !.back = (CHOOSE w \in found : TRUE)[3]])
              /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>
         ELSE Abort(p)

\* AiArtifactsService.update: findOneBy({id, ownerId, deletedAt: IsNull()}), then the revision check.
UpdRead(p) ==
  /\ pc[p] = "updRead"
  /\ LET v == View(p, tx[p].a) IN
       IF v.exists /\ ~v.deleted /\ v.rev = tx[p].expected
         THEN /\ Step(p, "updWrite", [tx[p] EXCEPT !.cur = v])
              /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>
         ELSE Abort(p)

\* update: UPDATE ... SET revision = current.revision + 1
\*         WHERE id AND ownerId AND revision = :expected AND "deletedAt" IS NULL.
\* A locked row makes it wait; it then evaluates the WHERE on the row as committed.
UpdWrite(p) ==
  /\ pc[p] = "updWrite"
  /\ Free(p, tx[p].a)
  /\ LET x == tx[p].a
         v == View(p, x) IN
       IF v.exists /\ ~v.deleted /\ v.rev = tx[p].expected
         THEN /\ rowLock' = [rowLock EXCEPT ![x] = p]
              /\ tok' = tok + 1
              /\ Step(p, "updIns", [tx[p] EXCEPT !.wrote = @ \cup {x}, !.artW[x] =
                    [v EXCEPT !.rev = tx[p].cur.rev + 1,
                              !.content = IF tx[p].op = "restore" THEN tx[p].back ELSE tok]])
              /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, created, left>>
         ELSE Abort(p)

\* update: insert(AiArtifactVersion, {artifactId, revision: current.revision, ...current}).
\* The primary key (artifactId, revision) waits on another pending insert and fails on a committed one.
UpdIns(p) ==
  /\ pc[p] = "updIns"
  /\ LET row == <<tx[p].a, tx[p].cur.rev, tx[p].cur.content>> IN
     /\ \A q \in Procs \ {p} : \A w \in tx[q].vins : <<w[1], w[2]>> # <<row[1], row[2]>>
     /\ IF \E w \in ver : <<w[1], w[2]>> = <<row[1], row[2]>>
          THEN Abort(p)
          ELSE /\ Step(p, "updPrune", [tx[p] EXCEPT !.vins = @ \cup {row}])
               /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* update with `continues`: nothing is kept and nothing is pruned. Any update may ask for it here; the code
\* also needs updatedBy to be the same person, which only allows fewer of these steps. A restore never does.
UpdContinue(p) ==
  /\ pc[p] = "updIns"
  /\ tx[p].op = "update"
  /\ Step(p, "commit", [tx[p] EXCEPT !.stepOf = {<<tx[p].a, tx[p].cur.rev>>}])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* keepReplaced: find the newest row past the first MAX_VERSIONS, and delete it with every older one.
\* Two statements in one action: the artifact row is locked, and only a holder of it changes its versions.
UpdPrune(p) ==
  /\ pc[p] = "updPrune"
  /\ Step(p, "commit", [tx[p] EXCEPT !.vdel = @ \cup
        {w \in VerView(p) : w[1] = tx[p].a /\
           Cardinality({u \in VerView(p) : u[1] = w[1] /\ u[2] > w[2]}) >= MaxVersions}])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* AiArtifactsService.delete: UPDATE SET "deletedAt"
\*   WHERE id AND ownerId AND revision = :expected AND "deletedAt" IS NULL.
DelUpd(p) ==
  /\ pc[p] = "delUpd"
  /\ Free(p, tx[p].a)
  /\ LET x == tx[p].a
         v == View(p, x) IN
       IF v.exists /\ ~v.deleted /\ v.rev = tx[p].expected
         THEN /\ rowLock' = [rowLock EXCEPT ![x] = p]
              /\ Step(p, "delVer", [tx[p] EXCEPT !.wrote = @ \cup {x},
                                                  !.artW[x] = [v EXCEPT !.deleted = TRUE]])
              /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, tok, created, left>>
         ELSE Abort(p)

\* delete: delete(AiArtifactVersion, {artifactId: id}).  (The share rows are not modelled.)
DelVer(p) ==
  /\ pc[p] = "delVer"
  /\ Step(p, "commit", [tx[p] EXCEPT !.vdel = @ \cup {w \in VerView(p) : w[1] = tx[p].a}])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* deleteUser: find(AiArtifact, {ownerId}) -> owned ids (soft-deleted rows included).
DFind(p) ==
  /\ pc[p] = "dFind"
  /\ Step(p, "dDelArt", [tx[p] EXCEPT !.owned = {x \in Arts : View(p, x).exists}])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* deleteUser: delete(AiArtifact, {ownerId}). Waits on locked rows, then removes every owned row.
DDelArt(p) ==
  /\ pc[p] = "dDelArt"
  /\ LET targets == {x \in Arts : View(p, x).exists} IN
     /\ \A x \in targets : Free(p, x)
     /\ rowLock' = [x \in Arts |-> IF x \in targets THEN p ELSE rowLock[x]]
     /\ Step(p, "dDelVer", [tx[p] EXCEPT !.wrote = @ \cup targets, !.artW =
           [x \in Arts |-> IF x \in targets THEN Gone ELSE tx[p].artW[x]]])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, tok, created, left>>

\* deleteUser: delete(AiArtifactVersion, {artifactId: In(ids)}) for the ids found by DFind.
DDelVer(p) ==
  /\ pc[p] = "dDelVer"
  /\ Step(p, "dUser", [tx[p] EXCEPT !.vdel = @ \cup {w \in VerView(p) : w[1] \in tx[p].owned}])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* deleteUser: delete(User, id).
DUser(p) ==
  /\ pc[p] = "dUser"
  /\ Step(p, "commit", [tx[p] EXCEPT !.delUser = TRUE])
  /\ UNCHANGED <<art, ver, hist, steps, userExists, userLock, rowLock, tok, created, left>>

\* COMMIT: every write of the transaction becomes visible at once.
Commit(p) ==
  /\ pc[p] = "commit"
  /\ art' = [x \in Arts |-> IF x \in tx[p].wrote THEN tx[p].artW[x] ELSE art[x]]
  /\ ver' = (ver \cup tx[p].vins) \ tx[p].vdel
  /\ hist' = hist \cup {<<x, tx[p].artW[x].rev, tx[p].artW[x].content>> :
                         x \in {y \in tx[p].wrote : tx[p].artW[y].exists}}
  /\ steps' = steps \cup tx[p].stepOf
  /\ userExists' = (userExists /\ ~tx[p].delUser)
  /\ Release(p) /\ Finish(p)
  /\ UNCHANGED <<tok, created>>

Done == \A p \in Procs : pc[p] = "done"

Next ==
  \/ \E p \in Procs :
       \/ Begin(p) \/ LockUser(p) \/ Create(p) \/ ResRead(p) \/ UpdRead(p) \/ UpdWrite(p) \/ UpdIns(p)
       \/ UpdContinue(p)
       \/ UpdPrune(p) \/ DelUpd(p) \/ DelVer(p) \/ DFind(p) \/ DDelArt(p) \/ DDelVer(p)
       \/ DUser(p) \/ Commit(p)
  \/ Done /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

-------------------------------------------------------------------------------
\* Properties of the committed database, checked in every reachable state.

\* No earlier revision outlives its artifact (deleted or soft-deleted).
NoOrphanVersion == \A w \in ver : art[w[1]].exists /\ ~art[w[1]].deleted

\* Once the account is gone, none of its artifacts or earlier revisions remain.
AccountDeletionLeavesNothing ==
  ~userExists => (\A x \in Arts : ~art[x].exists) /\ ver = {}

\* Every kept revision holds the content the artifact really had at that revision.
VersionsAreTrue == ver \subseteq hist

\* No revision of an artifact ever had two different contents (no lost update).
RevisionUnique ==
  \A h1, h2 \in hist : (h1[1] = h2[1] /\ h1[2] = h2[2]) => h1[3] = h2[3]

\* A live artifact keeps exactly its last MaxVersions replaced revisions, not counting the steps of one change.
HistoryComplete ==
  \A x \in Arts : (art[x].exists /\ ~art[x].deleted) =>
    LET replaced == {r \in 1..(art[x].rev - 1) : <<x, r>> \notin steps} IN
    {w[2] : w \in {u \in ver : u[1] = x}} =
      {r \in replaced : Cardinality({s \in replaced : s > r}) < MaxVersions}
=============================================================================
