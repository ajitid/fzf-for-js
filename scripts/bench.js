// Compares the speed of `src/lib/algo.ts` with the frozen v0.5.2 copy of it which is kept in
// `src/lib/__tests__/reference/algo.ts`.
//
// Usage: npm run bench [-- <number of runs>]

const os = require("os");
const path = require("path");
const { performance } = require("perf_hooks");
const { Worker, isMainThread, workerData } = require("worker_threads");

const LIB = path.resolve(__dirname, "../src/lib");
const RUNS = Number(process.argv[2] ?? 7);
const TEXTS_COUNT = 10000;
const TEXT_LENGTH = 1300;

const EXTENDED_QUERIES = [
  "calendar archive",
  "calendar",
  "psrch",
  "cafe",
  "'calendar",
  "^the",
  "archive$",
  "!calendar 'archive",
  "'calendar | 'archive",
];
const BASIC_QUERIES = ["calendar", "psrch"];

// Builds the library using Vite, with the same target as in `vite.config.js`, and returns the code
async function buildLib(alias) {
  const [{ output }] = await require("vite").build({
    configFile: false,
    logLevel: "warn",
    resolve: { alias },
    build: {
      target: "es2019",
      write: false,
      lib: { formats: ["cjs"], entry: path.join(LIB, "main.ts"), fileName: "fzf" },
    },
  });
  return output[0].code;
}

// Each loaded library has its own slab
function load(code) {
  const module = { exports: {} };
  new Function("module", "exports", code)(module, module.exports);
  return module.exports;
}

// from https://en.wikipedia.org/wiki/Linear_congruential_generator, seeded to get the same
// texts in every run
let seed = 1;
function random(max) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * max);
}

function createTexts() {
  const syllables = "ar be cal chi da en fo ge hi in ka le mo na or pe qui ra se ti un ve".split(
    " "
  );
  const words = ["the", "Calendar", "calendar", "archive", "search", "parser", "café", "naïve"];
  while (words.length < 2000) {
    let word = "";
    for (let i = random(4); i >= 0; i--) word += syllables[random(syllables.length)];
    words.push(random(8) === 0 ? word[0].toUpperCase() + word.slice(1) : word);
  }

  const separators = [" ", " ", " ", " ", " ", ", ", ". ", "\n", "-", "/", " 2021 "];
  return Array.from({ length: TEXTS_COUNT }, () => {
    let text = "";
    while (text.length < TEXT_LENGTH) {
      text += words[random(words.length)] + separators[random(separators.length)];
    }
    return text.trim();
  });
}

function median(values) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

function serialize(entries) {
  return JSON.stringify(entries.map((v) => [v.item, v.score, v.start, v.end, [...v.positions]]));
}

function bench([before, after]) {
  const texts = createTexts();
  const cases = [
    ...EXTENDED_QUERIES.map((query) => ({ query, match: "extendedMatch", fuzzy: "v2" })),
    ...BASIC_QUERIES.map((query) => ({ query, match: "basicMatch", fuzzy: "v2" })),
    ...BASIC_QUERIES.map((query) => ({ query, match: "basicMatch", fuzzy: "v1" })),
  ];

  console.log(`Node ${process.version}, ${os.platform()} ${os.arch()}, ${os.cpus()[0].model}`);
  console.log(`${TEXTS_COUNT} texts of ~${TEXT_LENGTH} chars, median of ${RUNS} runs\n`);
  console.log("| query | match | fuzzy | matches | before (ms) | after (ms) | speedup |");
  console.log("| --- | --- | --- | ---: | ---: | ---: | ---: |");

  for (const { query, match, fuzzy } of cases) {
    const finders = [before, after].map((lib) => new lib.Fzf(texts, { match: lib[match], fuzzy }));
    const results = finders.map((finder) => finder.find(query)); // also serves as a warm-up
    if (serialize(results[0]) !== serialize(results[1])) {
      throw new Error(`Results differ for the query "${query}"`);
    }

    const times = [[], []];
    for (let run = 0; run < RUNS; run++) {
      // The order alternates so that neither version is always timed first
      for (const i of run % 2 === 0 ? [0, 1] : [1, 0]) {
        const start = performance.now();
        finders[i].find(query);
        times[i].push(performance.now() - start);
      }
    }
    const [old, current] = times.map(median);

    const cells = [
      "`" + query.replace("|", "\\|") + "`",
      match,
      fuzzy,
      results[1].length,
      old.toFixed(1),
      current.toFixed(1),
      (old / current).toFixed(1) + "x",
    ];
    console.log(`| ${cells.join(" | ")} |`);
  }
}

async function main() {
  if (!(RUNS > 0 && RUNS % 2 === 1)) {
    throw new Error("Number of runs should be a positive odd number");
  }

  const before = await buildLib([
    { find: "./algo", replacement: path.join(LIB, "__tests__/reference/algo.ts") },
  ]);
  const after = await buildLib([]);

  // Vite detaches an ArrayBuffer, after which V8 checks for it on every access of typed arrays in
  // that thread. A new thread is used so that it doesn't affect the results.
  new Worker(__filename, { argv: [RUNS], workerData: [before, after] });
}

if (isMainThread) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  bench(workerData.map(load));
}
