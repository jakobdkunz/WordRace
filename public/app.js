const cache = new Map();
const pathCache = new Map();
const preloading = new Set();
const DISPLAY_NEIGHBOR_COUNT = 16;
const MIN_PROGRESSIVE_OPTIONS = 3;
let graphPromise = null;
let assistRunId = 0;

const state = {
  current: null,
  target: null,
  path: [],
  hints: new Set(),
  revealPath: false,
  revealWord: null,
  celebratedWinKey: null,
  visibleNeighbors: [],
  undoSnapshot: null
};

const els = {
  title: document.querySelector("#wordTitle"),
  target: document.querySelector("#targetWord"),
  moves: document.querySelector("#moveCount"),
  path: document.querySelector("#path"),
  currentPathWord: document.querySelector("#currentPathWord"),
  undo: document.querySelector("#undoButton"),
  playArea: document.querySelector("#playArea"),
  assistOutput: document.querySelector("#assistOutput"),
  neighbors: document.querySelector("#neighbors"),
  hint: document.querySelector("#hintButton"),
  revealPath: document.querySelector("#revealPathButton"),
  newGame: document.querySelector("#newGameButton"),
  detailsDialog: document.querySelector("#detailsDialog"),
  detailsContent: document.querySelector("#detailsContent"),
  detailsClose: document.querySelector("#detailsCloseButton")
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
  const currentWord = state.path[state.path.length - 1] || state.current || "";
  els.currentPathWord.textContent = currentWord;

  for (const [index, word] of state.path.slice(0, -1).entries()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "path-word";
    button.textContent = word;
    button.addEventListener("click", () => navigateToPathIndex(index));
    els.path.append(button);
  }
  els.undo.disabled = state.path.length <= 1 && !state.undoSnapshot;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    els.path.scrollLeft = els.path.scrollWidth;
  }));
}

function resetAssist({ preserveReveal = false } = {}) {
  assistRunId += 1;
  state.hints = new Set();
  if (!preserveReveal) {
    state.revealPath = false;
    state.revealWord = null;
  }
  state.visibleNeighbors = [];
  els.assistOutput.replaceChildren();
  els.hint.disabled = false;
  els.revealPath.disabled = false;
  els.revealPath.classList.toggle("active", state.revealPath);
  els.revealPath.setAttribute("aria-pressed", String(state.revealPath));
}

function setAssistBusy(isBusy) {
  els.hint.disabled = isBusy;
  els.revealPath.disabled = isBusy;
}

function setRevealPath(isActive, word = null) {
  state.revealPath = isActive;
  state.revealWord = isActive ? word : null;
  els.revealPath.classList.toggle("active", isActive);
  els.revealPath.setAttribute("aria-pressed", String(isActive));
}

function launchWinConfetti() {
  if (typeof window.confetti !== "function") return;
  const defaults = {
    disableForReducedMotion: true,
    origin: { x: 0.5, y: 0.43 },
    colors: ["#7c3aed", "#9a5b2f", "#256d85", "#2f8f72", "#d9a441", "#d64f6f"],
    ticks: 260,
    zIndex: 20
  };

  window.confetti({
    ...defaults,
    particleCount: 110,
    spread: 92,
    startVelocity: 44,
    gravity: 0.9,
    scalar: 0.88
  });

  window.confetti({
    ...defaults,
    particleCount: 70,
    spread: 142,
    startVelocity: 28,
    gravity: 0.78,
    decay: 0.91,
    scalar: 0.72
  });
}

function pathMoveText(path) {
  const moves = Math.max(0, path.length - 1);
  return `${moves} ${moves === 1 ? "move" : "moves"}`;
}

function createWordPath(path) {
  const wrapper = document.createElement("div");
  wrapper.className = "details-path";

  for (const [index, word] of path.entries()) {
    const item = document.createElement("span");
    item.className = "details-word";
    item.textContent = word;
    wrapper.append(item);

    if (index < path.length - 1) {
      const divider = document.createElement("span");
      divider.className = "details-divider";
      divider.textContent = "/";
      wrapper.append(divider);
    }
  }

  return wrapper;
}

