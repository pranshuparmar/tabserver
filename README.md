# tabserver

**This website is running on a Linux server. The server is in your browser tab. Try to destroy it.**

GitHub Pages only hands over static files. Your browser then wakes up a Linux machine, and that machine's web server answers every request for the site. Delete its files and the site goes down. Close the tab and the server is gone.

There are two machines to load:

| Address | Machine |
|---|---|
| [`tabserver/`](https://pranshuparmar.github.io/tabserver/) | The website and its server. This is the default. |
| [`tabserver/?machine=witr`](https://pranshuparmar.github.io/tabserver/?machine=witr) | [witr](https://github.com/pranshuparmar/witr) on a machine with things to explain. Add `&start` to skip the start button. |

## How a request travels

```
GET /tabserver/live/
  -> service worker (web/sw.js)          catches it before it reaches the network
  -> the tab running the machine         gets it as a message (web/app.js)
  -> TCP connection to port 80           HTTP/1.1 by hand (web/http.js)
  -> virtual network card                v86, an x86 PC emulated in WebAssembly
  -> Linux -> lighttpd -> a file, or a shell script
```

Each machine is booted once, at build time, and saved while running. Visitors resume its snapshot, so there is no boot to wait for.

The front page is a small awk program that never finishes (`image/rootfs/var/www/html/index.cgi`). It stays running and writes a new picture of the machine into the same response every second, with no JavaScript. Kill it and the page dies.

**Rewind** saves the whole machine before each command. Consecutive snapshots share almost all of their memory, so each distinct 4 KB page is stored only once (`web/history-worker.js`).

## Ask it why

[witr](https://github.com/pranshuparmar/witr) is installed in the machine. It explains why a process is running, and here it is explaining the page you are looking at:

```
witr index.cgi
```

## Build it

Needs Node 22.15 or newer and an x86-64 Debian or Ubuntu host with root (the image build uses `chroot`).

```
npm ci
bash image/witr.sh
sudo bash image/build.sh && sudo chown -R "$USER" build
npm run snapshot
npm run site
npm run serve        # http://localhost:8080/tabserver/
```

`npm test` drives the built site in Chromium. Run `npx playwright install chromium` once before it. On a slow computer, try `WORKERS=1 SLOW=2 npm test`.

| Path | What it is |
|---|---|
| `image/rootfs/` | Files added to the machine: the website, lighttpd config, init |
| `image/rootfs-witr/` | What the witr machine has on top of that, instead of the website |
| `image/witr.sh` | Downloads witr's release for the machines |
| `image/build.sh` | Alpine root filesystems and kernel |
| `image/snapshot.mjs` | Boots each machine, checks that it works, saves it |
| `web/computer.js` | A machine with a terminal and Rewind, used by both pages |
| `web/app.js`, `web/sw.js` | The tabserver page |
| `web/witr/` | The witr page |

## Publish it

In the repository's settings, under Pages, set the source to **GitHub Actions**. Every push to `main` then builds the machines, tests the site in a browser and deploys it. Pull requests are built and tested the same way, but not deployed. The image is never committed.

## Limits

- `live/` exists only in your own browser. Anyone else asking for it gets GitHub's 404.
- The machine cannot reach the internet freely. Browser rules (CORS) still apply.
- The machine's pages share an origin with everything else on the same `github.io` account. That is fine while visitors can only run their own code. It would not be if machines could be shared by link.
- The first visit downloads about 25 MB for each machine.

## License

The code in this repository is under the [Apache License 2.0](LICENSE). The published site also contains Linux, BusyBox and other programs under their own licenses, the GPL among them. Each build lists them, with versions and where to get their source, in [`licenses.txt`](https://pranshuparmar.github.io/tabserver/licenses.txt).

## Built on

[v86](https://github.com/copy/v86), [Alpine Linux](https://alpinelinux.org), [lighttpd](https://www.lighttpd.net), [SeaBIOS](https://www.seabios.org), [xterm.js](https://xtermjs.org) and [Archivo](https://github.com/Omnibus-Type/Archivo).
