#!/bin/sh
set -eu

BACKUP_DIR=${BACKUP_DIR:-/backups}
BACKUP_RETENTION=${BACKUP_RETENTION:-14}
BACKUP_INTERVAL_SECONDS=${BACKUP_INTERVAL_SECONDS:-86400}
PGHOST=${PGHOST:-db}
PGPORT=${PGPORT:-5432}
PGUSER=${PGUSER:-kips}
PGDATABASE=${PGDATABASE:-kips}

export PGHOST PGPORT PGUSER PGDATABASE
: "${PGPASSWORD:?PGPASSWORD is required}"

fail() {
    printf '%s\n' "backup: $*" >&2
    exit 1
}

case "$BACKUP_RETENTION" in
    ''|*[!0-9]*) fail 'BACKUP_RETENTION must be a positive integer' ;;
esac
[ "$BACKUP_RETENTION" -gt 0 ] || fail 'BACKUP_RETENTION must be a positive integer'

case "$BACKUP_INTERVAL_SECONDS" in
    ''|*[!0-9]*) fail 'BACKUP_INTERVAL_SECONDS must be a positive integer' ;;
esac
[ "$BACKUP_INTERVAL_SECONDS" -gt 0 ] || fail 'BACKUP_INTERVAL_SECONDS must be a positive integer'

list_dumps() {
    find "$BACKUP_DIR" -type f -name '*.dump' -print 2>/dev/null | sort
}

rotate_dumps() {
    files=$(list_dumps)
    [ -n "$files" ] || return 0

    total=$(printf '%s\n' "$files" | wc -l | tr -d ' ')
    remove=$((total - BACKUP_RETENTION))
    [ "$remove" -gt 0 ] || return 0

    printf '%s\n' "$files" | head -n "$remove" | while IFS= read -r file; do
        [ -n "$file" ] || continue
        rm -f "$file"
    done
}

dump_database() {
    mkdir -p "$BACKUP_DIR"
    stamp=$(date -u '+%Y%m%dT%H%M%SZ')
    destination="$BACKUP_DIR/kips-$stamp.dump"
    temporary="$destination.tmp.$$"

    # A failed dump leaves only the temporary file, never a file that looks
    # like a complete backup.
    rm -f "$temporary"
    trap 'rm -f "$temporary"' 0 1 2 3 15
    pg_dump -Fc --no-owner --no-privileges --file="$temporary" "$PGDATABASE"
    mv "$temporary" "$destination"
    trap - 0 1 2 3 15

    rotate_dumps
    printf 'backup: wrote %s\n' "$destination"
}

newest_dump() {
    list_dumps | tail -n 1
}

restore_test() {
    dump_file=$(newest_dump)
    [ -n "$dump_file" ] || fail "no custom-format dump found in $BACKUP_DIR"

    stamp=$(date -u '+%Y%m%d%H%M%S')
    test_database="kips_restore_test_${stamp}_$$"
    created=0

    cleanup() {
        status=$?
        if [ "$created" -eq 1 ]; then
            dropdb --if-exists "$test_database" || status=1
        fi
        exit "$status"
    }
    trap cleanup 0 1 2 3 15

    createdb "$test_database"
    created=1
    pg_restore --exit-on-error --no-owner --no-privileges --dbname="$test_database" "$dump_file"
    psql --dbname="$test_database" --set=ON_ERROR_STOP=1 \
        --command='SELECT 1 AS restore_ok; SELECT count(*) AS migration_count FROM schema_migrations;'
    printf 'backup: restore test passed for %s\n' "$dump_file"
}

loop() {
    while :; do
        dump_database
        sleep "$BACKUP_INTERVAL_SECONDS"
    done
}

mode=${1:-dump}
case "$mode" in
    dump) dump_database ;;
    restore-test) restore_test ;;
    loop) loop ;;
    *) fail "usage: $0 {dump|restore-test|loop}" ;;
esac
