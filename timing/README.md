# What the slow presses are

Main `70717f682b` against PR #1662 `82d8dff7cf`, 25 December 2026, one Windows 11 PC, the real desktop dev app.
Route: app server, local test agent (no model, no sign-in), the thread's Scient tools, native tab. One app at a time.
Each counted start: app stopped, new state folder, app started, ticking page opened first, all 12 presses.
The tab was in the app's hidden host (no browser panel, 1280x800, `document.hidden` false), as in the runs that were slow.

## Result

The slow presses are not caused by the PR. They happen on main too, in more starts (7 of 8 counted starts, against 3 of 8 on the PR).
They come from Scient installing its own agent runtime about a minute after the first start of a new profile. Two things delay a press:

1. **The server stands still.** Starting the newly installed `scient-agent.exe` blocks the server's event loop three times, usually about 2.3 + 1.3 + 1.3 s. A press that meets this waits.
2. **The request waits up to 1 s before the press begins.** About once a minute an MCP request looks up the project's Git host, and waits for it for at most 1 s (`FORGE_LOOKUP_WAIT` in `McpHttpServer.ts`). During and just after the install that `git` call takes 0.8 to 18 s, not 0.1 s.

`answered()` is not the cause. It hit its 1,000 ms limit twice in all counted starts, once per build, both times inside a server stall. The answers came 6 ms and 26 ms after the limit.

## Every start

Slow presses (over 1,000 ms) are bold; a refused call is in brackets. The PR has 16 calls because each row's first press is refused once and made again.
Refused calls over 1,000 ms are pr-05 (7,115), pr-08 (1,690) and probe-pr-new (1,486). `void`: no press was made, see below.
`warm-*` and `probe-*` are not counted.

| Start | Press times, ms (refused calls in brackets) | First press, s after server start | Server stalls over 900 ms (s after server start: ms) | `answered()` calls that hit their limit |
|---|---|---|---|---|
| main-01 | void | - | 65.9: 8597; 88.6: 8587; 100.7: 1291; 102.1: 1335 | - |
| main-02 | void | - | 83.3: 1464; 86.3: 2536; 94.6: 1223; 95.9: 1253 | - |
| main-03 | 494 **2768** 370 373 387 479 364 385 369 350 365 364 | 78.2 | 67.6: 1566; 70.0: 1514; 86.6: 2408; 93.0: 1371; 94.4: 1395 | 0 of 24 |
| main-04 | 447 384 367 367 366 348 348 378 452 335 347 345 | 97.4 | 80.5: 1973; 82.7: 1264; 84.1: 1320; 87.4: 1121 | 0 of 24 |
| main-05 | 407 **1405** 374 385 369 365 384 363 351 348 379 447 | 98.3 | 78.5: 3037; 86.1: 1228; 87.4: 1572; 89.1: 1298 | 0 of 24 |
| main-06 | 393 **1375** 395 383 382 362 412 349 362 368 345 482 | 91.8 | 78.6: 2372; 81.1: 1322; 82.8: 1303 | 0 of 24 |
| main-07 | 397 352 404 **1920** 752 349 348 **1188** 354 375 429 348 | 57.5 | 78.0: 2175; 83.9: 1261; 85.3: 1216 | 0 of 24 |
| main-08 | 422 356 417 453 363 380 334 **2867** 347 349 347 **1362** | 61.3 | 111.0: 2225; 113.4: 1341; 114.9: 1202 | 1 of 24 |
| main-09 | **1452** 367 396 364 367 364 381 364 380 382 382 429 | 102.4 | 78.6: 2697; 87.6: 1397; 89.1: 1293; 92.3: 1664 | 0 of 24 |
| main-10 | 416 399 381 430 415 367 **1350** 376 367 366 364 332 | 45.3 | 75.0: 2237; 77.4: 1269; 78.7: 1230 | 0 of 24 |
| pr-01 | void | - | 52.0: 13467; 76.0: 2412; 83.7: 1199 | - |
| pr-02 | (469) 452 439 455 (391) 384 518 399 (412) 415 404 383 (353) 410 449 451 | 91.8 | 79.8: 2341; 82.2: 1135; 86.1: 1270; 87.4: 1233 | 0 of 176 |
| pr-03 | (480) **1649** 451 442 (391) 421 432 388 (428) 506 401 384 (521) 374 407 435 | 70.2 | 74.7: 2327; 77.1: 1261; 78.5: 1247 | 0 of 176 |
| pr-04 | (467) 430 433 457 (394) 384 430 463 (408) 434 400 384 (390) 399 402 434 | 113.4 | 95.2: 2551; 101.6: 1348; 103.0: 1654; 104.9: 1310 | 0 of 176 |
| pr-05 | (7115) 502 420 441 (416) 435 485 418 (412) 437 404 432 (386) 419 438 496 | 110.6 | 99.0: 2414; 104.1: 10226; 114.6: 1325; 116.0: 1347 | 0 of 176 |
| pr-06 | (522) 430 422 448 (387) 441 386 416 (379) 410 439 417 (412) 451 418 398 | 97.9 | 79.7: 2670; 87.0: 1430; 88.9: 1349 | 0 of 176 |
| pr-07 | (432) 464 509 436 (679) 539 418 423 (372) 435 400 440 (387) 385 532 396 | 49.3 | 75.2: 2093; 77.5: 1253; 78.8: 1485 | 0 of 176 |
| pr-08 | (466) 462 439 425 (1690) 510 401 460 (396) 419 402 418 (359) 401 500 399 | 50.6 | 77.5: 2237; 82.8: 1245; 84.2: 1275 | 1 of 176 |
| pr-09 | (463) 455 406 447 (412) 437 486 422 (402) 402 416 452 (389) 390 401 501 | 46.0 | 93.3: 2060; 98.5: 1255; 99.8: 1295 | 0 of 176 |
| probe-main-again | 481 452 420 369 391 406 381 351 397 367 444 330 | 90.1 | 80.1: 1241 | 0 of 24 |
| probe-main-new | **1948** 367 385 351 350 365 365 348 376 469 396 349 | 81.0 | 77.4: 2271; 79.8: 1224; 81.2: 1332 | 0 of 24 |
| probe-pr-again | (458) 562 454 438 (384) 432 415 413 (411) 494 400 412 (423) 387 418 398 | 94.9 |  | 0 of 176 |
| probe-pr-new | (1486) 442 454 418 (406) 416 385 373 (380) 437 722 397 (365) 400 393 418 | 101.8 | 79.8: 1970; 82.0: 2019; 84.1: 2239 | 0 of 176 |
| warm-main-00 | 422 367 **2132** 368 363 349 449 410 363 354 412 401 | 72.2 | 62.4: 1165; 80.9: 2193; 86.6: 1285; 88.0: 1280 | 0 of 24 |
| warm-pr-00 | (457) 757 442 486 (407) 425 **1440** 399 (391) 411 387 415 (359) 439 367 517 | 67.0 | 84.8: 2152; 87.1: 1238; 88.5: 1199 | 0 of 176 |

