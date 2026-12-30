# Demonstration script

Record the running application, not slides. Target length: 6 minutes. Use only the synthetic demo data, and keep `.env` files, keys and other browser tabs off screen.

## Set up

```bash
docker compose up --build
npm test -w apps/api -- consistency
```

## Scenes

|   # | Show                                                              | Say                                                                                     |
| --: | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
|   1 | Set one hotel's inventory to a single room for a date             | Everyone wants the last room.                                                           |
|   2 | Two browsers press Reserve at the same moment                     | One gets the hold, the other is told it is sold out.                                    |
|   3 | Pay with `tok_declined`, then `tok_success`                       | A failed payment can be retried.                                                        |
|   4 | Pay with `tok_timeout`, then press Pay again                      | The answer was lost, so a second charge is refused until the webhook settles the first. |
|   5 | Run `npm test -w apps/api -- consistency -t "concurrent payment"` | Ten payment requests at once, one charge.                                               |
|   6 | Migration `0002_one_pending_payment`                              | The database enforces the rule, not only the code.                                      |

## Before you publish

- Every number you say must be on screen or in a committed report.
- Say which parts are simulated; the list is in the README.
- Upload to YouTube, then put the link in the README next to "Demonstration video".
