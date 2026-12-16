\# Role Seed Test Fixtures



These fixtures test role seed validation for DT-02.



\## Good Fixture



\- `good/valid-role.json`: A valid role seed with two skills and a valid prerequisite relationship.



\## Bad Fixtures



Each invalid fixture is expected to be rejected completely by the role seed loader.



| Fixture | Purpose |

|---|---|

| duplicate-skill-key | Detects repeated skill keys |

| invalid-target-level | Rejects target levels outside 0–3 |

| invalid-importance | Rejects importance outside 1–3 |

| invalid-stage | Rejects stages outside 1–4 |

| missing-prerequisite | Rejects unknown prerequisite keys |

| later-stage-prerequisite | Rejects prerequisites placed in a later stage |

| prerequisite-loop | Rejects circular prerequisite dependencies |

| missing-field | Rejects a skill missing its target level |

| duplicate-role | Rejects two files with the same role name |



\## Running the Tests



From the repository root, run:



```bash

npm test --workspace @ai-mentor/api

```



The tests verify that valid fixtures load successfully and invalid fixtures are rejected without returning partial results.
