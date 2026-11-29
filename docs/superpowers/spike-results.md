# Connection test results

Tested from Instinct over WhatsApp on 2026-11-26. **Gate passed: the web API route works.**

| Question | Result |
|---|---|
| MCP route works | No. Instinct says it currently has no way to connect a custom MCP server |
| Web API route works | Yes. It called ping and returned the secret word |
| Instinct sends the key as `Authorization: Bearer` | Yes (the call needs it). It reused the key from an earlier chat message |
| Longest successful wait (seconds) | Not measured yet |
| File delivered on WhatsApp | Yes |
| Image delivered on WhatsApp | Yes |

`COMMAND_WAIT_MS` = half the longest successful wait, at most 20000: 20000 until measured
`MAX_TRANSFER_BYTES` (default 25 MB): 26214400

Notes: Instinct warned that a key typed in chat should be treated as exposed and rotated.
