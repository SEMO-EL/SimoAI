import vm from "node:vm";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

const tasks = [
  {
    name: "Chat command parser",
    prompt: `Implement parseChatCommand(input). Return {command:null,args:[],flags:{}} for non-string input or text whose first non-whitespace character is not '/'. Otherwise command is the first token minus '/'. Split on any whitespace outside double quotes. Double quotes may appear inside a token and concatenate segments. Preserve empty quoted tokens. Within quotes support backslash-escaped double quotes and backslashes. Throw SyntaxError for unclosed quotes. Parse --name value into a string flag, or --name into true if no following value or next unquoted token begins --. An unquoted -- ends flag parsing. Quoted --tokens are literal arguments or flag values. Repeated flags use the last value. Flag names such as __proto__ must be own properties and must not modify prototypes. No dependencies.`,
    tests: [
      `eq(parseChatCommand('hi'),{command:null,args:[],flags:{}})`,
      `eq(parseChatCommand(null),{command:null,args:[],flags:{}})`,
      `eq(parseChatCommand('/say "hello world" --limit 5 --exact'),{command:'say',args:['hello world'],flags:{limit:'5',exact:true}})`,
      `eq(parseChatCommand('/x -- --flag a'),{command:'x',args:['--flag','a'],flags:{}})`,
      String.raw`eq(parseChatCommand('  /x\talpha\nbeta  ').args,['alpha','beta'])`,
      `eq(parseChatCommand('/x "" --name ""').args,['']); eq(parseChatCommand('/x --name ""').flags.name,'')`,
      `eq(parseChatCommand('/x pre"two words"post').args,['pretwo wordspost'])`,
      `eq(parseChatCommand('/x "--literal" --value "--text"').args,['--literal']); eq(parseChatCommand('/x --value "--text"').flags.value,'--text')`,
      `eq(parseChatCommand(String.raw\`/x "a\\"b"\`).args,['a"b'])`,
      `throws(()=>parseChatCommand('/x "unfinished'),'SyntaxError')`,
      `eq(parseChatCommand('/x --a 1 --a 2').flags.a,'2')`,
      `const f=parseChatCommand('/x --__proto__ safe').flags; ok(Object.hasOwn(f,'__proto__')); eq(f.__proto__,'safe')`
    ]
  },
  {
    name: "CSV parser",
    prompt: `Implement parseCSV(text) returning arrays of string cells. Support commas, LF and CRLF row endings, double-quoted cells containing commas/newlines, doubled quotes as escaped quotes, trailing empty cells. Empty input returns []. A final row-ending must not add an extra empty row; internal blank rows produce ['']. No trimming. Throw SyntaxError for unclosed quotes, quotes inside unquoted cells, or nonseparator text after a closing quote. No dependencies.`,
    tests: [
      `eq(parseCSV(''),[])`, String.raw`eq(parseCSV('a,b\nc,d'),[['a','b'],['c','d']])`,
      String.raw`eq(parseCSV('a,b\r\nc,d\r\n'),[['a','b'],['c','d']])`,
      `eq(parseCSV('"a,b","c""d"'),[['a,b','c"d']])`,
      String.raw`eq(parseCSV('"a\nb",c'),[['a\nb','c']])`,
      String.raw`eq(parseCSV('a,,\n'),[['a','','']])`,
      String.raw`eq(parseCSV('a\n\nb'),[['a'],[''],['b']])`,
      `eq(parseCSV(' a ," b "'),[[' a ',' b ']])`,
      `throws(()=>parseCSV('"a'),'SyntaxError')`,
      `throws(()=>parseCSV('a"b'),'SyntaxError')`,
      `throws(()=>parseCSV('"a"oops'),'SyntaxError')`
    ]
  },
  {
    name: "LRU cache",
    prompt: `Implement class LRUCache(capacity). Positive integer capacity required; otherwise throw RangeError. O(1) get(key), put(key,value), and a size getter. get returns undefined if absent; access refreshes recency. put updates existing keys, refreshes recency, evicts the least recently used when full. Support arbitrary Map-compatible keys including object references and values including undefined. No dependencies.`,
    tests: [
      `throws(()=>new LRUCache(0),'RangeError'); throws(()=>new LRUCache(1.5),'RangeError')`,
      `const c=new LRUCache(2); eq(c.get('x'),undefined); eq(c.size,0)`,
      `const c=new LRUCache(2); c.put('a',1); c.put('b',2); c.get('a'); c.put('c',3); eq(c.get('b'),undefined); eq(c.get('a'),1); eq(c.size,2)`,
      `const c=new LRUCache(2); c.put('a',1); c.put('b',2); c.put('a',9); c.put('c',3); eq(c.get('a'),9); eq(c.get('b'),undefined)`,
      `const c=new LRUCache(1), a={},b={}; c.put(a,7); eq(c.get(a),7); c.put(b,8); eq(c.get(a),undefined)`,
      `const c=new LRUCache(2); c.put('a',undefined); c.put('b',1); c.get('a'); c.put('c',2); eq(c.get('b'),undefined); eq(c.size,2)`,
      `const c=new LRUCache(1); for(let i=0;i<1000;i++)c.put(i,i); eq(c.size,1); eq(c.get(999),999)`
    ]
  },
  {
    name: "Interval merging",
    prompt: `Implement mergeIntervals(intervals). Input is an array of [start,end] finite number pairs where start<=end. Merge overlapping or touching closed intervals and return sorted pairs. Empty input returns []. Never mutate the input or reuse input pair arrays in the output. Throw TypeError for invalid input, nonfinite endpoints, reversed pairs, or pairs of length other than two. No dependencies.`,
    tests: [
      `eq(mergeIntervals([]),[])`,
      `eq(mergeIntervals([[5,8],[1,3],[2,6],[10,11]]),[[1,8],[10,11]])`,
      `eq(mergeIntervals([[1,2],[2,3],[3,3]]),[[1,3]])`,
      `eq(mergeIntervals([[-5,-2],[-4,0],[0.5,1]]),[[-5,0],[0.5,1]])`,
      `const a=[[3,4],[1,2]],before=JSON.stringify(a),r=mergeIntervals(a); eq(JSON.stringify(a),before); r[0][0]=99; eq(a[1][0],1)`,
      `throws(()=>mergeIntervals([[2,1]]),'TypeError'); throws(()=>mergeIntervals([[1,Infinity]]),'TypeError')`,
      `throws(()=>mergeIntervals([[1,2,3]]),'TypeError'); throws(()=>mergeIntervals('x'),'TypeError')`
    ]
  },
  {
    name: "Stable dependency sorting",
    prompt: `Implement topologicalSort(nodes,edges). nodes is an array of unique strings. Each edge [a,b] means a must precede b. Return all nodes ordered topologically. At each step pick the currently zero-indegree node occurring earliest in the original nodes array (including newly eligible nodes). Duplicate edges count once. Throw Error for cycles and RangeError for edges referencing unknown nodes. Do not mutate inputs. No dependencies.`,
    tests: [
      `eq(topologicalSort([],[]),[])`,
      `eq(topologicalSort(['a','b','c'],[['a','c']]),['a','b','c'])`,
      `eq(topologicalSort(['a','b','c'],[['b','a']]),['b','a','c'])`,
      `eq(topologicalSort(['a','b','c'],[['a','b'],['a','b']]),['a','b','c'])`,
      `throws(()=>topologicalSort(['a','b'],[['a','b'],['b','a']]),'Error')`,
      `throws(()=>topologicalSort(['a'],[['a','z']]),'RangeError')`,
      `const n=['z','y','x'],e=[['x','y']],before=JSON.stringify([n,e]); eq(topologicalSort(n,e),['z','x','y']); eq(JSON.stringify([n,e]),before)`
    ]
  },
  {
    name: "Safe nested lookup",
    prompt: `Implement getPath(object,path,fallback). path is an array of string/number keys or a dot-separated string. Empty path ('' or []) returns object unless object is undefined, then fallback. Traverse own properties only (including arrays), never inherited properties. Return fallback for missing/undefined values; preserve null, false, zero and empty string when final values. Reject paths containing __proto__, constructor or prototype by returning fallback. Do not throw on null intermediate values. No dependencies.`,
    tests: [
      `eq(getPath({a:{b:2}},'a.b',9),2)`, `eq(getPath({a:[{x:4}]},['a',0,'x'],9),4)`,
      `eq(getPath({a:null},'a.b',9),9); eq(getPath({a:null},'a',9),null)`,
      `eq(getPath({a:false},'a',9),false); eq(getPath({a:0},'a',9),0); eq(getPath({a:''},'a',9),'')`,
      `eq(getPath(Object.create({a:7}),'a',9),9)`,
      `eq(getPath({constructor:{x:1}},'constructor.x',9),9)`,
      `eq(getPath({a:1},[],9),{a:1}); eq(getPath(undefined,'',9),9)`,
      `eq(getPath({'a.b':2},['a.b'],9),2); eq(getPath({a:undefined},'a',9),9)`
    ]
  },
  {
    name: "Debounce behavior",
    prompt: `Implement debounce(fn,wait) using setTimeout/clearTimeout. Trailing invocation only, latest this and arguments, repeated calls reset the wait. Returned function has cancel() and flush(); cancel clears a pending call, flush invokes a pending call immediately once and returns its result (undefined if no pending call). Wrapper calls return undefined. Handle wait=0 asynchronously. No dependencies.`,
    setup: `let now=0,nextId=0;const timers=new Map();function setTimeout(f,ms){const id=++nextId;timers.set(id,{f,t:now+ms});return id}function clearTimeout(id){timers.delete(id)}function advance(ms){now+=ms;for(const [id,v]of [...timers])if(v.t<=now){timers.delete(id);v.f()}}`,
    tests: [
      `const got=[],f=debounce(x=>got.push(x),10); f(1);eq(got,[]);advance(9);eq(got,[]);advance(1);eq(got,[1])`,
      `const got=[],f=debounce(x=>got.push(x),10);f(1);advance(5);f(2);advance(5);eq(got,[]);advance(5);eq(got,[2])`,
      `const o={v:7,f:debounce(function(x){out=this.v+x},10)};let out; o.f(3);advance(10);eq(out,10)`,
      `let n=0;const f=debounce(()=>++n,10);f();f.cancel();advance(20);eq(n,0);eq(f.flush(),undefined)`,
      `let n=0;const f=debounce(()=>++n,10);f();eq(f.flush(),1);advance(10);eq(n,1);eq(f.flush(),undefined)`,
      `let n=0;const f=debounce(()=>++n,0);eq(f(),undefined);eq(n,0);advance(0);eq(n,1)`
    ]
  },
  {
    name: "Deep equality",
    prompt: `Implement deepEqual(a,b) for primitives, arrays, plain objects, Dates, and nested combinations (no cycles). NaN equals NaN, +0 equals -0. Object property order is irrelevant; only own enumerable string keys count. Arrays differ from objects and sparse slots differ from explicit undefined. Dates compare timestamps; invalid Dates equal each other. Functions and other object types compare by reference only. No mutation and no dependencies.`,
    tests: [
      `ok(deepEqual(NaN,NaN));ok(deepEqual(0,-0));ok(!deepEqual(1,'1'))`,
      `ok(deepEqual({a:1,b:[2,{c:3}]},{b:[2,{c:3}],a:1}))`,
      `ok(!deepEqual({},[]));ok(!deepEqual(null,{}));ok(!deepEqual([1],[1,2]))`,
      `ok(!deepEqual({a:undefined},{}));ok(!deepEqual(Array(1),[undefined]))`,
      `ok(deepEqual(new Date(1),new Date(1)));ok(!deepEqual(new Date(1),new Date(2)));ok(deepEqual(new Date(NaN),new Date(NaN)))`,
      `const f=()=>1;ok(deepEqual(f,f));ok(!deepEqual(()=>1,()=>1))`,
      `ok(!deepEqual(new Map(),new Map()));ok(!deepEqual(new Set(),new Set()))`
    ]
  }
];

