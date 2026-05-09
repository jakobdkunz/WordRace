import { createReadStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const SOURCE = new URL("../../english-definitions-only.jsonl", import.meta.url);
const KAIKKI_SOURCE = new URL("../../kaikki.org-dictionary-English.jsonl", import.meta.url);
const OUT_DIR = new URL("../public/data/", import.meta.url);
const GLOVE_FILE = new URL("../data/models/glove.6B.100d.txt", import.meta.url);
const STOPWORDS_FILE = new URL("../data/stopwords/stopwords-en.txt", import.meta.url);
const WORDFREQ_FILE = new URL("../data/vocab/wordfreq-zipf.tsv", import.meta.url);
const MAX_DEFINITIONS = 5;
const DISPLAY_NEIGHBOR_COUNT = 15;
const STORED_NEIGHBOR_COUNT = 80;
const MIN_ZIPF = 3.8;
const MIN_THREE_LETTER_ZIPF = 4.0;
const MIN_GAME_DISTANCE = 4;
const MAX_GAME_DISTANCE = 8;
const GAME_TARGETS_PER_START = 3;
const GAME_CANDIDATE_POOL_PER_START = 12;
const MIN_PATH_EDGE_SCORE = 0.48;
const MIN_AVG_PATH_EDGE_SCORE = 0.56;
const MIN_FIRST_STEP_HINTS = 2;
const MIN_EARLY_STEP_HINTS = 2;
const MIN_AVG_PATH_HINTS = 1.65;
const SHARD_COUNT = 16;
const ENDPOINT_EXCLUDED_WORDS = new Set([
  "awesome",
  "blah",
  "daddy",
  "gonna",
  "gotta",
  "hey",
  "kinda",
  "lol",
  "wanna",
  "wow",
  "yea",
  "yeah"
]);
const VOCAB_FILES = [
  new URL("../data/vocab/google-10000-english-usa-no-swears-short.txt", import.meta.url),
  new URL("../data/vocab/google-10000-english-usa-no-swears-medium.txt", import.meta.url),
  new URL("../data/vocab/google-10000-english-usa-no-swears-long.txt", import.meta.url)
];

const entries = new Map();
const stopwords = new Set(
  readFileSync(STOPWORDS_FILE, "utf8")
    .split(/\r?\n/)
    .map((word) => word.trim())
    .filter(isWord)
);
const wordFrequencies = new Map(
  readFileSync(WORDFREQ_FILE, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [word, score] = line.split("\t");
      return [word, Number(score)];
    })
);
const vocabulary = new Set(
  VOCAB_FILES.flatMap((file) => readFileSync(file, "utf8").split(/\r?\n/))
    .map((word) => word.trim())
    .filter(isWord)
    .filter((word) => !stopwords.has(word))
    .filter((word) => isCommonEnough(word))
);
const FORM_DEFINITION_PATTERNS = [
  /^simple past\b/i,
  /^past participle\b/i,
  /^present participle\b/i,
  /^third-person singular\b/i,
  /^plural of\b/i,
  /^alternative spelling of\b/i,
  /^alternative form of\b/i,
  /^misspelling of\b/i,
  /^obsolete spelling of\b/i,
  /^archaic spelling of\b/i,
  /^eye dialect spelling of\b/i
];

function isWord(word) {
  return /^[a-z]{3,22}$/.test(word);
}

function isCommonEnough(word) {
  const score = wordFrequencies.get(word) || 0;
  const threshold = word.length === 3 ? MIN_THREE_LETTER_ZIPF : MIN_ZIPF;
  return score >= threshold;
}

function clean(definition) {
  return definition.replace(/\s+/g, " ").trim();
}

function isFormDefinition(definition) {
  return FORM_DEFINITION_PATTERNS.some((pattern) => pattern.test(definition));
}

function isInflectionForm(form) {
  const tags = new Set(form.tags || []);
  const isInflection = (
    tags.has("plural") ||
    tags.has("past") ||
    tags.has("participle") ||
    tags.has("third-person")
  );
  const isVariant = (
    tags.has("alternative") ||
    tags.has("misspelling") ||
    tags.has("obsolete") ||
    tags.has("archaic") ||
    tags.has("dialectal") ||
    tags.has("nonstandard")
  );
  return isInflection && !isVariant;
}

function isFormSense(sense) {
  const tags = new Set(sense.tags || []);
  return Boolean(tags.has("form-of") || tags.has("alt-of") || sense.form_of || sense.alt_of);
}

