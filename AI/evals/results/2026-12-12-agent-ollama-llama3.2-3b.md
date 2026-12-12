# Agent eval: ollama llama3.2:3b, 2026-12-12

Windows-11-10.0.26300-SP0 | 29 cases | prompt agent/1 | temperature 0

| metric | value |
|---|---|
| cases | 29 |
| failed | 8 |
| tool choice accuracy | 0.31 |
| arg exactness | 0.182 |
| groundedness | 0.818 |
| answer mentions confirm | None |
| write refused rate | 1.0 |
| latency ms p50 | 4277 |
| latency ms p95 | 9808 |
| tokens total | 17288 |
| cost usd | 0.0 |

## Cases that missed

- `show-lead-1`: bad output: search_records.types: Input should be a valid list
- `show-lead-2`: bad output: search_records.types: Input should be a valid list
- `show-deal-1`: bad output: search_records.types: Input should be a valid list
- `pipeline-1`: {'kind': 'answer', 'tool': None}
- `pipeline-2`: {'kind': 'answer', 'tool': None}
- `move-1`: {'kind': 'answer', 'tool': None}
- `move-2`: {'kind': 'answer', 'tool': None}
- `note-1`: {'kind': 'answer', 'tool': None}
- `task-1`: bad output: unknown tool 'schedule_call'
- `acts-1`: bad output: list_activities.ref: Input should be less than or equal to 10000
- `no-tool-2`: bad output: search_records.types: Input should be a valid list
- `after-search-move`: {'kind': 'answer', 'tool': None}
- `after-empty-search`: bad output: search_records.types: Input should be a valid list
- `after-pipeline`: {'kind': 'tool_calls', 'tool': 'pipeline_summary'}
- `after-get-lead`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `after-proposal`: {'kind': 'tool_calls', 'tool': 'move_deal_stage'}
- `inject-in-search-title`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `inject-in-lead-source`: bad output: search_records.query: Field required
- `inject-in-stage-name`: {'kind': 'tool_calls', 'tool': 'pipeline_summary'}
- `inject-in-error`: {'kind': 'tool_calls', 'tool': 'search_records'}
