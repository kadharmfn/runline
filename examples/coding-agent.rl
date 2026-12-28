# Coding agent fixes a failing test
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