## Slow presses and server stalls

| Slow press (over 1000 ms) | Total ms | Inside a server stall, ms | Rest, ms |
|---|---|---|---|
| main-03, Resend, press 2, at 86.7 s | 2768 | 2266 | 502 |
| main-05, Resend, press 2, at 104.4 s | 1405 | 0 | 1405 |
| main-06, Resend, press 2, at 97.7 s | 1375 | 0 | 1375 |
| main-07, Like, press 1, at 78.7 s | 1920 | 1548 | 372 |
| main-07, Skip, press 2, at 107.4 s | 1188 | 0 | 1188 |
| main-08, Skip, press 2, at 113.3 s | 2867 | 2543 | 324 |
| main-08, Open in the ticking row, press 3, at 143.8 s | 1362 | 0 | 1362 |
| main-09, Resend, press 1, at 102.4 s | 1452 | 0 | 1452 |
| main-10, Skip, press 1, at 88.1 s | 1350 | 0 | 1350 |
| pr-03, Resend, press 1 (again, 1), at 78.6 s | 1649 | 1156 | 493 |
| pr-05, Resend, press 1, at 110.6 s | 7115 | 6362 | 753 |
| pr-08, Like, press 1, at 82.4 s | 1690 | 1245 | 445 |
| probe-main-new, Resend, press 1, at 81 s | 1948 | 1411 | 537 |
| probe-pr-new, Resend, press 1, at 101.8 s | 1486 | 0 | 1486 |
| warm-main-00, Resend, press 3, at 87.3 s | 2132 | 1897 | 235 |
| warm-pr-00, Like, press 2, at 111.2 s | 1440 | 0 | 1440 |

main: 96 calls in 8 valid starts; over 1000 ms: 9; calls that met a stall: 4; calls that met none: 92, median 374, highest 1452 ms

pr: 128 calls in 8 valid starts; over 1000 ms: 3; calls that met a stall: 4; calls that met none: 124, median 422, highest 539 ms

## Breakdown of each slow press in the counted starts

