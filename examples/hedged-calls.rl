# Hedged calls, polling and dependencies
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
