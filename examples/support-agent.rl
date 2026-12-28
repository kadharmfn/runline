# Support agent with guardrails and a handoff
run "Customer asks for a refund"  model=sonnet  budget=$0.05

guard    "Check the message for PII"        120ms
llm      "Work out what they want"           0.9s  in=1.8k out=120  ttft=310ms  cost=$0.006
parallel
  retrieve docs("refund policy")            0.3s  hits=6  id=policy
  tool     lookup_order(48213)               0.6s  id=order
llm      "Draft the reply"                   1.8s  in=4.2k out=380  ttft=290ms  cost=$0.016  after=policy,order
guard    "Reply mentions a card number"      90ms  !error "blocked: card digits"
llm      "Redraft without card details"      1.2s  in=4.6k out=360  ttft=270ms  cost=$0.015
handoff  "to Billing agent"
agent    "Billing agent"  model=haiku
  tool   issue_refund(48213)                 1.4s
  wait   "Payment provider rate limit"       2s
  tool   issue_refund(48213)                 0.9s
note     "Refund confirmed"
answer   "Refund of $42 is on its way"       0.2s