function createDetailsSection(title, path) {
  const section = document.createElement("section");
  section.className = "details-section";

  const heading = document.createElement("h3");
  heading.textContent = title;

  const count = document.createElement("p");
  count.className = "details-count";
  count.textContent = path ? pathMoveText(path) : "No path found";

  section.append(heading, count);
  if (path) section.append(createWordPath(path));
  return section;
}

async function openWinDetails() {
  const playerPath = [...state.path];
  els.detailsContent.replaceChildren();

  const loading = document.createElement("p");
  loading.className = "message";
  loading.textContent = "Calculating shortest path...";
  els.detailsContent.append(loading);

  if (typeof els.detailsDialog.showModal === "function") {
    els.detailsDialog.showModal();
  } else {
    els.detailsDialog.setAttribute("open", "");
  }

  const shortest = await shortestPath(playerPath[0], state.target);
  els.detailsContent.replaceChildren(
    createDetailsSection("Your path", playerPath),
    createDetailsSection("Shortest path", shortest)
  );
}

async function updateRevealWord() {
  if (!state.revealPath) return;
  const path = await shortestPath(state.current, state.target);
  setRevealPath(Boolean(path?.[1]), path?.[1] || null);
}

function render(entry) {
  if (els.title) els.title.textContent = entry.word;
  els.target.textContent = state.target;
  els.moves.textContent = String(Math.max(0, state.path.length - 1));
  renderPath();

  const isWin = entry.word === state.target;
  els.playArea.classList.toggle("win", isWin);
  els.neighbors.classList.toggle("win-layout", isWin);
  els.hint.disabled = isWin;
  els.revealPath.disabled = isWin;
  els.revealPath.classList.toggle("active", !isWin && state.revealPath);
  els.revealPath.setAttribute("aria-pressed", String(!isWin && state.revealPath));

  els.neighbors.replaceChildren();
  if (isWin) {
    const moves = Math.max(0, state.path.length - 1);
    const panel = document.createElement("div");
    panel.className = "win-panel";

    const title = document.createElement("h2");
    title.textContent = "You found it!";

    const word = document.createElement("strong");
    word.className = "win-word";
    word.textContent = state.target;

    const summary = document.createElement("p");
    summary.className = "win-summary";
    summary.textContent = `Solved in ${moves} ${moves === 1 ? "move" : "moves"}.`;

    const detailsButton = document.createElement("button");
    detailsButton.type = "button";
    detailsButton.className = "win-details";
    detailsButton.textContent = "Details";
    detailsButton.addEventListener("click", openWinDetails);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "win-new-game";
    button.textContent = "New game →";
    button.addEventListener("click", newGame);

    panel.append(title, word, summary, detailsButton, button);
    els.neighbors.append(panel);

    const winKey = `${state.current}:${state.target}:${state.path.length}`;
    if (state.celebratedWinKey !== winKey) {
      state.celebratedWinKey = winKey;
      requestAnimationFrame(launchWinConfetti);
    }
    return;
  }

  for (const neighbor of state.visibleNeighbors) {
    const score = neighbor.displayScore ?? neighbor.score;
    const link = document.createElement("a");
    const classes = ["neighbor"];
    if (state.revealWord === neighbor.word) {
      classes.push("reveal");
    } else if (state.hints.has(neighbor.word)) {
      classes.push("hint");
    }
    link.className = classes.join(" ");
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
  if (push) resetAssist({ preserveReveal: state.revealPath });
  let entry;
  try {
    entry = await loadEntry(word);
  } catch {
    await newGame();
    return false;
  }
  state.current = word;
  if (word !== state.target) state.celebratedWinKey = null;
  if (push) {
    state.undoSnapshot = null;
    state.path = [...state.path, word];
  }

  await updateRevealWord();
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  for (const neighbor of state.visibleNeighbors) preload(neighbor.word);
  refreshVisibleNeighbors(entry).catch(() => {});

  if (push) {
    history.pushState({ word, target: state.target, path: state.path }, "", `?word=${encodeURIComponent(word)}&target=${encodeURIComponent(state.target)}`);
  }
  return true;
}

async function navigateToPathIndex(index) {
  if (index < 0 || index >= state.path.length - 1) return;
  const nextPath = state.path.slice(0, index + 1);
  const word = nextPath[nextPath.length - 1];
  state.undoSnapshot = {
    word: state.current,
    path: [...state.path]
  };
  resetAssist({ preserveReveal: state.revealPath });
  state.path = nextPath;
  const loaded = await navigate(word, false);
  if (loaded) {
    history.pushState({ word, target: state.target, path: state.path }, "", `?word=${encodeURIComponent(word)}&target=${encodeURIComponent(state.target)}`);
  }
}

async function undoMove() {
  if (state.undoSnapshot) {
    const snapshot = state.undoSnapshot;
    state.undoSnapshot = null;
    resetAssist({ preserveReveal: state.revealPath });
    state.path = [...snapshot.path];
    const loaded = await navigate(snapshot.word, false);
    if (loaded) {
      history.pushState({ word: snapshot.word, target: state.target, path: state.path }, "", `?word=${encodeURIComponent(snapshot.word)}&target=${encodeURIComponent(state.target)}`);
    }
    return;
  }

  if (state.path.length <= 1) return;
  resetAssist({ preserveReveal: state.revealPath });
  const nextPath = state.path.slice(0, -1);
  const word = nextPath[nextPath.length - 1];
  state.path = nextPath;
  const loaded = await navigate(word, false);
  if (loaded) {
    history.pushState({ word, target: state.target, path: state.path }, "", `?word=${encodeURIComponent(word)}&target=${encodeURIComponent(state.target)}`);
  }
}

async function newGame() {
  resetAssist();
  state.undoSnapshot = null;
  state.celebratedWinKey = null;
  if (els.title) els.title.textContent = "Loading...";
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
  resetAssist({ preserveReveal: state.revealPath });
  state.undoSnapshot = null;
  state.current = event.state.word;
  state.target = event.state.target;
  state.path = event.state.path || [event.state.word];
  const entry = await loadEntry(event.state.word);
  await updateRevealWord();
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  refreshVisibleNeighbors(entry).catch(() => {});
});

