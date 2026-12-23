#!/usr/bin/awk -f
# The front page. This program does not finish: it stays running and writes a new
# picture of the machine into the same response every second. Kill it and the
# page stops, because there is nothing else behind it.

BEGIN {
  printf "Content-Type: text/html; charset=utf-8\r\n\r\n"
  if (ENVIRON["REQUEST_METHOD"] == "HEAD") exit

  "echo $PPID; uname -r" | getline me
  "echo $PPID; uname -r" | getline kernel
  close("echo $PPID; uname -r")
  top()

  site = "stat -c '%n %Y %s' . * 2>/dev/null; echo =; cat /proc/[0-9]*/stat 2>/dev/null"
  look(site)
  before = files
  for (tick = 0; tick < 300; tick++) {
    draw()
    if (!look("sleep 1 && " site)) break
    # Somebody changed the site: make way for whatever it is now.
    if (files != before) break
  }
  print "<meta http-equiv=\"refresh\" content=\"0\">"
}

# Runs a command that lists the site's files, then "=", then every process.
function look(command,   line, seen) {
  files = programs = threads = ""
  count = seen = 0
  while ((command | getline line) > 0) {
    if (line == "=") seen = 1
    else if (seen) process(line)
    else files = files line "\n"
  }
  close(command)
  return count
}

# One line of /proc/<pid>/stat
function process(line,   pid, name, f, time, busy) {
  pid = line + 0
  name = line
  sub(/^[^(]*\(/, "", name)
  sub(/\)[^)]*$/, "", name)
  gsub(/[&<>"']/, "?", name)
  sub(/^.*\) /, "", line)
  split(line, f, " ")
  if (f[2] == me) return # helpers that this page starts to look around
  count++

  # Time spent on the CPU. If it grew, the process has just been running.
  time = f[12] + f[13]
  busy = (pid in last && time > last[pid]) ? " on" : ""
  last[pid] = time

  if (pid == me) programs = programs "<b class=me>this page <u>" pid "</u></b>"
  else if (name == "index.cgi") programs = programs "<b class=me>this page in another tab <u>" pid "</u></b>"
  else if (pid == 2 || f[2] == 2) threads = threads "<b class='k" busy "' title='" name " " pid "'></b>"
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
  print "<button id=\"reveal\" type=\"button\" hidden>Show me the server</button>\n</div>\n<script src=\"button.js\"></script>\n<div class=\"live\">"
  fflush()
}
