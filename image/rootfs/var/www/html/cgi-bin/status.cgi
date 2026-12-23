#!/bin/sh
# Facts about the machine answering this request, as JSON.
printf 'Content-Type: application/json\r\n\r\n'
awk -v host="$(hostname)" -v kernel="$(uname -sr) $(uname -m)" '
  { m[$1] = $2 }
  END {
    printf "{\"host\":\"%s\",\"kernel\":\"%s\",\"server\":\"%s\",\"memory\":\"%d of %d MB\"}\n",
      host, kernel, "lighttpd on port 80", (m["MemTotal:"] - m["MemAvailable:"]) / 1024, m["MemTotal:"] / 1024
  }' /proc/meminfo