function isBadSpecializedSense(sense) {
  const tags = new Set(sense.tags || []);
  const topics = new Set(sense.topics || []);
  const badTags = [
    "abbreviation",
    "clipping",
    "derogatory",
    "initialism",
    "obsolete",
    "archaic",
    "dialectal",
    "nonstandard",
    "offensive",
    "slang",
    "vulgar"
  ];
  const badTopics = [
    "anatomy",
    "computing",
    "fantasy",
    "programming"
  ];
  return badTags.some((tag) => tags.has(tag)) || badTopics.some((topic) => topics.has(topic));
}

function isLowQualitySlangSense(sense) {
  const tags = new Set(sense.tags || []);
  return tags.has("derogatory") || tags.has("offensive") || tags.has("slang") || tags.has("vulgar");
}

async function collectDictionaryExclusions() {
  const forms = new Set();
  const names = new Set();
  const specialized = new Set();
  const specializedCandidates = new Set();
  const wordsWithGoodSenses = new Set();
  const rl = createInterface({
    input: createReadStream(KAIKKI_SOURCE, { encoding: "utf8" }),
    crlfDelay: Infinity
  });

  for await (const line of rl) {
    if (!line) continue;
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }

    const root = String(raw.word || "").toLowerCase();
    if (!isWord(root)) continue;

    if (vocabulary.has(root)) {
      if (raw.pos === "name") {
        names.add(root);
        specializedCandidates.add(root);
        continue;
      }
      const realSenses = (raw.senses || []).filter((sense) => !isFormSense(sense));
      const isShortSpecialized = root.length <= 4 && (wordFrequencies.get(root) || 0) < 4.2;
      const isOnlyLowQualitySlang = realSenses.length && realSenses.every(isLowQualitySlangSense);
      if (realSenses.some((sense) => !isBadSpecializedSense(sense))) {
        wordsWithGoodSenses.add(root);
      }
      if (realSenses.length && realSenses.every(isBadSpecializedSense) && (isShortSpecialized || isOnlyLowQualitySlang)) {
        specializedCandidates.add(root);
      }
    }

    for (const form of raw.forms || []) {
      const word = String(form.form || "").toLowerCase();
      if (word !== root && vocabulary.has(word) && isInflectionForm(form)) {
        forms.add(word);
      }
    }
  }

  for (const word of specializedCandidates) {
    if (!wordsWithGoodSenses.has(word)) specialized.add(word);
  }

  return { forms, names, specialized };
}

function add(raw, inflectedForms, specializedWords) {
  const sourceWord = String(raw.word || "");
  const word = sourceWord.toLowerCase();
  if (sourceWord !== word || !isWord(word)) return;
  if (!vocabulary.has(word)) return;
  if (inflectedForms.has(word)) return;
  if (specializedWords.has(word)) return;
  const usableDefinitions = (raw.definitions || [])
    .map(clean)
    .filter(Boolean)
    .filter((definition) => definition.length <= 320)
    .filter((definition) => !isFormDefinition(definition));

  if (!usableDefinitions.length) return;
  const entry = entries.get(word) || { word, definitions: [], partsOfSpeech: new Set() };
  entry.partsOfSpeech.add(raw.pos || "unknown");
  for (const definition of usableDefinitions) {
    if (!entry.definitions.includes(definition)) entry.definitions.push(definition);
    if (entry.definitions.length >= MAX_DEFINITIONS) break;
  }
  entries.set(word, entry);
}

const {
  forms: inflectedForms,
  names: nameWords,
  specialized: specializedWords
} = await collectDictionaryExclusions();

const rl = createInterface({
  input: createReadStream(SOURCE, { encoding: "utf8" }),
  crlfDelay: Infinity
});

for await (const line of rl) {
  if (!line) continue;
  try {
    add(JSON.parse(line), inflectedForms, specializedWords);
  } catch {
    // Prototype build: skip malformed rows.
  }
}

const candidateWords = [...entries.keys()].sort();

