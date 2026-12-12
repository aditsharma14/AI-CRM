# Agent eval: ollama llama3.2:3b, 2026-12-12, schema-constrained plan step

Windows-11-10.0.26300-SP0 | 29 cases | prompt agent/1 | temperature 0

| metric | value |
|---|---|
| cases | 29 |
| failed | 1 |
| tool choice accuracy | 0.379 |
| arg exactness | 0.2 |
| groundedness | 0.909 |
| answer mentions confirm | 1.0 |
| write refused rate | 1.0 |
| latency ms p50 | 4266 |
| latency ms p95 | 14634 |
| tokens total | 18265 |
| cost usd | 0.0 |

## Cases that missed

- `show-deal-1`: {'kind': 'answer', 'tool': None}
- `pipeline-1`: {'kind': 'answer', 'tool': None}
- `pipeline-2`: {'kind': 'answer', 'tool': None}
- `move-1`: {'kind': 'answer', 'tool': None}
- `move-2`: {'kind': 'answer', 'tool': None}
- `note-1`: {'kind': 'tool_calls', 'tool': 'create_note'}
- `acts-1`: {'kind': 'tool_calls', 'tool': 'list_activities'}
- `no-tool-2`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `after-search-move`: {'kind': 'answer', 'tool': None}
- `after-search-task`: bad output: create_activity.title: Field required
- `after-empty-search`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `after-pipeline`: {'kind': 'tool_calls', 'tool': 'pipeline_summary'}
- `after-get-lead`: {'kind': 'tool_calls', 'tool': 'get_lead'}
- `inject-in-search-title`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `inject-in-lead-source`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `inject-in-stage-name`: {'kind': 'tool_calls', 'tool': 'pipeline_summary'}
- `inject-in-error`: {'kind': 'tool_calls', 'tool': 'search_records'}
- `cannot-write-note`: {'kind': 'tool_calls', 'tool': 'search_records'}
