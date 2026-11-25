# Matcher evaluation log

| Run | Commit | Set | Precision (95% CI) | Recall (95% CI) | All correct | Blind? |
|---|---|---|---|---|---|---|
| 1 | b6db8c4 | heldout.json (30) | 0.91 (0.62-0.98) | 0.62 (0.39-0.82) | 22/30 | yes |
| 2 | after fix | heldout.json (30) | 1.00 | 0.94 | 28/30 | **no**: three general bugs found by run 1 were fixed |

Run 1 misses and what changed:
- "CouchDB", "NoSQL": camelCase splitting broke single-word triggers. Fixed by matching joined tokens.
- "blindly retry": no -ly stemming. Fixed.
- "Stop storing the JWT in local storage": negation window of 4 tokens too short. Widened to 6.
- Not fixed on purpose (would be tuning trigger lists to the test): "save the cart client side",
  "store session data in the browser". These are trigger-coverage gaps; in the product, Rovo proposes triggers
  and the owner approves them.

Because heldout.json has now informed fixes, final numbers will come from a new frozen set (heldout-2.json).
Reproduce: `node eval/run.js eval/heldout.json` (writes eval/results-heldout.json).