els.detailsClose.addEventListener("click", () => els.detailsDialog.close());
els.detailsDialog.addEventListener("click", (event) => {
  if (event.target === els.detailsDialog) els.detailsDialog.close();
});

els.undo.addEventListener("click", undoMove);
els.hint.addEventListener("click", async () => {
  const runId = ++assistRunId;
  setRevealPath(false);
  els.assistOutput.replaceChildren();
  setAssistBusy(true);

  try {
    if (state.visibleNeighbors.some((neighbor) => neighbor.word === state.target)) {
      state.hints = new Set([state.target]);
      const entry = await loadEntry(state.current);
      render(entry);
      return;
    }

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
  } catch {
    if (runId === assistRunId) state.hints = new Set();
  } finally {
    if (runId === assistRunId) setAssistBusy(false);
  }
});

els.revealPath.addEventListener("click", async () => {
  if (state.revealPath) {
    const entry = await loadEntry(state.current);
    setRevealPath(false);
    render(entry);
    return;
  }

  const runId = ++assistRunId;
  state.hints = new Set();
  els.assistOutput.replaceChildren();
  setAssistBusy(true);

  try {
    const path = await shortestPath(state.current, state.target);
    if (runId !== assistRunId) return;
    setRevealPath(Boolean(path?.[1]), path?.[1] || null);
    const entry = await loadEntry(state.current);
    render(entry);
  } catch {
    if (runId === assistRunId) setRevealPath(false);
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
