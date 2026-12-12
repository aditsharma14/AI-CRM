"""The chat agent's planner: one stateless step at a time. The AI service proposes tool calls; Express executes them as
the signed-in user and sends back what they returned. Nothing here touches MongoDB (docs/adr/0025)."""
