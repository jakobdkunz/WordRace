const cache = new Map();
const pathCache = new Map();
const playablePathCache = new Map();
const playableNeighborsCache = new Map();
const preloading = new Set();
const DISPLAY_NEIGHBOR_COUNT = 12;
const MIN_PROGRESSIVE_OPTIONS = 3;
const HOW_TO_SEEN_KEY = "wordrace-how-to-seen";
const FREEPLAY_STATE_KEY = "wordrace-freeplay-state-v1";
const DAILY_STATE_KEY_PREFIX = "wordrace-daily-state-v1:";
const DAILY_PATH = "/";
const FREEPLAY_PATH = "/freeplay";
const DAY_MS = 24 * 60 * 60 * 1000;
let graphPromise = null;
let assistRunId = 0;

const state = {
  mode: "daily",
  puzzleNumber: 0,
  current: null,
  target: null,
  path: [],
  moveTypes: [],
  hints: new Set(),
  hintedPages: new Set(),
  hintsUsed: 0,
  revealPath: false,
  revealWord: null,
  celebratedWinKey: null,
  visibleNeighbors: [],
  undoSnapshot: null,
  startedAt: Date.now(),
  totalPausedMs: 0,
  pauseStartedAt: null,
  endedAt: null
};

const els = {
  title: document.querySelector("#wordTitle"),
  modeMenuButton: document.querySelector("#modeMenuButton"),
  modeMenuLabel: document.querySelector("#modeMenuLabel"),
  modeMenu: document.querySelector("#modeMenu"),
  dailyMode: document.querySelector("#dailyModeButton"),
  freeplayMode: document.querySelector("#freeplayModeButton"),
  targetPrompt: document.querySelector("#targetPrompt"),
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
  howTo: document.querySelector("#howToButton"),
  howToDialog: document.querySelector("#howToDialog"),
  howToClose: document.querySelector("#howToCloseButton"),
  detailsDialog: document.querySelector("#detailsDialog"),
  detailsContent: document.querySelector("#detailsContent"),
  detailsClose: document.querySelector("#detailsCloseButton")
};

function entryUrl(word) {
  return `/data/entries/${word.slice(0, 2)}/${word}.json`;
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
  if (!graphPromise) graphPromise = loadJson("/data/graph.json");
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
  const manifest = await loadJson("/data/manifest.json");
  const shard = String(Math.floor(Math.random() * manifest.randomShardCount)).padStart(2, "0");
  const words = await loadJson(`/data/random/${shard}.json`);
  return words[Math.floor(Math.random() * words.length)];
}

async function randomGame() {
  const manifest = await loadJson("/data/manifest.json");
  if (!manifest.gameShardCount) return null;
  const shard = String(Math.floor(Math.random() * manifest.gameShardCount)).padStart(2, "0");
  const games = await loadJson(`/data/games/${shard}.json`);
  if (!games.length) return null;
  return games[Math.floor(Math.random() * games.length)];
}

function todayPuzzleNumber() {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const epoch = new Date(2026, 4, 9);
  return Math.max(0, Math.floor((today - epoch) / DAY_MS));
}

