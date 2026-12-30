# Qwen3-Coder Local Benchmark

One attempt per task, temperature 0, seed 42, 8192-token context. Model: qwen3-coder:30b Q4_K_M. Tests were withheld. Model code ran in time-limited JavaScript contexts without file or network APIs. These are custom microbenchmarks, not HumanEval/SWE-bench or a comparison with ChatGPT.

| Task | Checks passed | Seconds, including loading | Generation tokens/s |
|---|---:|---:|---:|
| Chat command parser | 3/12 | 82.48 | 13.03 |
| CSV parser | 10/11 | 51.52 | 13.01 |
| LRU cache | 7/7 | 18.13 | 29.27 |
| Interval merging | 7/7 | 25.83 | 30.43 |
| Stable dependency sorting | 7/7 | 29.53 | 29.55 |
| Safe nested lookup | 8/8 | 21.94 | 26.39 |
| Debounce behavior | 5/6 | 23.17 | 24.1 |
| Deep equality | 5/7 | 28.28 | 25.13 |

Fully passing tasks: 4/8. Individual test groups: 52/65.

- Chat command parser, case 3: expected {"command":"say","args":["hello world"],"flags":{"limit":"5","exact":true}}; got {"command":"say","args":["hello world","","--limit","5",""],"flags":{"exact":true}}
- Chat command parser, case 4: expected {"command":"x","args":["--flag","a"],"flags":{}}; got {"command":"x","args":["","--","","--flag","a"],"flags":{}}
- Chat command parser, case 5: expected ["alpha","beta"]; got []
- Chat command parser, case 6: expected [""]; got ["",""]
- Chat command parser, case 7: expected ["pretwo wordspost"]; got ["pre\"two","words\"post"]
- Chat command parser, case 8: expected ["--literal"]; got ["--literal","","--value"]
- Chat command parser, case 10: expected SyntaxError
- Chat command parser, case 11: expected "2"; got undefined
- Chat command parser, case 12: assertion failed
- CSV parser, case 11: expected SyntaxError
- Debounce behavior, case 2: expected [2]; got []
- Deep equality, case 5: assertion failed
- Deep equality, case 7: assertion failed