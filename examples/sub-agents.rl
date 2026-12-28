# Planner with two sub-agents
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
