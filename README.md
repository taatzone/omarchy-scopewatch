# Scope Watch

An Omarchy bar widget for bug bounty hunters. It stays out of your bar until a program on HackerOne, Bugcrowd, Intigriti or YesWeHack adds new targets to its scope, or a new program opens. The first hunter on a new target finds the bugs everyone after them reports as duplicates.

![Scope Watch](preview.png)

## What it shows

Each program with something new, newest first:

- **New program**: a program that just opened, all its targets new. These come first, and light up the bar icon.
- **New targets**: a program you may already know that added targets to its scope.

Open a program to see what's new, with each target's type (wildcard, URL, API, iOS, Android, IP range…). Then:

- **Copy targets** puts every new target on the clipboard, one a line, ready for `httpx`, `subfinder` or a scope file.
- **Open program** opens its page on the platform, where its rules and full scope are.
- **Follow** puts a program first from now on, marked with ★, and lights up the bar icon when it adds anything.
- **Dismiss** hides what's there now for that program.

**Got it** hides everything there is now. Underneath:

- **Paid only** (on at first) hides programs and targets that pay no bounty. Most of HackerOne's programs are disclosure programs that don't.
- **Followed only** shows the programs you follow, and new programs.
- **Pause checks** stops it downloading anything.

## Install

```bash
omarchy plugin add https://github.com/taatzone/omarchy-scopewatch --enable
```

The first check saves the targets that are in scope today (about 48,000), without showing them. From the next one on it shows what's new.

Bind a key to open the card, even while the icon is hidden, or to check right away:

```
omarchy-shell io.github.taatzone.scopewatch toggle
omarchy-shell io.github.taatzone.scopewatch check
```

## Where the scopes come from

[arkadiyt/bounty-targets-data](https://github.com/arkadiyt/bounty-targets-data), a public dataset that downloads every public program's scope from the four platforms every 30 minutes and keeps it on GitHub. Scope Watch downloads its four files every 3 hours, and never more than once in 30 minutes, from this one address:

```
https://raw.githubusercontent.com/arkadiyt/bounty-targets-data/main/data/<platform>_data.json
```

Compressed, that's about 0.8 MB a check, about 6.5 MB a day. It needs no account or token and sends nothing about you; GitHub sees an ordinary download. **Pause checks** stops it.

Only public programs are in the dataset. Private programs and invitations you can see when logged in aren't.

## What it runs

[check.sh](check.sh) does the work, under `timeout 300`:

1. `curl` downloads each file over HTTPS only (redirects too), with a 90-second limit and at most 20 MB over the wire.
2. `head -c` cuts what comes out at 80 MB (the largest file is 19 MB today), and [extract.jq](extract.jq) reads it as data into one row per in-scope target of an open program. A file that isn't whole JSON fails, and that platform is skipped until the next check rather than read short.
3. `sort` and `awk` compare the rows with the targets seen before.

Nothing downloaded is ever run or put into a command. Every field is someone else's text: control and formatting characters (bidi overrides among them) become spaces and each field is cut to length, in jq and again in the widget, which shows all of it as plain text. A program's link is opened only if it points at its own platform's site.

It keeps these in `~/.local/state/io.github.taatzone.scopewatch/` (under `$XDG_STATE_HOME` if you set it):

- `seen.tsv`: every target seen in the last 90 days (about 4 MB). A target that leaves the scope and comes back within 90 days isn't new.
- `inbox.tsv`: new targets from the last 30 days, at most 20,000.
- `settings.json`: your switches, followed programs and what you dismissed.

When a platform fails to download, what was seen there is kept, so it doesn't come back all at once as new. A platform seen for the first time is saved, not shown.

Copy uses `wl-copy` and Open program `xdg-open`.

## What it can't do

- It's as fresh as the dataset: up to 30 minutes behind the platforms, plus up to 3 hours between checks. **Check now** cuts the second part.
- It knows what's in scope, not what's allowed. Read the program's rules before testing anything.
- Private programs aren't there.
- If the dataset stops being updated, Scope Watch shows nothing new. The footer says when it last checked.

## Tests

```bash
node tests/model.test.js
```

The tests run check.sh with a stand-in `curl`, against made-up platform files with hostile names and targets in them (tabs, newlines, bidi overrides, markup, redacted and malformed entries, HTML error pages, oversized files), and check a real day of output: 782 new targets on 19 December 2026, three of them from new programs.

## Remove

```bash
omarchy plugin remove io.github.taatzone.scopewatch
rm -rf ~/.local/state/io.github.taatzone.scopewatch
```

## License

MIT
