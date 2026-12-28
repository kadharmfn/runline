# Research question, parallel fetches
run "Is Lisbon warm in March?"  model=opus budget=$0.10

llm    "Plan: weather first, then sources"   0.8s  in=1.2k out=180  cost=$0.008
tool   search("Lisbon weather March")         1.2s
parallel
  tool fetch(weather.com)                     0.9s
  tool fetch(wikipedia.org)                   1.4s
  tool fetch(timeanddate.com)                 3.0s  !timeout "no answer after 3s"
    retry                                     0.7s
llm    "Compare the sources"                  1.6s  in=9.4k out=420  cost=$0.031
answer "Yes, about 17°C by day"               0.3s
