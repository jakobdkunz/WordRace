const cache = new Map();
const pathCache = new Map();
const preloading = new Set();
const DISPLAY_NEIGHBOR_COUNT = 15;
const MIN_PROGRESSIVE_OPTIONS = 3;
let graphPromise = null;
let assistRunId = 0;

const state = {
  current: null,
  target: null,
  path: [],
  hints: new Set(),
  visibleNeighbors: []
};

const els = {
  title: document.querySelector("#wordTitle"),
  target: document.querySelector("#targetWord"),
  moves: document.querySelector("#moveCount"),
  path: document.querySelector("#path"),
  playArea: document.querySelector("#playArea"),
  assistOutput: document.querySelector("#assistOutput"),
  neighbors: document.querySelector("#neighbors"),
  hint: document.querySelector("#hintButton"),
  revealPath: document.querySelector("#revealPathButton"),
  newGame: document.querySelector("#newGameButton")
};

function entryUrl(word) {
  return `./data/entries/${word.slice(0, 2)}/${word}.json`;
}

async function loadJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url}`);
  return response.json();
}

async function loadEntry(word) {
  if (!cache.has(word)) cache.set(word, loadJson(entryUrl(word)));
  return cache.get(word);
}

function preload(word) {
  if (cache.has(word) || preloading.has(word)) return;
  preloading.add(word);
  loadEntry(word).catch(() => cache.delete(word)).finally(() => preloading.delete(word));
}

function graphNeighbors(entry) {
  return entry.neighbors.slice(0, DISPLAY_NEIGHBOR_COUNT);
}

async function loadGraph() {
  if (!graphPromise) graphPromise = loadJson("./data/graph.json");
  return graphPromise;
}

function pathKey(start, target) {
  return `${start}\t${target}`;
}

function buildPath(previous, target) {
  const path = [];
  for (let word = target; word; word = previous.get(word)) path.push(word);
  return path.reverse();
}

async function shortestPath(start, target) {
  if (start === target) return [start];

  const key = pathKey(start, target);
  if (pathCache.has(key)) return pathCache.get(key);

  const graph = await loadGraph();
  const queue = [start];
  const previous = new Map([[start, null]]);
  let index = 0;
  let result = null;

  while (index < queue.length && !result) {
    const word = queue[index++];
    for (const neighbor of graph[word] || []) {
      if (previous.has(neighbor)) continue;
      previous.set(neighbor, word);
      if (neighbor === target) {
        result = buildPath(previous, target);
        break;
      }
      queue.push(neighbor);
    }
  }

  pathCache.set(key, result);
  return result;
}

async function randomWord() {
  const manifest = await loadJson("./data/manifest.json");
  const shard = String(Math.floor(Math.random() * manifest.randomShardCount)).padStart(2, "0");
  const words = await loadJson(`./data/random/${shard}.json`);
  return words[Math.floor(Math.random() * words.length)];
}

async function randomGame() {
  const manifest = await loadJson("./data/manifest.json");
  if (!manifest.gameShardCount) return null;
  const shard = String(Math.floor(Math.random() * manifest.gameShardCount)).padStart(2, "0");
  const games = await loadJson(`./data/games/${shard}.json`);
  if (!games.length) return null;
  return games[Math.floor(Math.random() * games.length)];
}

async function chooseTarget(start) {
  let current = start;
  const visited = new Set([start]);
  const steps = 4 + Math.floor(Math.random() * 3);

  for (let i = 0; i < steps; i += 1) {
    const entry = await loadEntry(current);
    const options = entry.neighbors.map((item) => item.word).filter((word) => !visited.has(word));
    if (!options.length) break;
    current = options[Math.floor(Math.random() * options.length)];
    visited.add(current);
    preload(current);
  }

  return current === start ? randomWord() : current;
}

function seededRandom(seed) {
  let value = 0;
  for (let i = 0; i < seed.length; i += 1) {
    value = (value * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

function shuffle(values, seed) {
  const random = seededRandom(seed);
  const result = [...values];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

async function distanceToTarget(word) {
  const path = await shortestPath(word, state.target);
  return path ? path.length - 1 : Infinity;
}

async function selectVisibleNeighbors(entry) {
  const visible = graphNeighbors(entry).map((neighbor) => ({ ...neighbor }));
  if (entry.word === state.target) return visible;

  const currentDistance = await distanceToTarget(entry.word);
  if (!Number.isFinite(currentDistance)) return visible;

  const visibleWords = new Set(visible.map((neighbor) => neighbor.word));
  const visibleDistances = await Promise.all(visible.map(async (neighbor, index) => ({
    index,
    word: neighbor.word,
    distance: await distanceToTarget(neighbor.word)
  })));
  const progressiveVisible = visibleDistances
    .filter((item) => item.distance < currentDistance)
    .length;

  const needed = MIN_PROGRESSIVE_OPTIONS - progressiveVisible;
  if (needed <= 0) return visible;

  const replacementIndexes = shuffle(
    visibleDistances
      .filter((item) => item.distance >= currentDistance)
      .map((item) => item.index),
    `${entry.word}:${state.target}:slots`
  ).slice(0, needed);
  if (!replacementIndexes.length) return visible;

  const extras = await Promise.all(entry.neighbors.slice(DISPLAY_NEIGHBOR_COUNT).map(async (neighbor) => ({
    ...neighbor,
    distance: await distanceToTarget(neighbor.word)
  })));
  const additions = extras
    .filter((neighbor) => {
      if (visibleWords.has(neighbor.word)) return false;
      if (neighbor.word === state.target && currentDistance > 2) return false;
      return neighbor.distance < currentDistance;
    })
    .sort((a, b) => a.distance - b.distance || b.score - a.score)
    .slice(0, replacementIndexes.length);

  for (let i = 0; i < additions.length; i += 1) {
    const index = replacementIndexes[i];
    visible[index] = {
      ...additions[i],
      displayScore: visible[index].score,
      realScore: additions[i].score
    };
  }

  return visible;
}

async function refreshVisibleNeighbors(entry) {
  const word = entry.word;
  const target = state.target;
  const visible = await selectVisibleNeighbors(entry);
  if (state.current !== word || state.target !== target) return;
  state.visibleNeighbors = visible;
  render(entry);
  for (const neighbor of visible) preload(neighbor.word);
}

function renderPath() {
  els.path.replaceChildren();
  for (const word of state.path) {
    const span = document.createElement("span");
    span.textContent = word;
    els.path.append(span);
  }
}

function resetAssist() {
  assistRunId += 1;
  state.hints = new Set();
  state.visibleNeighbors = [];
  els.assistOutput.replaceChildren();
  els.hint.disabled = false;
  els.revealPath.disabled = false;
}

function setAssistBusy(isBusy) {
  els.hint.disabled = isBusy;
  els.revealPath.disabled = isBusy;
}

function renderAssistMessage(message) {
  els.assistOutput.replaceChildren();
  const paragraph = document.createElement("p");
  paragraph.className = "message";
  paragraph.textContent = message;
  els.assistOutput.append(paragraph);
}

function renderAssistPath(path) {
  els.assistOutput.replaceChildren();
  const wrapper = document.createElement("div");
  wrapper.className = "assist-path";
  for (const word of path) {
    const span = document.createElement("span");
    span.textContent = word;
    wrapper.append(span);
  }
  els.assistOutput.append(wrapper);
}

function render(entry) {
  els.title.textContent = entry.word;
  els.target.textContent = state.target;
  els.moves.textContent = String(Math.max(0, state.path.length - 1));
  renderPath();

  const isWin = entry.word === state.target;
  els.playArea.classList.toggle("win", isWin);
  els.hint.disabled = isWin;
  els.revealPath.disabled = isWin;

  els.neighbors.replaceChildren();
  if (isWin) {
    const message = document.createElement("p");
    message.className = "message";
    message.textContent = `You found ${state.target} in ${Math.max(0, state.path.length - 1)} moves.`;
    els.neighbors.append(message);
    return;
  }

  for (const neighbor of state.visibleNeighbors) {
    const score = neighbor.displayScore ?? neighbor.score;
    const link = document.createElement("a");
    link.className = state.hints.has(neighbor.word) ? "neighbor hint" : "neighbor";
    link.href = `?word=${encodeURIComponent(neighbor.word)}&target=${encodeURIComponent(state.target)}`;
    link.innerHTML = `<span>${neighbor.word}</span><span class="score">${score.toFixed(3)}</span>`;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      navigate(neighbor.word, true);
    });
    els.neighbors.append(link);
  }
}

async function navigate(word, push = false) {
  if (push) resetAssist();
  let entry;
  try {
    entry = await loadEntry(word);
  } catch {
    await newGame();
    return false;
  }
  state.current = word;
  if (push) state.path = [...state.path, word];

  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  for (const neighbor of state.visibleNeighbors) preload(neighbor.word);
  refreshVisibleNeighbors(entry).catch(() => {});

  if (push) {
    history.pushState({ word, target: state.target, path: state.path }, "", `?word=${encodeURIComponent(word)}&target=${encodeURIComponent(state.target)}`);
  }
  return true;
}

async function newGame() {
  resetAssist();
  els.title.textContent = "Loading...";
  els.neighbors.innerHTML = '<p class="message">Choosing a start and target...</p>';

  const game = await randomGame();
  const start = game?.start || await randomWord();
  const target = game?.target || await chooseTarget(start);
  state.current = start;
  state.target = target;
  state.path = [start];

  const entry = await loadEntry(start);
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  for (const neighbor of state.visibleNeighbors) preload(neighbor.word);
  refreshVisibleNeighbors(entry).catch(() => {});

  history.replaceState({ word: start, target, path: state.path }, "", `?word=${encodeURIComponent(start)}&target=${encodeURIComponent(target)}`);
}

window.addEventListener("popstate", async (event) => {
  if (!event.state) return;
  resetAssist();
  state.current = event.state.word;
  state.target = event.state.target;
  state.path = event.state.path || [event.state.word];
  const entry = await loadEntry(event.state.word);
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  refreshVisibleNeighbors(entry).catch(() => {});
});

els.hint.addEventListener("click", async () => {
  const runId = ++assistRunId;
  setAssistBusy(true);
  renderAssistMessage("Calculating hint...");

  try {
    const currentPath = await shortestPath(state.current, state.target);
    const currentDistance = currentPath ? currentPath.length - 1 : Infinity;
    const ranked = await Promise.all(state.visibleNeighbors.map(async (neighbor) => {
      const path = await shortestPath(neighbor.word, state.target);
      return {
        word: neighbor.word,
        score: neighbor.realScore ?? neighbor.score,
        distance: path ? path.length - 1 : Infinity
      };
    }));
    if (runId !== assistRunId) return;

    const best = ranked
      .filter((item) => item.distance < currentDistance)
      .sort((a, b) => a.distance - b.distance || b.score - a.score)
      .slice(0, 3);

    state.hints = new Set(best.map((item) => item.word));
    const entry = await loadEntry(state.current);
    render(entry);

    if (best.length) {
      renderAssistMessage(`Closest options: ${best.map((item) => `${item.word} (${item.distance})`).join(", ")}`);
    } else if (Number.isFinite(currentDistance)) {
      renderAssistMessage("No closer moves visible from here.");
    } else {
      renderAssistMessage("No path found from here.");
    }
  } catch {
    if (runId === assistRunId) renderAssistMessage("Could not calculate a hint from here.");
  } finally {
    if (runId === assistRunId) setAssistBusy(false);
  }
});

els.revealPath.addEventListener("click", async () => {
  const runId = ++assistRunId;
  setAssistBusy(true);
  renderAssistMessage("Calculating path...");

  try {
    const path = await shortestPath(state.current, state.target);
    if (runId !== assistRunId) return;
    if (path) {
      renderAssistPath(path);
    } else {
      renderAssistMessage("No path found from here.");
    }
  } catch {
    if (runId === assistRunId) renderAssistMessage("Could not calculate a path from here.");
  } finally {
    if (runId === assistRunId) setAssistBusy(false);
  }
});

els.newGame.addEventListener("click", newGame);

const params = new URLSearchParams(location.search);
const initialWord = params.get("word");
const initialTarget = params.get("target");

if (initialWord && initialTarget) {
  state.current = initialWord;
  state.target = initialTarget;
  state.path = [initialWord];
  loadEntry(initialTarget)
    .then(() => navigate(initialWord, false))
    .then((loaded) => {
      if (loaded) {
        history.replaceState({ word: initialWord, target: initialTarget, path: state.path }, "", location.href);
      }
    })
    .catch(newGame);
} else {
  newGame();
}
