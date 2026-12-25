| Start | Call times, ms | Presses that went through | Refused | Clicks the page received | Errors or missing | First press, s after the server answered |
|---|---|---|---|---|---|---|
| main-01 | 475 368 384 366 364 348 367 346 346 432 348 328 | 12 | 0 | 12 | 0 | 90.3 |
| main-02 | 392 433 352 366 382 349 366 364 349 361 430 367 | 12 | 0 | 12 | 0 | 82.6 |
| main-03 | **4084** 368 383 **1385** 379 362 365 362 370 353 365 462 | 12 | 0 | 12 | 0 | 71.3 |
| main-04 | **2426** 408 368 368 419 351 348 371 363 448 348 364 | 12 | 0 | 12 | 0 | 72.3 |
| main-05 | **2194** 379 794 432 **1364** 364 350 346 404 348 349 366 | 12 | 0 | 12 | 0 | 73.4 |
| main-06 | 410 366 383 356 364 368 348 444 350 349 367 371 | 12 | 0 | 12 | 0 | 79.2 |
| main-07 | **2464** 369 348 **1385** 347 346 352 346 350 349 386 367 | 12 | 0 | 12 | 0 | 73.0 |
| main-08 | 412 402 365 358 350 399 398 365 368 433 367 365 | 12 | 0 | 12 | 0 | 98.6 |
| pr-01 | (441) 443 400 439 (372) 425 397 514 (433) 395 431 382 (369) 384 399 397 | 12 | 4 | 12 | 0 | 129.0 |
| pr-02 | void: Error: no such page on the debugging port | | | | | |
| pr-03 | (**2875**) 412 419 402 (381) **1409** 383 384 (393) 434 416 396 (384) 411 546 364 | 12 | 4 | 12 | 0 | 72.5 |
| pr-04 | (231) **1496** 420 419 (463) 389 392 401 (353) 419 409 490 (376) 399 431 384 | 12 | 4 | 12 | 0 | 75.9 |
| pr-05 | (442) 471 **10368** 455 (407) 406 446 415 (385) 423 398 400 (385) 403 399 417 | 12 | 4 | 12 | 0 | 76.3 |
| pr-06 | (**2860**) **1306** 418 **1420** (471) 402 400 414 (388) 417 397 445 (459) 419 381 392 | 12 | 4 | 12 | 0 | 72.2 |
| pr-07 | (437) **2801** 437 406 (397) 403 418 383 (377) 418 402 499 (387) 418 415 398 | 12 | 4 | 12 | 0 | 70.5 |
| pr-08 | (**3212**) 429 419 **1438** (394) 391 432 399 (344) 439 404 524 (453) 401 381 433 | 12 | 4 | 12 | 0 | 73.9 |
| pr-09 | (448) 429 415 420 (393) 434 402 414 (383) 450 391 401 (379) 419 399 397 | 12 | 4 | 12 | 0 | 96.7 |
| warm-main | 407 401 433 359 369 352 349 347 368 399 450 350 | 12 | 0 | 12 | 0 | 80.1 |
| warm-pr | (457) **1430** 460 412 (393) 467 403 426 (370) 418 515 401 (391) 482 397 399 | 12 | 4 | 12 | 0 | 84.5 |

| Call over 1000 ms | Total ms | Before the tool call began, ms | Request authentication, ms | Stretches with nothing in the server's trace, ms into the call | Runtime install | Rest, ms |
|---|---|---|---|---|---|---|
| main-03, Resend, press 1, at 71.3 s | 4084 | 1267 | 0 | 0-1266, 1395-2655, 2699-3974 | running | 283 |
| main-03, Like, press 1, at 96.7 s | 1385 | 1026 | 1013 | 17-1025 | ended 12 s before | 372 |
| main-04, Resend, press 1, at 72.3 s | 2426 | 1963 | 102 | 0-1860 | running | 464 |
| main-05, Resend, press 1, at 73.4 s | 2194 | 556 | 0 | 0-554, 639-1866 | running | 412 |
| main-05, Like, press 2, at 104.0 s | 1364 | 1007 | 999 | none | ended 25 s before | 365 |
| main-07, Resend, press 1, at 73.0 s | 2464 | 818 | 0 | 0-816, 899-2123 | running | 424 |
| main-07, Like, press 1, at 100.3 s | 1385 | 1022 | 1003 | 26-1020 | ended 15 s before | 382 |
| pr-03, Resend, press 1, refused, at 72.5 s | 2875 | 19 | 0 | 144-1421, 1482-2755 | running | 306 |
| pr-03, Like, press 1 (again, 1), at 108.1 s | 1409 | 1019 | 1013 | none | ended 26 s before | 396 |
| pr-04, Resend, press 1 (again, 1), at 82.7 s | 1496 | 1046 | 92 | 0-952 | running | 452 |
| pr-05, Resend, press 2, at 90.3 s | 10368 | 7103 | 211 | 0-4500, 4813-6787, 7114-8367, 8789-9921 | running | 1298 |
| pr-06, Resend, press 1, refused, at 72.2 s | 2860 | 1 | 0 | 85-2470 | running | 466 |
| pr-06, Resend, press 1 (again, 1), at 80.7 s | 1306 | 848 | 1 | 0-846 | running | 459 |
| pr-06, Resend, press 3, at 96.8 s | 1420 | 1012 | 1014 | 4-1012 | ended 10 s before | 408 |
| pr-07, Resend, press 1 (again, 1), at 77.4 s | 2801 | 2344 | 1402 | 0-941, 954-2343 | running | 458 |
| pr-08, Resend, press 1, refused, at 73.9 s | 3212 | 335 | 1 | 0-333, 463-1735, 1778-3082 | running | 298 |
| pr-08, Resend, press 3, at 96.9 s | 1438 | 1016 | 1014 | none | ended 14 s before | 424 |
| warm-pr, Resend, press 1 (again, 1), at 91.5 s | 1430 | 1008 | 1005 | 10-1007 | ended 7 s before | 425 |

main: 8 starts; 96 presses went through, median 367, over 1000: 7, highest 4084; 0 refused, median -, over 1000: 0; starts with a call over 1000: 4
  preview_open: 8 calls, median 5530, highest 6186
  preview_snapshot: 96 calls, median 39, highest 1272
  preview_status: 8 calls, median 14, highest 15

pr: 8 starts; 96 presses went through, median 415, over 1000: 7, highest 10368; 32 refused, median 393, over 1000: 3; starts with a call over 1000: 6
  preview_open: 8 calls, median 4312, highest 11502
  preview_snapshot: 96 calls, median 42, highest 4761
  preview_status: 8 calls, median 15, highest 17
