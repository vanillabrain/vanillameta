#!/usr/bin/env python3
"""Store a two-version document for a user, as if a provider had imported it. Prints its id.

Usage: store-document.py <sqlite file> <owner user id (number)> <organization id>
"""
import hashlib
import sqlite3
import sys
import uuid
from pathlib import Path

if len(sys.argv) != 4:
    sys.exit(__doc__)
path, owner, organization = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
document = str(uuid.uuid4())
at = "2026-01-01T00:00:00.000Z"
versions = ["# 검증 문서\n\n순매출 16,537.01", "# 검증 문서\n\n순매출 18,204.15"]

# mode=rw fails on a missing file instead of creating an empty database.
database = sqlite3.connect(f"{Path(path).resolve().as_uri()}?mode=rw", uri=True, timeout=30)
database.execute("PRAGMA foreign_keys=ON")
with database:
    database.execute(
        "INSERT INTO document_connection(id,ownerId,organizationId,fileId,provider,title,currentVersion,"
        "generation,credentialEpoch,credentials,connected,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (document, owner, organization, f"fixture-{document}", "google", "검증용 보관 문서", len(versions), 1, 0, "", 0, at),
    )
    for number, text in enumerate(versions, 1):
        body = text.encode()
        database.execute(
            "INSERT INTO document_version(documentId,version,sourceVersion,sourceModifiedAt,capturedAt,sha256,byteSize)"
            " VALUES(?,?,?,?,?,?,?)",
            (document, number, f"fixture-{number}", at, at, hashlib.sha256(body).hexdigest(), len(body)),
        )
        database.execute(
            "INSERT INTO document_chunk(documentId,version,position,content) VALUES(?,?,0,?)", (document, number, text)
        )
print(document)