async function dailyGame(puzzleNumber = todayPuzzleNumber()) {
  const puzzles = await loadJson("/data/daily.json");
  return {
    ...puzzles[puzzleNumber % puzzles.length],
    puzzleNumber
  };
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

async function distanceToTarget(word, target = state.target) {
  const path = await shortestPath(word, target);
  return path ? path.length - 1 : Infinity;
}

async function selectVisibleNeighbors(entry, target = state.target) {
  const visible = graphNeighbors(entry).map((neighbor) => ({ ...neighbor }));
  if (entry.word === target) return visible;

  const currentDistance = await distanceToTarget(entry.word, target);
  if (!Number.isFinite(currentDistance)) return visible;

  const visibleWords = new Set(visible.map((neighbor) => neighbor.word));
  const visibleDistances = await Promise.all(visible.map(async (neighbor, index) => ({
    index,
    word: neighbor.word,
    distance: await distanceToTarget(neighbor.word, target)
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
    `${entry.word}:${target}:slots`
  ).slice(0, needed);
  if (!replacementIndexes.length) return visible;

  const extras = await Promise.all(entry.neighbors.slice(DISPLAY_NEIGHBOR_COUNT).map(async (neighbor) => ({
    ...neighbor,
    distance: await distanceToTarget(neighbor.word, target)
  })));
  const additions = extras
    .filter((neighbor) => {
      if (visibleWords.has(neighbor.word)) return false;
      // Only swap in words exactly one step closer. Bigger jumps would be
      // shortcuts that graph.json doesn't know about, so "show path", hints
      // and move scoring would no longer reflect the true shortest path.
      return neighbor.distance === currentDistance - 1;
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

async function playableNeighbors(entry, target) {
  const key = pathKey(entry.word, target);
  if (!playableNeighborsCache.has(key)) {
    playableNeighborsCache.set(
      key,
      selectVisibleNeighbors(entry, target).then((neighbors) => neighbors.map((neighbor) => neighbor.word))
    );
  }
  return playableNeighborsCache.get(key);
}

async function shortestPlayablePath(start, target) {
  if (start === target) return [start];

  const key = pathKey(start, target);
  if (playablePathCache.has(key)) return playablePathCache.get(key);

  const queue = [start];
  const previous = new Map([[start, null]]);
  let index = 0;
  let result = null;

  while (index < queue.length && !result) {
    const word = queue[index++];
    let entry;
    try {
      entry = await loadEntry(word);
    } catch {
      continue;
    }

    for (const neighbor of await playableNeighbors(entry, target)) {
      if (previous.has(neighbor)) continue;
      previous.set(neighbor, word);
      if (neighbor === target) {
        result = buildPath(previous, target);
        break;
      }
      queue.push(neighbor);
    }
  }

  playablePathCache.set(key, result);
  return result;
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

  for (const [index, word] of state.path.slice(0, -1).entries()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "path-word";
    button.textContent = word;
    button.addEventListener("click", () => navigateToPathIndex(index));
    els.path.append(button);
  }
  els.currentPathWord.textContent = currentWord;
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

function openDialog(dialog) {
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
}

function closeDialog(dialog) {
  if (typeof dialog.close === "function") {
    dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

function hasSeenHowTo() {
  try {
    return localStorage.getItem(HOW_TO_SEEN_KEY) === "true";
  } catch {
    return true;
  }
}

function markHowToSeen() {
  try {
    localStorage.setItem(HOW_TO_SEEN_KEY, "true");
  } catch {
    // Ignore private browsing storage failures.
  }
}

function openHowTo({ markSeen = false } = {}) {
  if (markSeen) markHowToSeen();
  pauseGameClock();
  openDialog(els.howToDialog);
}

function closeHowTo() {
  markHowToSeen();
  resumeGameClock();
  closeDialog(els.howToDialog);
}

function pauseGameClock() {
  if (state.endedAt || state.pauseStartedAt) return;
  state.pauseStartedAt = Date.now();
  saveGameState();
}

function resumeGameClock() {
  if (!state.pauseStartedAt) return;
  state.totalPausedMs += Date.now() - state.pauseStartedAt;
  state.pauseStartedAt = null;
  saveGameState();
}

function elapsedGameMs(now = Date.now()) {
  const activePauseMs = state.pauseStartedAt ? now - state.pauseStartedAt : 0;
  return Math.max(0, (state.endedAt || now) - state.startedAt - state.totalPausedMs - activePauseMs);
}

function gameSnapshot() {
  const now = Date.now();
  const activePauseMs = state.pauseStartedAt ? now - state.pauseStartedAt : 0;
  return {
    mode: state.mode,
    puzzleNumber: state.puzzleNumber,
    current: state.current,
    target: state.target,
    path: state.path,
    moveTypes: state.moveTypes,
    hintedPages: [...state.hintedPages],
    hintsUsed: state.hintsUsed,
    startedAt: state.startedAt,
    totalPausedMs: state.totalPausedMs + activePauseMs,
    endedAt: state.endedAt
  };
}

function isValidSnapshot(snapshot) {
  return Boolean(snapshot?.current && snapshot?.target && Array.isArray(snapshot.path));
}

function dailyStateKey(puzzleNumber = todayPuzzleNumber()) {
  return `${DAILY_STATE_KEY_PREFIX}${puzzleNumber}`;
}

function appRoute() {
  return location.pathname.replace(/\/$/, "") === FREEPLAY_PATH ? "freeplay" : "daily";
}

function pathForMode(mode) {
  return mode === "freeplay" ? FREEPLAY_PATH : DAILY_PATH;
}

function updateDocumentTitle() {
  document.title = state.mode === "freeplay" ? "wordrace — freeplay" : "wordrace — semantic scavenger hunt!";
}

function setModeMenuOpen(isOpen) {
  els.modeMenu.hidden = !isOpen;
  els.modeMenuButton.setAttribute("aria-expanded", String(isOpen));
}

function updateModeMenu() {
  els.modeMenuLabel.textContent = state.mode;
  els.modeMenuLabel.className = `wordmark-mode ${state.mode}`;
  els.dailyMode.classList.toggle("active", state.mode === "daily");
  els.freeplayMode.classList.toggle("active", state.mode === "freeplay");
}

function saveGameState() {
  if (!state.current || !state.target) return;
  const snapshot = gameSnapshot();
  if (snapshot.mode === "freeplay") {
    try {
      sessionStorage.setItem(FREEPLAY_STATE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore private browsing storage failures.
    }
    return;
  }

  if (snapshot.mode === "daily") {
    try {
      localStorage.setItem(dailyStateKey(snapshot.puzzleNumber), JSON.stringify(snapshot));
    } catch {
      // Ignore private browsing storage failures.
    }
  }
}

function loadSavedDailyGameState() {
  try {
    const daily = JSON.parse(localStorage.getItem(dailyStateKey()) || "null");
    if (isValidSnapshot(daily) && daily.mode === "daily" && daily.puzzleNumber === todayPuzzleNumber()) {
      return daily;
    }
  } catch {
    // Ignore private browsing storage failures.
  }
  return null;
}

function loadSavedFreeplayGameState() {
  try {
    const freeplay = JSON.parse(sessionStorage.getItem(FREEPLAY_STATE_KEY) || "null");
    if (isValidSnapshot(freeplay) && freeplay.mode === "freeplay") {
      return freeplay;
    }
  } catch {
    // Ignore private browsing storage failures.
  }
  return null;
}

function applySnapshot(snapshot) {
  state.mode = snapshot.mode || "freeplay";
  state.puzzleNumber = Number.isInteger(snapshot.puzzleNumber) ? snapshot.puzzleNumber : todayPuzzleNumber();
  state.current = snapshot.current;
  state.target = snapshot.target;
  state.path = snapshot.path?.length ? [...snapshot.path] : [snapshot.current];
  state.moveTypes = Array.isArray(snapshot.moveTypes) ? [...snapshot.moveTypes] : [];
  state.hintedPages = new Set(Array.isArray(snapshot.hintedPages) ? snapshot.hintedPages : []);
  state.hintsUsed = state.hintedPages.size || (Number.isInteger(snapshot.hintsUsed) ? snapshot.hintsUsed : 0);
  state.startedAt = snapshot.startedAt || Date.now();
  state.totalPausedMs = Number.isInteger(snapshot.totalPausedMs) ? snapshot.totalPausedMs : 0;
  state.pauseStartedAt = null;
  state.endedAt = snapshot.endedAt || null;
  state.undoSnapshot = null;
  state.celebratedWinKey = null;
}

function updateHistory(replace = false) {
  const method = replace ? "replaceState" : "pushState";
  history[method](gameSnapshot(), "", pathForMode(state.mode));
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
  count.textContent = path ? pathMoveText(path) : "no path found";

  section.append(heading, count);
  if (path) section.append(createWordPath(path));
  return section;
}

// A row of word "chips" that light up left to right, like a path being traced.
function createPathLoading(text, nodeCount = 5) {
  const wrapper = document.createElement("div");
  wrapper.className = "path-loading";
  wrapper.setAttribute("role", "status");

  const track = document.createElement("div");
  track.className = "path-loading-track";
  track.setAttribute("aria-hidden", "true");
  for (let i = 0; i < nodeCount; i += 1) {
    if (i > 0) {
      const link = document.createElement("span");
      link.className = "path-loading-link";
      link.style.setProperty("--i", String(i - 0.5));
      track.append(link);
    }
    const node = document.createElement("span");
    node.className = "path-loading-node";
    node.style.setProperty("--i", String(i));
    track.append(node);
  }

  const label = document.createElement("p");
  label.className = "message";
  label.textContent = text;

  wrapper.append(track, label);
  return wrapper;
}

async function openWinDetails() {
  const playerPath = [...state.path];
  els.detailsContent.replaceChildren();

  els.detailsContent.append(createPathLoading("calculating shortest path..."));

  openDialog(els.detailsDialog);

  const playableShortest = await shortestPlayablePath(playerPath[0], state.target);
  const shortest = !playableShortest || playerPath.length < playableShortest.length
    ? playerPath
    : playableShortest;
  els.detailsContent.replaceChildren(
    createDetailsSection("your path", playerPath),
    createDetailsSection("shortest path", shortest)
  );
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (minutes) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  parts.push(`${seconds} ${seconds === 1 ? "second" : "seconds"}`);
  return parts.join(", ");
}

function resultBlocks() {
  return state.moveTypes.map((type) => {
    if (type === "hint") return "🟪";
    if (type === "productive") return "🟩";
    return "⬜️";
  }).join("");
}

function dailyResultText() {
  const elapsed = formatDuration(elapsedGameMs());
  const moves = Math.max(0, state.path.length - 1);
  return [
    `wordrace #${state.puzzleNumber}`,
    `"${state.path[0]}" -> "${state.target}"`,
    `solved in ${elapsed} using ${moves} ${moves === 1 ? "move" : "moves"} and ${state.hintsUsed} ${state.hintsUsed === 1 ? "hint" : "hints"}!`,
    resultBlocks(),
    "https://wordrace.jakobkunz.com"
  ].join("\n");
}

function markHintUsedForCurrentPage() {
  if (!state.current || state.hintedPages.has(state.current)) return;
  state.hintedPages.add(state.current);
  state.hintsUsed = Math.max(state.hintsUsed, state.hintedPages.size);
  saveGameState();
}

const ICONS = {
  copy: "M8 2h9c1.1 0 2 .9 2 2v11h-2V4H8V2ZM5 6h9c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2V8c0-1.1.9-2 2-2Zm0 2v12h9V8H5Z",
  check: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z",
  info: "M11 17h2v-6h-2v6Zm1-8.75c.69 0 1.25-.56 1.25-1.25S12.69 5.75 12 5.75 10.75 6.31 10.75 7 11.31 8.25 12 8.25ZM12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z"
};

function iconSvg(pathData) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathData);
  svg.append(path);
  return svg;
}

function setButtonLabel(button, label, iconName = null, iconSide = "right") {
  button.replaceChildren();
  if (iconName && iconSide === "left") button.append(iconSvg(ICONS[iconName]));
  const text = document.createElement("span");
  text.textContent = label;
  button.append(text);
  if (iconName && iconSide !== "left") button.append(iconSvg(ICONS[iconName]));
}

function setShareButtonDefault(button) {
  setButtonLabel(button, "share score", "copy");
}

function setShareButtonCopied(button) {
  setButtonLabel(button, "copied", "check");
}

async function copyDailyResults(button) {
  const text = dailyResultText();
  try {
    await navigator.clipboard.writeText(text);
    setShareButtonCopied(button);
    window.setTimeout(() => {
      setShareButtonDefault(button);
    }, 1400);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (copied) {
      setShareButtonCopied(button);
    } else {
      setButtonLabel(button, "copy failed");
    }
    window.setTimeout(() => {
      setShareButtonDefault(button);
    }, 1400);
  }
}

async function updateRevealWord() {
  if (!state.revealPath) return;
  const path = await shortestPath(state.current, state.target);
  setRevealPath(Boolean(path?.[1]), path?.[1] || null);
  if (path?.[1]) markHintUsedForCurrentPage();
}

async function classifyMove(nextWord) {
  if (state.hints.has(nextWord)) return "hint";
  const [currentPath, nextPath] = await Promise.all([
    shortestPath(state.current, state.target),
    shortestPath(nextWord, state.target)
  ]);
  const currentDistance = currentPath ? currentPath.length - 1 : Infinity;
  const nextDistance = nextPath ? nextPath.length - 1 : Infinity;
  return nextDistance < currentDistance ? "productive" : "miss";
}

function render(entry) {
  if (els.title) els.title.textContent = entry.word;
  els.targetPrompt.textContent = state.mode === "daily" ? "find today's word:" : "find the word:";
  els.target.textContent = state.target;
  els.newGame.textContent = state.mode === "freeplay" ? "new game" : "freeplay →";
  els.moves.textContent = String(Math.max(0, state.path.length - 1));
  renderPath();

  const isWin = entry.word === state.target;
  if (isWin && !state.endedAt) {
    state.endedAt = Date.now();
    saveGameState();
  }
  if (isWin && state.mode === "daily") {
    els.undo.disabled = true;
    for (const button of els.path.querySelectorAll("button")) button.disabled = true;
  }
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

    if (state.mode === "daily") {
      const puzzle = document.createElement("p");
      puzzle.className = "win-puzzle";
      puzzle.textContent = `wordrace #${state.puzzleNumber}`;
      panel.append(puzzle);
    }

    const title = document.createElement("h2");
    title.textContent = "you found it!";

    const word = document.createElement("strong");
    word.className = "win-word";
    word.textContent = state.target;

    const summary = document.createElement("p");
    summary.className = "win-summary";
    summary.textContent = `solved in ${moves} ${moves === 1 ? "move" : "moves"}.`;

    const detailsButton = document.createElement("button");
    detailsButton.type = "button";
    detailsButton.className = "win-details";
    setButtonLabel(detailsButton, "details", "info");
    detailsButton.addEventListener("click", openWinDetails);

    if (state.mode === "daily") {
      const copyButton = document.createElement("button");
      copyButton.type = "button";
      copyButton.className = "win-copy";
      setShareButtonDefault(copyButton);
      copyButton.addEventListener("click", () => copyDailyResults(copyButton));
      panel.append(title, word, summary, detailsButton, copyButton);
    } else {
      panel.append(title, word, summary, detailsButton);
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "win-new-game";
    button.textContent = state.mode === "freeplay" ? "new game" : "freeplay →";
    button.addEventListener("click", () => {
      newFreeplayGame(state.mode === "freeplay");
    });

    panel.append(button);
    els.neighbors.append(panel);

    const winKey = `${state.current}:${state.target}:${state.path.length}`;
    if (state.celebratedWinKey !== winKey) {
      state.celebratedWinKey = winKey;
      requestAnimationFrame(launchWinConfetti);
    }
    return;
  }

  for (const neighbor of state.visibleNeighbors) {
    const link = document.createElement("a");
    const classes = ["neighbor"];
    if (state.revealWord === neighbor.word) {
      classes.push("reveal");
    } else if (state.hints.has(neighbor.word)) {
      classes.push("hint");
    }
    link.className = classes.join(" ");
    link.href = location.pathname;
    const word = document.createElement("span");
    word.textContent = neighbor.word;
    link.append(word);
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      const moveType = await classifyMove(neighbor.word);
      navigate(neighbor.word, true, moveType);
    });
    els.neighbors.append(link);
  }
}

async function navigate(word, push = false, moveType = null) {
  if (push) resetAssist({ preserveReveal: state.revealPath });
  let entry;
  try {
    entry = await loadEntry(word);
  } catch {
    await newFreeplayGame();
    return false;
  }
  state.current = word;
  if (word !== state.target) state.celebratedWinKey = null;
  if (push) {
    state.undoSnapshot = null;
    state.path = [...state.path, word];
    state.moveTypes = [...state.moveTypes, moveType || "miss"];
  }

  await updateRevealWord();
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  for (const neighbor of state.visibleNeighbors) preload(neighbor.word);
  refreshVisibleNeighbors(entry).catch(() => {});

  if (push) {
    saveGameState();
    updateHistory(false);
  } else {
    saveGameState();
  }
  return true;
}

async function navigateToPathIndex(index) {
  if (index < 0 || index >= state.path.length - 1) return;
  const nextPath = state.path.slice(0, index + 1);
  const word = nextPath[nextPath.length - 1];
  state.undoSnapshot = {
    word: state.current,
    path: [...state.path],
    moveTypes: [...state.moveTypes]
  };
  resetAssist({ preserveReveal: state.revealPath });
  state.path = nextPath;
  state.moveTypes = state.moveTypes.slice(0, index);
  const loaded = await navigate(word, false);
  if (loaded) {
    saveGameState();
    updateHistory(false);
  }
}

async function undoMove() {
  if (state.undoSnapshot) {
    const snapshot = state.undoSnapshot;
    state.undoSnapshot = null;
    resetAssist({ preserveReveal: state.revealPath });
    state.path = [...snapshot.path];
    state.moveTypes = [...snapshot.moveTypes];
    const loaded = await navigate(snapshot.word, false);
    if (loaded) {
      saveGameState();
      updateHistory(false);
    }
    return;
  }

  if (state.path.length <= 1) return;
  resetAssist({ preserveReveal: state.revealPath });
  const nextPath = state.path.slice(0, -1);
  const word = nextPath[nextPath.length - 1];
  state.path = nextPath;
  state.moveTypes = state.moveTypes.slice(0, -1);
  const loaded = await navigate(word, false);
  if (loaded) {
    saveGameState();
    updateHistory(false);
  }
}

async function startGame({ start, target, mode = "freeplay", puzzleNumber = todayPuzzleNumber(), path = [start], moveTypes = [], hintedPages = [], hintsUsed = 0, startedAt = Date.now(), totalPausedMs = 0, endedAt = null }, replaceHistory = true) {
  resetAssist();
  state.undoSnapshot = null;
  state.celebratedWinKey = null;
  state.mode = mode;
  state.puzzleNumber = puzzleNumber;
  state.current = path[path.length - 1] || start;
  state.target = target;
  updateDocumentTitle();
  updateModeMenu();
  state.path = [...path];
  state.moveTypes = [...moveTypes];
  state.hintedPages = new Set(hintedPages);
  state.hintsUsed = state.hintedPages.size || hintsUsed;
  state.startedAt = startedAt;
  state.totalPausedMs = totalPausedMs;
  state.pauseStartedAt = null;
  state.endedAt = endedAt;
  if (els.title) els.title.textContent = "loading...";
  els.neighbors.innerHTML = '<p class="message">choosing a start and target...</p>';

  const entry = await loadEntry(state.current);
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  for (const neighbor of state.visibleNeighbors) preload(neighbor.word);
  refreshVisibleNeighbors(entry).catch(() => {});
  if (els.howToDialog.open) pauseGameClock();

  saveGameState();
  updateHistory(replaceHistory);
}

async function startDailyPuzzle(replaceHistory = true) {
  const savedDaily = loadSavedDailyGameState();
  if (savedDaily) {
    await startGame(savedDaily, replaceHistory);
    return;
  }

  const game = await dailyGame();
  await startGame({
    start: game.start,
    target: game.target,
    mode: "daily",
    puzzleNumber: game.puzzleNumber
  }, replaceHistory);
}

async function newFreeplayGame(replaceHistory = appRoute() === "freeplay") {
  const game = await randomGame();
  const start = game?.start || await randomWord();
  const target = game?.target || await chooseTarget(start);
  await startGame({ start, target, mode: "freeplay" }, replaceHistory);
}

async function startFreeplay(replaceHistory = true) {
  const savedFreeplay = loadSavedFreeplayGameState();
  if (savedFreeplay) {
    await startGame(savedFreeplay, replaceHistory);
    return;
  }
  await newFreeplayGame(replaceHistory);
}

async function goToDaily(replaceHistory = appRoute() === "daily") {
  await startDailyPuzzle(replaceHistory);
}

async function goToFreeplay(replaceHistory = appRoute() === "freeplay") {
  await startFreeplay(replaceHistory);
}

window.addEventListener("popstate", async (event) => {
  if (!event.state) {
    loadCurrentRoute(true).catch(() => startDailyPuzzle(true));
    return;
  }
  resetAssist({ preserveReveal: state.revealPath });
  applySnapshot(event.state);
  const entry = await loadEntry(state.current);
  await updateRevealWord();
  state.visibleNeighbors = graphNeighbors(entry);
  render(entry);
  refreshVisibleNeighbors(entry).catch(() => {});
  saveGameState();
});

window.addEventListener("beforeunload", saveGameState);

els.detailsClose.addEventListener("click", () => closeDialog(els.detailsDialog));
els.detailsDialog.addEventListener("click", (event) => {
  if (event.target === els.detailsDialog) closeDialog(els.detailsDialog);
});
els.howTo.addEventListener("click", () => openHowTo({ markSeen: true }));
els.howToClose.addEventListener("click", closeHowTo);
els.howToDialog.addEventListener("click", (event) => {
  if (event.target === els.howToDialog) closeHowTo();
});
els.howToDialog.addEventListener("close", () => {
  markHowToSeen();
  resumeGameClock();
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
      markHintUsedForCurrentPage();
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
    if (best.length) {
      markHintUsedForCurrentPage();
    }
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
    if (path?.[1]) markHintUsedForCurrentPage();
    const entry = await loadEntry(state.current);
    render(entry);
  } catch {
    if (runId === assistRunId) setRevealPath(false);
  } finally {
    if (runId === assistRunId) setAssistBusy(false);
  }
});

els.modeMenuButton.addEventListener("click", () => {
  setModeMenuOpen(els.modeMenu.hidden);
});
els.dailyMode.addEventListener("click", (event) => {
  event.preventDefault();
  setModeMenuOpen(false);
  goToDaily(appRoute() === "daily").catch(() => {});
});
els.freeplayMode.addEventListener("click", (event) => {
  event.preventDefault();
  setModeMenuOpen(false);
  newFreeplayGame(appRoute() === "freeplay").catch(() => {});
});
document.addEventListener("click", (event) => {
  if (els.modeMenu.hidden || event.target.closest(".wordmark-menu")) return;
  setModeMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  setModeMenuOpen(false);
});
els.newGame.addEventListener("click", () => {
  newFreeplayGame(state.mode === "freeplay").catch(() => {});
});

async function loadCurrentRoute(replaceHistory = true) {
  const params = new URLSearchParams(location.search);
  const initialWord = params.get("start");
  const initialTarget = params.get("goal");

  if (initialWord && initialTarget) {
    await startGame({ start: initialWord, target: initialTarget, mode: "freeplay" }, replaceHistory);
    return;
  }

  if (appRoute() === "freeplay") {
    await startFreeplay(replaceHistory);
    return;
  }

  await startDailyPuzzle(replaceHistory);
}

loadCurrentRoute(true).catch(() => startDailyPuzzle(true));

if (!hasSeenHowTo()) {
  requestAnimationFrame(() => openHowTo());
}
