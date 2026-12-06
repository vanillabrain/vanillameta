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


def require_scratch():
    """접속한 서버가 upgrade-check.sh 가 만든 임시 클러스터인지 데이터 디렉터리로 확인한다. 아니면 종료한다.
    upgrade-check.sh 는 VM_UPGRADE_SCRATCH 에 자기가 initdb 한 디렉터리를 넣는다."""
    expected = os.environ.get('VM_UPGRADE_SCRATCH', '')
    actual = out('postgres', 'show data_directory') if expected else ''
    if not expected or os.path.realpath(actual) != os.path.realpath(expected):
        raise SystemExit(f'upgrade-check.sh 가 띄운 임시 클러스터에서만 실행합니다(기대 {expected or "미설정"}, 접속한 서버 {actual or "확인 안 함"}).')
