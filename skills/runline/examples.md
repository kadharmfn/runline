# Runline examples

Complete runs that parse. Each shows different parts of the language.

## Coding agent fixes a failing test

```
run "Fix the failing checkout test"  model=sonnet

think  "Read the error before touching code"  0.6s  in=3k out=90
tool   read_file(checkout.test.ts)            0.2s
tool   read_file(cart.ts)                     0.2s
tool   run_tests(checkout)                    8.5s  !error "1 failed: total is 0"
llm    "Find the cause"                       2.4s  in=14k out=600  cost=$0.05
tool   edit_file(cart.ts)                     0.3s
tool   run_tests(checkout)                    8.1s
human  "Approve the diff"                     45s
answer "Fixed: discount ran before tax"       0.4s
```

## Planner with two sub-agents

```
run "Write a market brief"  budget=$0.20

llm "Plan the brief"  1.1s  in=2k out=300  model=opus  cost=$0.03
parallel
  agent "Pricing researcher"  model=haiku
    tool search("competitor pricing")     1.4s
    tool fetch(pricing pages)             2.6s
    llm  "Summarize pricing"              0.9s  in=6k out=400  cost=$0.004
  agent "News researcher"  model=haiku
    tool search("industry news December") 1.1s
    tool fetch(3 articles)                4.8s  !timeout "1 article hung"
      retry                               1.9s
    llm  "Summarize news"                 1.2s  in=9k out=500  cost=$0.006
llm "Write the brief"  3.4s  in=4k out=1.2k  model=opus  cached  cost=$0.05
answer "Market brief, 600 words"  0.2s
```

## Support agent with guardrails and a handoff

```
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
```

## Hedged calls, polling and dependencies

```
run "Summarise a long PDF"  budget=$0.30

tool  upload(report.pdf)                     1.1s  id=upload
tool  extract_text(report.pdf)               2.4s  id=text
tool  extract_tables(report.pdf)             3.2s  id=tables  after=upload
tool  poll(ocr_job)                          500ms x6  id=ocr  after=upload
race  "Hedge the summary across two models"  after=text,ocr
  llm "Long-context model"                   9.5s  in=120k out=900  model=gemini  cost=$0.12
  llm "Fast model on chunks"                 6.2s  in=118k out=850  model=haiku   cost=$0.03
group "Check the summary"
  llm   "Find claims without a source"       1.4s  in=3k out=200  model=sonnet  cost=$0.012
  guard "Numbers match the tables"           0.3s  after=tables
answer "Two-page summary"                    0.2s
```
