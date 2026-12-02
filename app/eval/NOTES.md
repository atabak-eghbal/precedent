# Matcher evaluation log

Every set is committed before its first run. A set stops being blind once its failures inform a change.

| Run | Commit | Set | Precision (95% CI) | Recall (95% CI) | All correct | Blind? |
|---|---|---|---|---|---|---|
| 1 | d0d61fc | heldout.json (30, written by the developer) | 0.91 (0.62-0.98) | 0.62 (0.39-0.82) | 22/30 | yes |
| 2 | 9fbc79b | heldout.json after three general fixes | 1.00 | 0.94 | 28/30 | no |
| 3 | 4eace29 | heldout-2.json (37, blind case writer) | 0.90 | 0.47 | 25/37 | yes |
| 4 | 01c7c79 | heldout / heldout-2 after paired-term rules | 1.00 / 1.00 | 1.00 / 1.00 | 30/30, 37/37 | no |
| **5** | **faf23a8** | **heldout-3.json (40, second blind case writer)** | **0.94 (0.73-0.99)** | **0.80 (0.58-0.92)** | **33/40** | **yes** |

| 6 | e8cf565 | heldout-3 regression check after review fixes; negatives-dev.json (13, from a review, not blind) | 0.94 / - | 0.85 / - | 34/40, 13/13 | no new tuning on heldout-3 |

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

## Capture eval, blind run 1 (Nov 26, 2026): page -> Rovo-captured rules -> verdicts

eval/capture-eval.json (frozen before the run; independent author; 3 unfamiliar pages from other teams, 36 tickets,
14 conflicts). The Rovo agent captured 3 decisions per page in the real Confluence UI (9 total, all real decisions,
no open questions captured); tickets were checked against only those 9.
Result: precision 0.80, recall 0.29 (TP 4, FP 1, FN 10, TN 21). Raw rows: eval/results-capture-eval.json.
Why recall is low (rule quality, not extraction): agent-written triggers required the qualifier violations only imply
("persist + attachment + unencrypted"); compliance cues were generic topic words that violating tickets also use
("operation identifier", "gateway", "60 minutes"); synonym lists were narrow; numeric thresholds ("two-hour expiry"
vs "within 60 minutes") are beyond lexical matching; two misses are violations of "prefer" rules, which by design are
reported as deviations, not conflicts. This set is now used; the follow-up is measured on a new blind set.

## Capture eval, blind run 2 (Nov 26, 2026): new pages, new teams, improved rule-writing guidance

eval/capture-eval-2.json (frozen before the run; independent author; API, web performance and database teams; 36
tickets, 14 conflicts). The agent ran with the new guidance (two-group triggers, broad paraphrases, specific cues,
three violating self-tests) and captured all 9 decisions; Rovo-recorded decisions were active (detection fix verified).
Result counting conflicts and prefer-rule deviations: precision 0.56, recall 0.71 (TP 10, FP 8, FN 4, TN 14);
conflicts only: precision 0.53, recall 0.64. Raw rows: eval/results-capture-eval-2.json.
All 8 false positives come from "require" rules (they flag any mention of the topic that lacks the required phrase,
e.g. every migration or index ticket against "set lock_timeout"); require rules also give 6 of the 10 true positives.
Next: separate "applies to" topics (reminder) from explicit violations (conflict) for require rules.

## Capture eval, blind run 3 (Nov 26, 2026): third set (observability, search, identity)

eval/capture-eval-3.json (frozen before the run; independent author; 36 tickets, 14 conflicts). The agent captured all
9 decisions, but filled no "applies to" topics, so the new reminder path was not exercised by Rovo in this run.
Result counting conflicts and prefer-rule deviations: precision 0.56, recall 0.64 (TP 9, FP 7, FN 5, TN 15);
conflicts only: precision 0.50, recall 0.43. Raw rows: eval/results-capture-eval-3.json.
Errors are paraphrase in both directions: compliant tickets restating a requirement in other words (false positives)
and violations described indirectly ("convert accented letters to unaccented equivalents") (false negatives).

## Summary of what the evaluations show (for the README)
- Curated rules on independent tickets (seeded decisions, heldout-3, blind run 5): precision 0.94, recall 0.80.
- Full chain on unseen pages (Rovo writes the rules, no human edits): about 0.55 precision and 0.65 recall
  (capture runs 2 and 3), up from 0.80 / 0.29 before the rule-writing guidance (run 1). Rovo extraction itself was
  reliable: 27 of 27 real decisions captured across 9 pages, no open question captured as a decision.
- Practical reading: Rovo-drafted rules are a starting point; the rule preview, the three-example self-test, human
  approval and "Not a conflict" exist because wording-based matching of paraphrased work has a ceiling.

## Run 8 (Dec 1, 2026): regression check on the current matcher

No matcher changes since run 7 were driven by held-out failures. Results at fdc7bfa: heldout 30/30, heldout-2 37/37,
heldout-3 precision 0.944 / recall 0.85 (35/40, 16/20 exact decision ids), negatives-dev 13/13. The results-*.json
files now hold this run. Unit tests: 65 (60 at the time of the run, plus 5 flag-storage tests).