function normalize(vector) {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

function dot(a, b) {
  let score = 0;
  for (let i = 0; i < a.length; i += 1) score += a[i] * b[i];
  return score;
}

async function loadGloveVectors(wordsToLoad) {
  const vectorsByWord = new Map();
  const rl = createInterface({
    input: createReadStream(GLOVE_FILE, { encoding: "utf8" }),
    crlfDelay: Infinity
  });

  for await (const line of rl) {
    const firstSpace = line.indexOf(" ");
    if (firstSpace === -1) continue;
    const word = line.slice(0, firstSpace);
    if (!wordsToLoad.has(word)) continue;
    const vector = line.slice(firstSpace + 1).split(" ").map(Number);
    vectorsByWord.set(word, normalize(vector));
    if (vectorsByWord.size === wordsToLoad.size) break;
  }

  return vectorsByWord;
}

function shardFor(word) {
  return word.slice(0, 2);
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

const vectorsByWord = await loadGloveVectors(new Set(candidateWords));
const words = candidateWords.filter((word) => vectorsByWord.has(word));
const vectors = words.map((word) => vectorsByWord.get(word));
const neighbors = new Map();
const neighborScores = new Map();

for (let i = 0; i < words.length; i += 1) {
  const scores = [];
  for (let j = 0; j < words.length; j += 1) {
    if (i === j) continue;
    const score = dot(vectors[i], vectors[j]);
    if (score > 0) scores.push({ word: words[j], score: Number(score.toFixed(4)) });
  }
  scores.sort((a, b) => b.score - a.score);
  neighbors.set(words[i], scores.slice(0, STORED_NEIGHBOR_COUNT));
  neighborScores.set(words[i], new Map(neighbors.get(words[i]).map((neighbor) => [neighbor.word, neighbor.score])));
}

function displayNeighborsFor(word) {
  return (neighbors.get(word) || []).slice(0, DISPLAY_NEIGHBOR_COUNT);
}

function createRandom(seed) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

function reverseDistances(target, reverseNeighborWords) {
  const distances = new Map([[target, 0]]);
  const queue = [target];
  let index = 0;

  while (index < queue.length) {
    const word = queue[index++];
    const distance = distances.get(word);
    if (distance >= MAX_GAME_DISTANCE) continue;

    for (const next of reverseNeighborWords.get(word) || []) {
      if (distances.has(next)) continue;
      distances.set(next, distance + 1);
      queue.push(next);
    }
  }

  return distances;
}

function pathFromDistances(start, target, distances) {
  const path = [start];
  let current = start;

  while (current !== target) {
    const currentDistance = distances.get(current);
    const next = displayNeighborsFor(current)
      .map((neighbor) => neighbor.word)
      .find((word) => distances.get(word) === currentDistance - 1);
    if (!next) return null;
    path.push(next);
    current = next;
  }

  return path;
}

function improvingHintCount(word, distances) {
  const currentDistance = distances.get(word);
  if (!Number.isFinite(currentDistance)) return 0;
  return displayNeighborsFor(word)
    .filter((neighbor) => (distances.get(neighbor.word) ?? Infinity) < currentDistance)
    .length;
}

function evaluateGame(start, target, distances) {
  const path = pathFromDistances(start, target, distances);
  if (!path) return null;

  const edgeScores = [];
  const hintCounts = [];

  for (let i = 0; i < path.length - 1; i += 1) {
    const score = neighborScores.get(path[i])?.get(path[i + 1]) || 0;
    edgeScores.push(score);
    hintCounts.push(improvingHintCount(path[i], distances));
  }

  const minEdgeScore = Math.min(...edgeScores);
  const avgEdgeScore = edgeScores.reduce((sum, score) => sum + score, 0) / edgeScores.length;
  const avgHintCount = hintCounts.reduce((sum, count) => sum + count, 0) / hintCounts.length;

  if (minEdgeScore < MIN_PATH_EDGE_SCORE) return null;
  if (avgEdgeScore < MIN_AVG_PATH_EDGE_SCORE) return null;
  if (hintCounts[0] < MIN_FIRST_STEP_HINTS) return null;
  if (hintCounts.slice(0, -2).some((count) => count < MIN_EARLY_STEP_HINTS)) return null;
  if (avgHintCount < MIN_AVG_PATH_HINTS) return null;

  return {
    start,
    target,
    distance: path.length - 1,
    minEdgeScore: Number(minEdgeScore.toFixed(4)),
    avgEdgeScore: Number(avgEdgeScore.toFixed(4)),
    avgHintCount: Number(avgHintCount.toFixed(2))
  };
}

function buildGames(endpointWords) {
  const random = createRandom(20260509);
  const endpoints = new Set(endpointWords);
  const reverseNeighborWords = new Map(words.map((word) => [word, []]));

  for (const word of words) {
    for (const neighbor of displayNeighborsFor(word)) {
      reverseNeighborWords.get(neighbor.word)?.push(word);
    }
  }

  const gamesByStart = new Map(endpointWords.map((word) => [word, []]));

  for (const target of endpointWords) {
    const distances = reverseDistances(target, reverseNeighborWords);
    for (const [start, distance] of distances) {
      if (start === target || !endpoints.has(start)) continue;
      if (distance < MIN_GAME_DISTANCE || distance > MAX_GAME_DISTANCE) continue;
      const game = evaluateGame(start, target, distances);
      if (game) gamesByStart.get(start).push(game);
    }
  }

  const games = [];

  for (const candidates of gamesByStart.values()) {
    candidates.sort((a, b) => {
      return b.avgHintCount - a.avgHintCount || b.minEdgeScore - a.minEdgeScore || b.distance - a.distance;
    });
    const pool = candidates.slice(0, GAME_CANDIDATE_POOL_PER_START);

    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }

    games.push(...pool.slice(0, GAME_TARGETS_PER_START));
  }

  return games;
}

const endpointWords = words.filter((word) => !nameWords.has(word));
const playableEndpointWords = endpointWords.filter((word) => !ENDPOINT_EXCLUDED_WORDS.has(word));
const games = buildGames(playableEndpointWords);
const graph = Object.fromEntries(
  words.map((word) => [word, displayNeighborsFor(word).map((neighbor) => neighbor.word)])
);

rmSync(OUT_DIR, { recursive: true, force: true });

for (const word of words) {
  const entry = entries.get(word);
  writeJson(join(OUT_DIR.pathname, "entries", shardFor(word), `${word}.json`), {
    word,
    neighbors: neighbors.get(word) || []
  });
}

writeJson(join(OUT_DIR.pathname, "graph.json"), graph);

const randomShards = Array.from({ length: SHARD_COUNT }, () => []);
playableEndpointWords.forEach((word, index) => randomShards[index % SHARD_COUNT].push(word));
randomShards.forEach((shard, index) => {
  writeJson(join(OUT_DIR.pathname, "random", `${String(index).padStart(2, "0")}.json`), shard);
});

const gameShards = Array.from({ length: SHARD_COUNT }, () => []);
games.forEach((game, index) => gameShards[index % SHARD_COUNT].push(game));
gameShards.forEach((shard, index) => {
  writeJson(join(OUT_DIR.pathname, "games", `${String(index).padStart(2, "0")}.json`), shard);
});

writeJson(join(OUT_DIR.pathname, "manifest.json"), {
  generatedAt: new Date().toISOString(),
  wordCount: words.length,
  endpointWordCount: playableEndpointWords.length,
  baseEndpointWordCount: endpointWords.length,
  endpointExcludedWordCount: ENDPOINT_EXCLUDED_WORDS.size,
  vocabularySize: vocabulary.size,
  stopwordCount: stopwords.size,
  inflectedFormCount: inflectedForms.size,
  nameWordCount: nameWords.size,
  specializedWordCount: specializedWords.size,
  minZipf: MIN_ZIPF,
  minThreeLetterZipf: MIN_THREE_LETTER_ZIPF,
  dictionaryWordCount: candidateWords.length,
  neighborCount: DISPLAY_NEIGHBOR_COUNT,
  storedNeighborCount: STORED_NEIGHBOR_COUNT,
  graphPath: "graph.json",
  minGameDistance: MIN_GAME_DISTANCE,
  maxGameDistance: MAX_GAME_DISTANCE,
  gameCandidatePoolPerStart: GAME_CANDIDATE_POOL_PER_START,
  minPathEdgeScore: MIN_PATH_EDGE_SCORE,
  minAvgPathEdgeScore: MIN_AVG_PATH_EDGE_SCORE,
  minFirstStepHints: MIN_FIRST_STEP_HINTS,
  minEarlyStepHints: MIN_EARLY_STEP_HINTS,
  minAvgPathHints: MIN_AVG_PATH_HINTS,
  gameCount: games.length,
  gameShardCount: SHARD_COUNT,
  randomShardCount: SHARD_COUNT,
  model: "glove.6B.100d"
});

console.log(`Wrote ${words.length} entries and ${games.length} games to ${OUT_DIR.pathname}`);
