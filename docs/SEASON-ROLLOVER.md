# Finishing a race as the circuit changes

A race counts on the circuit where its grid formed. If the three-day rotation ends while you race, finish normally. The result stays with that round and uses one of its three attempts. Reload to race the current circuit with its own attempts.

A start on an expired page still lets you race. It cannot change your championship. The result tells you to reload and the downloaded report has no season entry. If your clock moved back behind a saved classification, check the date before reloading. An earlier round stays closed even when it had attempts left.

**Read the save warning before reloading.** If browser storage failed, the new result may exist only in this tab. The previous successful save is still available after a reload.

## Local regression check

Run `node tools/season-rollover-check.mjs` from the repository root through the shared PC queue with Chrome and GPU capacity. It starts its own loopback visitor server and uses a disposable browser profile. The test changes the page clock and scripts the finish after a real grid start.

| Scenario | Expected result |
| --- | --- |
| Win Club across the deadline after five 25-point wins | Round six scores 26, leaving 151 in season one |
| Leave Club open until the deadline passes, then start | Reload prompt, unchanged standings and no season result in the report |
| Load Grand Prix in the next period and win | Season two, round one, two attempts left and 151 points in history |
| Reopen with the clock set back one round | Closed round, unchanged primary and backup |

The [season tests](../worker/test/season-continuity.test.js) also cover recovery from a damaged primary, failed writes and missed rounds. A simulated clock cannot establish long-session performance or player enjoyment.
