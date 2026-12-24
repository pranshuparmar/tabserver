#!/bin/sh
# Writes the load to a log, forever. Cron starts this, and a second copy exits.
exec 9>/run/report.lock
flock -n 9 || exit 0
while :; do
  echo "$(date) $(cat /proc/loadavg)" >> /var/log/report.log
  sleep 30
done