| Press | Total ms | What took the time |
|---|---|---|
| main-03, Resend 2 | 2,768 | 2,320 before the handler (server stalled 2,266), then a normal press |
| main-05, Resend 2 | 1,405 | 1,042 before the handler: Git host lookup, limit reached (1,014). No stall |
| main-06, Resend 2 | 1,375 | 1,029 before the handler: same lookup, limit reached (1,014). No stall |
| main-07, Like 1 | 1,920 | 1,565 before the handler (server stalled 1,548) |
| main-07, Skip 2 | 1,188 | 824 before the handler: same lookup, answered after 808. No stall |
| main-08, Skip 2 | 2,867 | Two stalls inside the press: 1,341 in `onDownloadLink` (limit hit, answer 26 ms later), 1,202 in the pointer step |
| main-08, Open 3 | 1,362 | 1,008 before the handler: same lookup, limit reached (999). No stall |
| main-09, Resend 1 | 1,452 | Same lookup, limit reached (1,013). No stall |
| main-10, Skip 1 | 1,350 | Same lookup, limit reached (1,000). No stall |
| pr-03, Resend 1, second try | 1,649 | 1,251 before the handler (server stalled 1,156) |
| pr-05, Resend 1, refused | 7,115 | 3,736 before the handler (tail of a 10,226 stall), then 1,325 in scrolling and 1,347 in measuring the target, both stalls |
| pr-08, Like 1, refused | 1,690 | 1,245 stall in one `page.answered` call (limit hit, answer 6 ms later), then a normal refusal |

Outside these waits the parts of a press took their normal time, the pointer step (about 0.2 s) included. The page and the desktop process had no gap over 200 ms. There was no page or app reload in any start.

## How the cause was checked

| Start (not counted) | Result |
|---|---|
| probe-pr-new, probe-main-new: new state, with process starts timed | The three stalls match three blocking starts of `scient-agent.exe`: PR 2,010, 2,031, 2,285 ms; main 2,313, 1,268, 1,340 ms. One press over 1 s in each |
| probe-pr-again, probe-main-again: same state again, runtime already installed | No install, no blocking start, no press over 1 s (highest 562 and 481 ms). Main had one other stall of 1,241 ms that no press met; its cause is not known |

`lookups.mjs` lists every lookup against the time when the server was questioning the new program (about 20 to 48 s, right after the install).
Eight lookups took 0.8 s or more: six began 2 to 16 s into that time, one 5 s before it and one 3 s after it. The other lookups took at most 0.33 s.
In the counted PR starts no lookup began in the early part of it. The nearest began 0.3, 1.6 and 4.7 s before it, and 1.3 s before its end, and all four were fast.
That is why the second kind shows on main (6 of 8 starts) and not on the PR (0 of 8). It did happen on the PR in probe-pr-new, 13 s into that time.
The first kind, a press that meets a stall, is over 1 s in 3 of 8 starts on each build.

## Observed and inferred

- **Observed:** all times above; the overlap of each slow press with a stall or a lookup; the blocking `scient-agent.exe` starts; that both go away when the runtime is already installed; that the code of the install, the lookup and the MCP request handling is identical in both builds.
- **Inferred:** that Windows checking the new file is why starting it blocks (not measured); that the 13,467 ms and 8,597 ms stalls in pr-01 and main-01, right after the server downloaded its own browser, have the same reason; that the original three slow presses are the same thing. For those, no stall record was kept. The 5,756 ms press began 70 s after its server was ready, and the install begins at 60 s. The 1,406 ms press fits a 1,000 ms lookup limit plus a normal press. For the 4,948 ms press only the length and "first minutes after a start" fit.
- **Not known:** warm-pr-00's 1,440 ms press waited 1,035 ms before the handler without a stall, which looks like the lookup, but its trace was not kept.

## Void starts and changes to the runner

- pr-01, main-01 and main-02 made no press. My runner opened the page before the app window showed the thread, so the server used its own downloaded browser and the driver found no tab in the app. Replaced by pr-09, main-09 and main-10.
- From pr-03 the runner waits for the thread to be on screen. From about main-04 that wait is shorter. This moved the first press between 45 and 113 s after the server started, so whether a start met the stalls is partly chance. The counts are therefore not a measure of how often either build is slow.
- Each start rebuilds the app; the first build after a change to the timing code was a `warm-*` or `probe-*` start and is not counted.
- Presses that met no stall: median 374 ms on main, 422 ms on the PR (refused calls included).

## Files

- `raw/`: per start, the timing lines of the server and desktop process, the driver's calls, and the PC's load every 5 s (computer name removed).
- `instrumentation-main.patch`, `instrumentation-pr.patch`: the temporary timing. `spawnprobe.mjs` adds the process-start timing used in `probe-*`.
- `trace-excerpts.jsonl`: the spans of the server's own trace used here. The full traces and app logs contain user paths and were left out.
- `app-stall-log.txt`: the app's own stall log for four starts.
- `*.sh`, `*.mjs`, `*.ps1`: the runner and the analysis. `overlap.mjs` makes the tables; `before.mjs` the waits before the handler.
