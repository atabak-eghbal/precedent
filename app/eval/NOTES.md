# Matcher evaluation log

Every set is committed before its first run. A set stops being blind once its failures inform a change.

| Run | Commit | Set | Precision (95% CI) | Recall (95% CI) | All correct | Blind? |
|---|---|---|---|---|---|---|
| 1 | b6db8c4 | heldout.json (30, written by the developer) | 0.91 (0.62-0.98) | 0.62 (0.39-0.82) | 22/30 | yes |
| 2 | 7fc4bb3 | heldout.json after three general fixes | 1.00 | 0.94 | 28/30 | no |
| 3 | 0a5f4a3 | heldout-2.json (37, blind case writer) | 0.90 | 0.47 | 25/37 | yes |
| 4 | fda8d04 | heldout / heldout-2 after paired-term rules | 1.00 / 1.00 | 1.00 / 1.00 | 30/30, 37/37 | no |
| **5** | **0156196** | **heldout-3.json (40, second blind case writer)** | **0.94 (0.73-0.99)** | **0.80 (0.58-0.92)** | **33/40** | **yes** |

| 6 | 8627b21 | heldout-3 regression check after review fixes; negatives-dev.json (13, from a review, not blind) | 0.94 / - | 0.85 / - | 34/40, 13/13 | no new tuning on heldout-3 |

Run 5 is the headline: the current matcher on 40 cases nobody tuned for. heldout-3 is not used for tuning.

## What each run changed
- Run 1 -> 2: camelCase-split words failed single-word triggers (CouchDB, NoSQL); no adverb stemming (blindly);
  negation window too short. All three fixed in general form.
- Run 3 -> 4: single trigger phrases cannot express combinations ("personal data near a logging action",
  "retry near charge", "v1 near rename/delete"). Added paired-term rules (`a|b + c|d`), negation inside paired spans,
  and rewrote the seeded decisions' rules. Also fixes the false positive "theme preference in localStorage".

## Known misses in run 5 (left as documented limits)
- Code-style descriptions: a `for` loop around `gateway.capture` is a blind retry, but no retry word appears.
- Indirect polling: "refresh order status each minute", "their cron calls the orders API hourly".
- Vendor names not in any rule: "npm install braintree" (no SDK/library word), "ship the payload to Segment".
- One false positive: "migrate the Mongo audit data into Postgres and delete the Mongo cluster" (the negator comes
  after the trigger).

Reproduce: `cd app && node eval/run.js eval/heldout-3.json` (writes eval/results-heldout-3.json).

## Run 7 (Nov 25, 2026): regression check after review round 2 fixes

Fixes were driven by the round-2 QA reviewer's own probes (not by held-out failures): cues must share the match's
sentence and not be negated, cues match camelCase, "instead"/"migrate"/"replace" negate only in the right shape,
"no-brainer"/"not sure" are not negations, dots inside identifiers do not end sentences. Held-out results are
unchanged: heldout 1.00/1.00, heldout-2 1.00/1.00, heldout-3 precision 0.944 / recall 0.85 (34/40),
negatives-dev 1.00/1.00. Unit tests: 37.
