run "Travel planner"  model=claude-sonnet-5-5

llm  "Model call"  1.28s  in=2140  out=180
parallel
  tool  search_flights()  2.17s
  tool  search_hotels()  1.3s
  tool  get_weather()  3s  !error "timeout after 3s"
    retry  580ms
agent  "Budget checker"  1.92s  model=claude-haiku-5-5
  retrieve  "Embed the query"  180ms
  llm  "Model call"  1.71s  in=3900  out=240
wait  "untraced"  450ms
llm  "Model call"  2.11s  in=6200  out=520
