"""upgrade 도구 공통: 검증용 PostgreSQL 에 psql 로 붙는다. 접속은 환경변수로 정한다(모두 선택).
VM_PG_BIN(기본 /opt/homebrew/opt/postgresql@17/bin), VM_PG_HOST(127.0.0.1), VM_PG_PORT(55433), VM_PG_USER(postgres)."""
import os
import subprocess

BIN = os.environ.get('VM_PG_BIN', '/opt/homebrew/opt/postgresql@17/bin')
HOST = os.environ.get('VM_PG_HOST', '127.0.0.1')
PORT = os.environ.get('VM_PG_PORT', '55433')
USER = os.environ.get('VM_PG_USER', 'postgres')


def run(db, sql, sep='\t', check=True):
    result = subprocess.run(
        [f'{BIN}/psql', '-h', HOST, '-p', PORT, '-U', USER, '-d', db, '-tA', '-F', sep, '-c', sql],
        capture_output=True,
        text=True,
    )
    if result.returncode and check:
        raise SystemExit(result.stderr)
    return result


def out(db, sql, sep='\t'):
    return run(db, sql, sep).stdout.strip()