const recheck = process.argv.find((arg) => arg.startsWith("--recheck="))?.slice(10);
const directory = recheck || `outputs/benchmarks/${new Date().toISOString().replace(/[:.]/g, "-")}`;
await mkdir(directory, { recursive: true });
const prior = recheck ? JSON.parse(await readFile(`${directory}/results.json`, "utf8")) : undefined;
if (recheck) await writeFile(`${directory}/results-before-harness-correction.json`, JSON.stringify(prior, null, 2));
const results = [];
const url = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11435";
if (!recheck) {
const queue = await (await fetch("http://127.0.0.1:8188/queue")).json();
if (queue.queue_running?.length || queue.queue_pending?.length) throw new Error("Wait for ComfyUI to be idle before benchmarking.");
await fetch("http://127.0.0.1:8188/free", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
}
for (const task of tasks) {
  const started = performance.now();
  let data;
  if (recheck) data = { message: { content: await readFile(`${directory}/${results.length + 1}.js`, "utf8") } };
  else {
  const response = await fetch(`${url}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(600000), body: JSON.stringify({ model: "qwen3-coder:30b", stream: false, think: false, keep_alive: 0, options: { temperature: 0, seed: 42, num_ctx: 8192, num_predict: 3072 }, messages: [{ role: "system", content: "Implement the exact JavaScript contract. Return only executable JavaScript with no imports, exports, markdown, explanations or tests. Use the requested function/class names." }, { role: "user", content: task.prompt }] }) });
  data = await response.json();
  if (!response.ok) throw new Error(data.error);
  }
  const raw = data.message?.content || "";
  const code = raw.trim().replace(/^```(?:javascript|js)?\s*/i, "").replace(/\s*```$/, "");
  const checks = task.tests.map((check, i) => {
    try {
      vm.runInNewContext(`${task.setup || ""}\n${code}\nfunction ok(v){if(!v)throw Error('assertion failed')} function eq(a,b){if(JSON.stringify(a)!==JSON.stringify(b))throw Error('expected '+JSON.stringify(b)+'; got '+JSON.stringify(a))} function throws(f,name){let caught;try{f()}catch(e){caught=e}if(!caught||caught.name!==name)throw Error('expected '+name)}\n${check}`, {}, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate" });
      return { case: i + 1, test: check, passed: true };
    } catch (error) { return { case: i + 1, test: check, passed: false, error: error.message }; }
  });
  const result = { name: task.name, prompt: task.prompt, checks, passed: checks.filter(x => x.passed).length, total: checks.length, seconds: Number(((performance.now() - started) / 1000).toFixed(2)), tokens: data.eval_count, tokensPerSecond: Number((data.eval_count / (data.eval_duration / 1e9)).toFixed(2)), loadSeconds: Number((data.load_duration / 1e9).toFixed(2)), truncated: data.done_reason === "length" };
  if (recheck) for (const key of ["seconds", "tokens", "tokensPerSecond", "loadSeconds", "truncated"]) result[key] = prior.results[results.length][key];
  results.push(result);
  await writeFile(`${directory}/${results.length}.js`, raw);
  await writeFile(`${directory}/results.json`, JSON.stringify({ model: "qwen3-coder:30b", quantization: "Q4_K_M", context: 8192, temperature: 0, seed: 42, attemptsPerTask: 1, testsHiddenFromModel: true, scope: "Custom JavaScript microbenchmarks, not an industry benchmark or a measure of full repository work.", results }, null, 2));
  console.log(`${result.name}: ${result.passed}/${result.total}, ${result.seconds}s, ${result.tokensPerSecond} tokens/s`);
}
const passed = results.reduce((sum,x)=>sum+x.passed,0), total=results.reduce((sum,x)=>sum+x.total,0);
const lines = ["# Qwen3-Coder Local Benchmark", "", "One attempt per task, temperature 0, seed 42, 8192-token context. Model: qwen3-coder:30b Q4_K_M. Tests were withheld. Model code ran in time-limited JavaScript contexts without file or network APIs. These are custom microbenchmarks, not HumanEval/SWE-bench or a comparison with ChatGPT.", "", "| Task | Checks passed | Seconds, including loading | Generation tokens/s |", "|---|---:|---:|---:|", ...results.map(x=>`| ${x.name} | ${x.passed}/${x.total} | ${x.seconds} | ${x.tokensPerSecond} |`), "", `Fully passing tasks: ${results.filter(x=>x.passed===x.total).length}/${results.length}. Individual test groups: ${passed}/${total}.`, "", ...results.flatMap(x=>x.checks.filter(c=>!c.passed).map(c=>`- ${x.name}, case ${c.case}: ${c.error}`))];
await writeFile(`${directory}/report.md`, lines.join("\n"));
console.log(`Report: ${directory}/report.md`);
