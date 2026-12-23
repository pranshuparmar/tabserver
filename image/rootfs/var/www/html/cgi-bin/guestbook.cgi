#!/bin/sh
# A guestbook in shell and SQLite. POST adds an entry, GET lists them.
db=/var/lib/guestbook/guestbook.db

field() { # name, max length: one decoded form field, safe inside an SQL string
  raw=$(printf '%s' "$body" | tr '&' '\n' | sed -n "s/^$1=//p" | head -n 1)
  busybox-extras httpd -d "$raw" | tr -d '\000-\010\013-\037' | cut -c "1-$2" | sed "s/'/''/g"
}

if [ "$REQUEST_METHOD" = POST ]; then
  body=$(head -c "$(( ${CONTENT_LENGTH:-0} > 8192 ? 8192 : ${CONTENT_LENGTH:-0} ))")
  name=$(field name 60)
  message=$(field message 500)
  if [ -n "$name" ] && [ -n "$message" ]; then
    sqlite3 $db "insert into entries (name, message) values ('$name', '$message');" >&2
  fi
  printf 'Status: 303 See Other\r\nLocation: /cgi-bin/guestbook.cgi\r\n\r\n'
  exit
fi

printf 'Content-Type: text/html; charset=utf-8\r\n\r\n'
cat <<'H'
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Guestbook</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="../style.css">
<main>
<h1 class="small">Guestbook</h1>
<p class="note">Your entry goes into an SQLite database inside this tab. Nobody else can read it, and it goes when the tab does.</p>
<form method="post" action="guestbook.cgi">
<label>Name <input name="name" maxlength="60" required autocomplete="off"></label>
<label>Message <textarea name="message" rows="3" maxlength="500" required></textarea></label>
<button>Sign it</button>
</form>
<ul class="entries">
H
esc() { echo "replace(replace(replace($1, '&', '&amp;'), '<', '&lt;'), '>', '&gt;')"; }
sqlite3 -list -noheader $db "select '<li><b>' || $(esc name) || '</b>' || $(esc message) || '</li>' from entries order by id desc limit 50;"
cat <<'H'
</ul>
<p><a href="../">Back to the front page</a></p>
</main>
</html>
H
