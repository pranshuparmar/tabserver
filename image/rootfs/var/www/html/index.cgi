#!/usr/bin/awk -f
# The front page. This program does not finish: it stays running and writes a new
# picture of the machine into the same response every second. Kill it and the
# page stops, because there is nothing else behind it.

BEGIN {
  printf "Content-Type: text/html; charset=utf-8\r\n\r\n"
  if (ENVIRON["REQUEST_METHOD"] == "HEAD") exit

  start = "echo $PPID; uname -r; echo /proc/[0-9]*"
  start | getline me
  start | getline kernel
  start | getline list
  close(start)
  n = split(list, ids, " ")
  for (i = 1; i <= n; i++) {
    pid = substr(ids[i], 7) + 0
    known[pid]
    if (pid > tried) tried = pid
  }
  top()

  # Ticks once a second: the time, then the site's files, then a "=".
  clock = "while read -r up idle < /proc/uptime; echo $up; stat -c '%n %Y %s' . * 2>/dev/null; echo =; do sleep 1 || exit; done"
  before = files()
  for (tick = 0; tick < 300; tick++) {
    # Ticks pile up while the machine is busy. Hurry through the old ones.
    if (now() - ticked < .7 || now() - drawn > 2) {
      look()
      draw()
      drawn = now()
    }
    # Somebody changed the site: make way for whatever it is now.
    if (files() != before) break
  }
  if (helper) system("kill " helper) # or we would wait for its last second
  print "<meta http-equiv=\"refresh\" content=\"0\">"
}

function now(   up) {
  getline up < "/proc/uptime"
  close("/proc/uptime")
  return up + 0
}

function files(   line, list) {
  if ((clock | getline ticked) <= 0) return
  while ((clock | getline line) > 0 && line != "=") list = list line "\n"
  return list
}

# Reads every process. Starting "ls" or "cat" for this would cost far more than
# the reading, so remember the ids we know and try the ones handed out since.
function look(   pid, newest, f) {
  programs = threads = ""
  count = 0
  getline f < "/proc/loadavg"
  close("/proc/loadavg")
  newest = f
  sub(/.* /, "", newest)
  if (newest + 0 < tried) tried = 0 # the ids wrapped around
  while (tried < newest + 0) known[++tried]
  for (pid = 1; pid <= tried; pid++) if (pid in known) process(pid)
}

function process(pid,   file, line, name, f, time, busy) {
  file = "/proc/" pid "/stat"
  if ((getline line < file) <= 0) {
    close(file)
    delete known[pid]
    delete thread[pid]
    delete last[pid]
    return
  }
  close(file)

  # Kernel threads are most of the list and never change, except for their time.
  if (pid in thread) {
    split(line, f, " ")
    time = f[14] + f[15]
    threads = threads "<b class='k" (time > last[pid] ? " on" : "") thread[pid]
    last[pid] = time
    count++
    return
  }

  name = line
  sub(/^[^(]*\(/, "", name)
  sub(/\)[^)]*$/, "", name)
  gsub(/[&<>"']/, "?", name)
  sub(/^.*\) /, "", line)
  split(line, f, " ")
  # Leave out the clock and what it starts.
  if (f[2] == me) helper = pid
  if (f[2] == me || f[2] == helper) return
  count++

  # Time spent on the CPU. If it grew, the process has just been running.
  time = f[12] + f[13]
  busy = (pid in last && time > last[pid]) ? " on" : ""
  last[pid] = time

  if (pid == me) programs = programs "<b class=me>this page <u>" pid "</u></b>"
  else if (name == "index.cgi") programs = programs "<b class=me>this page in another tab <u>" pid "</u></b>"
  else if (pid == 2 || f[2] == 2) {
    threads = threads "<b class='k' title='" name " " pid "'></b>"
    if (name !~ / /) thread[pid] = "' title='" name " " pid "'></b>"
  }
  else programs = programs "<b class='p" busy "'>" name " <u>" pid "</u></b>"
}

function draw() {
  print "<section><h2>" count " processes on Linux " kernel ", right now</h2>" \
    "<div class=map>" programs "</div><div class=map>" threads "</div>" \
    "<div class=dead><p>Process&nbsp;" me " is dead.</p><a href=./>Start another</a></div></section><i></i>"
  fflush()
}

function top() {
  print "<!doctype html>\n<html lang=\"en\">\n<meta charset=\"utf-8\">"
  print "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
  print "<title>Process " me "</title>\n<link rel=\"icon\" href=\"data:,\">\n<link rel=\"stylesheet\" href=\"style.css\">"
  print "<main>\n<h1>This page is process&nbsp;" me ".</h1>\n<div class=\"act\">"
  print "<p>It runs on a Linux server inside your browser, which is still writing this page as you read it. Kill the process and the page dies. To find out why it is running, ask <a href=\"https://github.com/pranshuparmar/witr\" target=\"_blank\" rel=\"noopener\">witr</a>.</p>"
  # The only script here works the button. The picture below is not JavaScript.
  print "<button id=\"reveal\" type=\"button\" hidden>Show me the server</button>"
  print "<a href=\"https://github.com/pranshuparmar/tabserver\" target=\"_blank\" rel=\"noopener\">How it works, on GitHub</a>\n</div>\n<script src=\"button.js\"></script>\n<div class=\"live\">"
  fflush()
}
