#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
service="$root/deploy/oracle/overtime-backup.service"
timer="$root/deploy/oracle/overtime-backup.timer"
drill_service="$root/deploy/oracle/overtime-restore-drill.service"
drill_timer="$root/deploy/oracle/overtime-restore-drill.timer"

grep -Fx 'Type=oneshot' "$service"
grep -Fx 'User=root' "$service"
grep -Fx 'EnvironmentFile=/opt/overtime/.env.backup' "$service"
grep -Fx "ExecStartPre=/bin/sh -c 'test \"\$(stat -c %%a /opt/overtime/.env.backup)\" = 600'" "$service"
grep -Fx 'ExecStart=/opt/overtime/docker/postgres-backup-oci.sh' "$service"
grep -Fx 'UMask=0077' "$service"
grep -Fx 'OnCalendar=*-*-* 00,06,12,18:00:00 Asia/Seoul' "$timer"
grep -Fx 'Persistent=true' "$timer"
grep -Fx 'RandomizedDelaySec=5m' "$timer"
grep -Fx 'WantedBy=timers.target' "$timer"

grep -Fx 'Type=oneshot' "$drill_service"
grep -Fx 'User=root' "$drill_service"
grep -Fx 'EnvironmentFile=/opt/overtime/.env.backup' "$drill_service"
grep -Fx "ExecStartPre=/bin/sh -c 'test \"\$(stat -c %%a /opt/overtime/.env.backup)\" = 600'" "$drill_service"
grep -Fx 'ExecStart=/opt/overtime/docker/postgres-restore-drill.sh' "$drill_service"
grep -Fx 'UMask=0077' "$drill_service"
grep -Fx 'OnCalendar=Sun *-*-* 04:30:00 Asia/Seoul' "$drill_timer"
grep -Fx 'Persistent=true' "$drill_timer"
grep -Fx 'RandomizedDelaySec=10m' "$drill_timer"
grep -Fx 'WantedBy=timers.target' "$drill_timer"

report_service="$root/deploy/oracle/overtime-monthly-report.service"
report_timer="$root/deploy/oracle/overtime-monthly-report.timer"
grep -Fx 'Type=oneshot' "$report_service"
grep -Fx 'User=root' "$report_service"
grep -Fx 'WorkingDirectory=/opt/overtime' "$report_service"
grep -Fx "ExecStartPre=/bin/sh -c 'test \"\$(stat -c %%a /opt/overtime/.env.production)\" = 600'" "$report_service"
grep -Fx 'ExecStart=/usr/bin/docker compose --env-file .env.production -f compose.production.yaml --profile tools run --rm --no-deps monthly-report' "$report_service"
grep -Fx 'UMask=0077' "$report_service"
grep -Fx 'TimeoutStartSec=10min' "$report_service"
if grep -F 'EnvironmentFile=' "$report_service"; then
  echo 'monthly report service must not load secrets into the unit environment' >&2
  exit 1
fi
grep -Fx 'OnCalendar=*-*-* 09:00:00 Asia/Seoul' "$report_timer"
grep -Fx 'Persistent=true' "$report_timer"
grep -Fx 'RandomizedDelaySec=2m' "$report_timer"
grep -Fx 'WantedBy=timers.target' "$report_timer"

echo 'oracle PostgreSQL backup, restore drill, and monthly report systemd unit contract passed'
