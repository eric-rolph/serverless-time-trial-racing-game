# Finishing a race as the circuit changes

A race counts on the circuit where its grid formed. If the three-day rotation ends while you race, finish normally. The result stays with that round and uses one of its three attempts. Reload to race the current circuit with its own attempts.

A start on an expired page still lets you race. It cannot change your championship. The result tells you to reload and the downloaded report has no season entry. If your clock moved back behind a saved classification, check the date before reloading. An earlier round stays closed even when it had attempts left.

**Read the save warning before reloading.** If browser storage failed, the new result may exist only in this tab. The previous successful save is still available after a reload.

## Retiring in a stopped race

The red flag freezes the order. If you left the car without reaching the chequered flag, your row keeps its position at the stoppage and shows **Out**. That attempt earns no points, win, fastest lap bonus or goal. The fastest lap badge and point go to the quickest eligible finisher. You can still see your own best lap time.

If you already crossed the finish line, leaving the car during the cooldown preserves the result, including a lapped finish. Completing an earlier lap alone does not count as taking the flag. Drivers still in the race when it stops keep their classification.

**Driver → Season** shows the best attempt. A retirement uses one of your three attempts and cannot remove an earlier win. A missed circuit and a retirement have separate labels. Previously saved scores stay in place.

## Local regression check

Run `node tools/season-rollover-check.mjs` from the repository root through the shared PC queue with Chrome and GPU capacity. It starts its own loopback visitor server and uses a disposable browser profile. The test changes the page clock and scripts the finish after a real grid start.

| Scenario | Expected result |
| --- | --- |
| Win Club across the deadline after five 25-point wins | Round six scores 26, leaving 151 in season one |
| Leave Club open until the deadline passes, then start | Reload prompt, unchanged standings and no season result in the report |
| Load Grand Prix in the next period and win | Season two, round one, two attempts left and 151 points in history |
| Reopen with the clock set back one round | Closed round, unchanged primary and backup |

The [season tests](../worker/test/season-continuity.test.js) also cover recovery from a damaged primary, failed writes and missed rounds. A simulated clock cannot establish long-session performance or player enjoyment.
