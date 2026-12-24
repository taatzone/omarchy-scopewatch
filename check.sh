#!/bin/bash
# Scope Watch: download the public scope lists of HackerOne, Bugcrowd,
# Intigriti and YesWeHack programs from bounty-targets-data, and keep the
# in-scope targets that weren't there before.
#
#   check.sh auto  <min-age-seconds>   download if the last check is older
#   check.sh force                     download now
#   check.sh read                      only print what's saved (no network)
#   check.sh save  <json>              save the widget's settings, print nothing
#
# It talks to one fixed HTTPS address and nothing else. Nothing downloaded is
# ever run: jq reads it as data and the rows only pass through sort and awk.
#
# Saved in $XDG_STATE_HOME/io.github.taatzone.scopewatch/:
#   seen.tsv       every target seen in the last 90 days, with the day
#   inbox.tsv      new targets from the last 30 days, with when they appeared
#   last           when the last download worked
#   settings.json  the widget's settings
#
# Prints status lines, then a line "--8<--", then the inbox.
set -u -o pipefail

mode=${1:-read}
min_age=${2:-1800}
[[ $min_age =~ ^[0-9]+$ ]] || min_age=1800

here=$(dirname -- "$(readlink -f -- "$0")")
base="https://raw.githubusercontent.com/arkadiyt/bounty-targets-data/main/data"
platforms=(hackerone bugcrowd intigriti yeswehack)
max_download=20000000   # bytes over the wire for one file (about 0.6 MB today)
max_json=80000000       # bytes of JSON once unpacked (about 19 MB today)
keep_days=90
inbox_days=30
max_inbox=20000

d="${XDG_STATE_HOME:-$HOME/.local/state}/io.github.taatzone.scopewatch"
refused=0; [[ $mode == "save" ]] && refused=1
mkdir -p -- "$d" && cd -P -- "$d" || exit "$refused"
# $d must be a real folder of the user's own. The script has moved into it
# and checks that this is where it is, and from here on uses only ".", so a
# link in its place, planted before or meanwhile, can't send a write
# elsewhere. Every write goes to a new file or folder made by mktemp and is
# then renamed into place, and the lock is taken on the folder itself, so
# nothing is ever opened for writing at a predictable path.
[[ ! -L $d && . -ef $d && -O . ]] || exit "$refused"
d=.

# The settings, as JSON from Model.settingsJson. This doesn't wait for the
# lock: a download may hold it for minutes, and the rename is atomic.
if [[ $mode == "save" ]]; then
  t=$(mktemp -- "$d/.settings.json.XXXXXXXX") || exit 1
  if printf '%s\n' "${2:-}" > "$t" && mv -f -T -- "$t" "$d/settings.json"; then exit 0; fi
  rm -f -- "$t"
  exit 1
fi

exec 9<"$d" || exit 0
flock -w 200 9 || exit 0
rm -f -- "$d/lock"   # the lock file older versions used
find "$d" -mindepth 1 -maxdepth 1 -name '.tmp.*' -mmin +60 -exec rm -rf -- {} + 2>/dev/null

# Pause checks, as the widget saved it: when paused, nothing is downloaded,
# whatever mode the widget asked for (it may ask before it has read this).
if [[ -f $d/settings.json ]] && head -c 65536 -- "$d/settings.json" | jq -e '.paused == true' >/dev/null 2>&1; then
  mode=read
fi

now=$(date +%s)
last=$(head -c 20 -- "$d/last" 2>/dev/null)
[[ $last =~ ^[0-9]+$ ]] || last=0

if [[ $mode == "force" ]] || { [[ $mode == "auto" ]] && (( now - last >= min_age )); }; then
  t=$(mktemp -d -- "$d/.tmp.XXXXXXXX") || exit 0
  trap 'rm -rf -- "$t"' EXIT
  ok=()
  for p in "${platforms[@]}"; do
    if curl -fsSL --compressed --proto =https --proto-redir =https --connect-timeout 15 --max-time 90 \
        --max-filesize "$max_download" "$base/${p}_data.json" 2>/dev/null \
      | head -c "$max_json" \
      | jq -r --arg p "$p" -f "$here/extract.jq" > "$t/$p" 2>/dev/null && [[ -s $t/$p ]]; then
      ok+=("$p")
      printf 'OK\t%s\n' "$p"
    else
      printf 'FAIL\t%s\n' "$p"
    fi
  done

  if (( ${#ok[@]} )); then
    (cd -- "$t" && cat -- "${ok[@]}") | LC_ALL=C sort -u > "$t/now"
    seen="$d/seen.tsv"
    [[ -f $seen ]] || seen=/dev/null
    # A platform seen for the first time is saved without calling it new.
    # A program is new when none of its targets were seen before.
    LC_ALL=C awk -F '\t' -v OFS='\t' -v ok=" ${ok[*]} " -v now="$now" -v day=$((now / 86400)) \
        -v keep="$keep_days" -v newf="$t/new" -v seenf="$t/seen" '
      FILENAME == ARGV[1] {
        if (NF == 4 && $4 ~ /^[0-9]+$/) { seen[$1 FS $2 FS $3] = $4; prog[$1 FS $2] = 1; known[$1] = 1 }
        next
      }
      NF == 6 {
        k = $1 FS $3 FS $4
        if (k in cur) next
        cur[k] = 1
        if (!($1 in known)) { base[$1]++; next }
        if (!(k in seen)) {
          isnew = (($1 FS $3) in prog) ? 0 : 1
          print now, $1, $2, $3, $4, $5, $6, isnew > newf
          fresh++
        }
      }
      END {
        for (k in cur) print k, day > seenf
        for (k in seen) if (!(k in cur)) {
          split(k, a, FS)
          if (index(ok, " " a[1] " ") == 0 || seen[k] + keep >= day) print k, seen[k] > seenf
        }
        close(seenf)
        for (p in base) print "BASELINE", p, base[p]
        print "NEW", fresh + 0
      }' "$seen" "$t/now"
    touch -- "$t/new" "$t/seen"
    LC_ALL=C sort -o "$t/seen" -- "$t/seen" && mv -f -T -- "$t/seen" "$d/seen.tsv"
    { [[ -f $d/inbox.tsv ]] && LC_ALL=C awk -F '\t' -v cut=$((now - inbox_days * 86400)) '$1 ~ /^[0-9]+$/ && $1 >= cut' "$d/inbox.tsv"
      cat -- "$t/new"; } | tail -n "$max_inbox" > "$t/inbox" && mv -f -T -- "$t/inbox" "$d/inbox.tsv"
    printf '%s\n' "$now" > "$t/last" && mv -f -T -- "$t/last" "$d/last"
    last=$now
  fi
fi

printf 'LAST\t%s\n' "$last"
printf 'KNOWN\t%s\n' "$( [[ -f $d/seen.tsv ]] && wc -l < "$d/seen.tsv" || echo 0)"
if [[ -f $d/settings.json ]]; then
  printf 'SETTINGS\t%s\n' "$(head -c 65536 -- "$d/settings.json" | tr -d '\n\r\t')"
fi
printf '%s\n' '--8<--'
if [[ -f $d/inbox.tsv ]]; then
  tail -n "$max_inbox" -- "$d/inbox.tsv" | cut -c1-1500 | head -c 6000000
fi
exit 0
