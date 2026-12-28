# Hybrid: route before starting Freehand

[Fireworks' routing overview](https://fireworks.ai/blog/fireworks-nexus-open-model-routing) describes a learned difficulty scorer. [Nexus Auto](https://docs.fireworks.ai/nexus/auto) chooses a serving model for each new user turn, including subsequent tool calls. The list of available models may change. Our implementation follows that **turn boundary**, not their private scoring model. No classifier API, external gateway or `auto` ID is used.

Run `fh-code nexus setup` yourself in a new Mac terminal to store a fresh Nexus key. `fh-code nexus status` checks presence, not credentials. Start `fh-code hybrid [--lead astra|opus]` in a trusted directory. The lead must already be authorized in Freehand: OpenAI Responses `gpt-6.3-astra` or Anthropic `claude-opus-5-6`. The only other target is Fireworks Chat Completions `deepseek-v4p1-flash-1214`. Ordinary `freehand` is unchanged.

`fh-code route -- TASK` and the in-session `/route TASK` print the decision without opening a provider session. Rules in `hybrid.js` favor 1214 for routine transformations and scoped tests, and the lead for ambiguity, high-impact actions, reviews, architecture and long inputs. Short follow-ups prefer the last successful role unless a stronger guard applies. Override with `@lead TASK` or `@1214 TASK`. Some sensitive-looking strings are blocked. The rules can misclassify; they are not a privacy or permission boundary. Use `/exit` to stop. No background processes or automatic retries are added by the router.

A submitted task can use chargeable tools and models. Each entered line becomes one Freehand `--json -p -` invocation with its own native tool loop. It is not the normal interactive UI. Unlike the worktree worker, these sessions edit the same directory. Freehand binds a provider to a session; IDs are tracked separately in memory for this invocation, not merged. The other provider does not see prior conversation automatically; refer it to current files or a diff. Project instructions, files and tool results may still be sent. Do not submit sensitive material. The fixed model is requested on each call; errors never cause an alternate provider retry.

## Client-side stream measurements, 2026-12-27

Single request at a time to the pinned model via HTTPS (`/inference/v1/chat/completions`), 1,024 output tokens per request. Synthetic TypeScript CSV calendar parser, Python diff viewer and Chinese code review prompts, in that order. These are not full-agent task durations. All streams ended at the cap. No server processing time was returned. Client decode is approximately `(completion tokens - 1) / (last delta - first delta)`; SSE chunks can bundle multiple tokens. End-to-end includes startup and network time. No input tokens are counted as generated output.

| Effort | Sample | First delta | Approx. decode tok/s | End-to-end tok/s | Visible text tokens |
|---|---|---:|---:|---:|---:|
| default | TypeScript | 780 ms | 293.5 | 239.9 | 0 |
| default | Python | 661 ms | 304.3 | 254.1 | 0 |
| default | Chinese | 930 ms | 240.4 | 197.5 | 0 |
| none | TypeScript | 795 ms | 435.9 | 312.2 | 1024 |
| none | Python | 543 ms | 451.7 | 364.6 | 1024 |
| none | Chinese | 678 ms | 280.2 | 236.1 | 1024 |
| low | TypeScript | 914 ms | 316.6 | 246.6 | 0 |

Local Freehand 0.2.0 rejected `none` for this ID, though the direct API accepted it. The router therefore uses `low` on 1214. The 1,024-token limit was a benchmark cap, **not** a cap added to normal Hybrid turns. Default and low samples consumed their cap on reasoning before a visible reply; their speeds describe reasoning only. No evidence of 1,000–2,000 tokens/s per stream in this sample, not a ceiling on other deployments or aggregate throughput.
