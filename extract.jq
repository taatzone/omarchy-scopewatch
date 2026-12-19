# Scope Watch: turn one platform's file from bounty-targets-data into rows of
#   platform  program  program-url  target  type  paid(1/0)
# separated by tabs, one per in-scope target of an open program.
#
# Every field is text someone else wrote. Control and formatting characters
# (tabs and newlines among them) become spaces, so a field can't split a row
# or hide what it says, and each field is cut to a fixed length.
# Targets the platform redacts ("█████") are left out.

def c(n): (. // "") | tostring
  | gsub("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]"; " ")
  | gsub("^ +| +$"; "")
  | .[0:n];

def num: (. // 0) | if type == "number" then . elif type == "string" then (tonumber? // 0) else 0 end;

def row(name; url; target; kind; paid):
  [$p, (name | c(200)), (url | c(300)), (target | c(400)), (kind | c(40)), (if paid then "1" else "0" end)]
  | select(.[3] != "" and (.[3] | test("█") | not))
  | @tsv;

.[]? | objects | . as $g
| if $p == "hackerone" then
    select(.submission_state == "open") | (.targets.in_scope? // []) | .[]? | objects
    | row($g.name; $g.url; .asset_identifier; .asset_type; (.eligible_for_bounty == true and $g.offers_bounties == true))
  elif $p == "bugcrowd" then
    (.targets.in_scope? // []) | .[]? | objects
    | row($g.name; $g.url; (if ((.uri // "") | tostring) != "" then .uri else .target end); .type; (($g.max_payout | num) > 0))
  elif $p == "intigriti" then
    select(.status == "open") | (.targets.in_scope? // []) | .[]? | objects
    | row($g.name; $g.url; .endpoint; .type; (($g.max_bounty.value? | num) > 0))
  elif $p == "yeswehack" then
    select(.disabled != true) | (.targets.in_scope? // []) | .[]? | objects
    | row($g.name; ("https://yeswehack.com/programs/" + ($g.id | c(100))); .target; .type; (($g.max_bounty | num) > 0))
  else empty end
