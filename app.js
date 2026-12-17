import {
  get,
  onValue,
  push,
  ref,
  remove,
  set
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";
import { database, getSignedInUser } from "./firebase.js";

const actions = [
  {
    name: "Forge A Path (STR)",
    ability: "str",
    description: "Add 2 Right Path cards to the discard pile from outside the game."
  },
  {
    name: "Scout Ahead (DEX)",
    ability: "dex",
    description: "Reveal the top card of the deck and one card at The Crossroads. The deck card stays on top; choose from The Crossroads as usual."
  },
  {
    name: "It's Elementary! (INT)",
    ability: "int",
    description: "Draw 3 cards, choose 1 to put on the bottom of the deck, then shuffle and place the other 2 on top."
  },
  {
    name: "Careful Consideration (WIS)",
    ability: "wis",
    description: "Reveal 2 cards at The Crossroads this turn and choose one."
  },
  {
    name: "Boost Moral (CHA)",
    ability: "cha",
    description: "Remove a Dead End from The Crossroads. Draw a replacement card face down."
  }
];

const cardInfo = {
  path: { name: "Right Path", description: "The party moves closer to finding the exit." },
  deadEnd: { name: "Dead End", description: "This stays at The Crossroads and takes up a space." },
  monster: { name: "Monster", description: "The stalking monster draws closer." },
  trap: { name: "Trap", description: "The active player may try to disarm it." }
};

const trapInfo = {
  slowing: {
    name: "Slowing Trap",
    dc: (mazeDc) => mazeDc - 1,
    effect: "On a failed disarm, add a Dead End to The Crossroads after it clears."
  },
  poison: {
    name: "Poison Dart Trap",
    dc: (mazeDc) => mazeDc + 1,
    effect: "On a failed disarm, everyone makes a save against DC maze DC + 2. A failed save deals 1d12 poison damage."
  },
  sleep: {
    name: "Sleep Dust Trap",
    dc: (mazeDc) => mazeDc,
    effect: "On a failed disarm, add a Monster to the top of the deck and the active player skips their next two turns."
  }
};

const abilityFields = [
  ["str", "STR"],
  ["dex", "DEX"],
  ["int", "INT"],
  ["wis", "WIS"],
  ["cha", "CHA"],
  ["con", "CON"]
];

const playersElement = document.querySelector("#players");
const setupForm = document.querySelector("#setup-form");
const gamePanel = document.querySelector("#game-panel");
let playerCount = 0;
let hardMode = false;
let selectedActions = new Set(actions.map((action) => action.name));
let game = null;
let nextCardId = 1;
let onlineSession = null;
let onlineMembers = {};
let onlineRequests = {};
let handledCommands = new Set();
let commandQueue = Promise.resolve();
let approvalQueue = Promise.resolve();
let publicWriteQueue = Promise.resolve();
let roomUnsubscribers = [];
let celebrationTimer = null;
let queuedCardPopups = [];

function clearRoomSubscriptions() {
  for (const unsubscribe of roomUnsubscribers) unsubscribe();
  roomUnsubscribers = [];
}

function isOnlineHost() {
  return onlineSession?.role === "host";
}

function isOnlineGuest() {
  return onlineSession?.role === "guest";
}

function isGuestTurn() {
  return !isOnlineGuest()
    || currentPlayer().name.toLocaleLowerCase() === onlineSession.name.toLocaleLowerCase();
}

function showOnlineStatus(message, isError = false) {
  for (const element of document.querySelectorAll(".online-status")) {
    element.textContent = message;
    element.classList.toggle("error", isError);
  }
}

function showPlayerIdentity(name) {
  document.querySelector("#player-identity-name").textContent = name;
  document.querySelector("#player-identity").hidden = false;
}

function celebrateRightPath(playerName) {
  const overlay = document.querySelector("#celebration-overlay");
  const confetti = document.querySelector("#confetti");
  const message = document.querySelector("#celebration-message");
  const colors = ["#f3c969", "#f7f1df", "#88c7a2", "#e98663", "#a99be8"];
  confetti.replaceChildren();
  for (let index = 0; index < 36; index += 1) {
    const piece = document.createElement("span");
    piece.className = "confetti-piece";
    piece.style.setProperty("--drift-x", `${randomInt(-210, 210)}px`);
    piece.style.setProperty("--drift-y", `${randomInt(100, 300)}px`);
    piece.style.setProperty("--spin", `${randomInt(-540, 540)}deg`);
    piece.style.setProperty("--delay", `${randomInt(0, 180)}ms`);
    piece.style.setProperty("--confetti-color", colors[index % colors.length]);
    confetti.append(piece);
  }
  message.textContent = `${playerName} found a Right Path!`;
  overlay.hidden = false;
  clearTimeout(celebrationTimer);
  celebrationTimer = window.setTimeout(() => {
    overlay.hidden = true;
  }, 1900);
}

function showCardPopup(type) {
  const popup = document.querySelector("#card-popup");
  const image = document.querySelector("#card-popup-image");
  const title = document.querySelector("#card-popup-title");
  const popupCards = {
    path: { title: "Right Path found", src: "./assets/labyrinth-right-path.jpg" },
    win: { title: "You escaped the labyrinth!", src: "./assets/labyrinth-freedom.jpg" },
    trap: { title: "A trap!", src: "./assets/labyrinth-trap.jpg" },
    monster: { title: "A monster!", src: "./assets/labyrinth-monster.jpg" }
  };
  const card = popupCards[type];
  if (!card) return;
  if (!popup.hidden) {
    queuedCardPopups.push(type);
    return;
  }
  title.textContent = card.title;
  image.src = new URL(card.src, import.meta.url).href;
  image.alt = card.title;
  popup.hidden = false;
  document.querySelector("#card-popup-close").focus();
}

function closeCardPopup() {
  const popup = document.querySelector("#card-popup");
  popup.hidden = true;
  const nextPopup = queuedCardPopups.shift();
  if (nextPopup) showCardPopup(nextPopup);
}

function getNewReveal(log, previousLog = []) {
  const previousEntries = new Set(previousLog);
  const reveal = log.find((entry) => !previousEntries.has(entry)
    && / reveals (Right Path|Trap|Monster)\.$/.test(entry));
  if (!reveal) return null;
  const match = reveal.match(/: (.+) reveals (Right Path|Trap|Monster)\.$/);
  if (!match) return null;
  return {
    playerName: match[1],
    type: { "Right Path": "path", Trap: "trap", Monster: "monster" }[match[2]]
  };
}

function describeFirebaseError(error) {
  const code = error?.code ? ` (${error.code})` : "";
  return `${error?.message ?? "An unexpected Firebase error occurred."}${code}`;
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle(items) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(0, index);
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function createCard(type) {
  return { id: nextCardId++, type };
}

function addPlayer(name = "", modifiers = {}) {
  playerCount += 1;
  const row = document.createElement("fieldset");
  row.className = "player-row";
  row.innerHTML = `
    <legend class="player-row-title">Player ${playerCount}</legend>
    <label class="field player-name-field">
      <span>Character name</span>
      <input name="player-name" type="text" maxlength="40" autocomplete="off" required>
    </label>
    ${abilityFields.map(([key, label]) => `
      <label class="modifier-field">
        <span>${label}</span>
        <input name="${key}" type="number" min="-10" max="20" value="0" aria-label="${label} modifier">
      </label>
    `).join("")}
    <label class="modifier-field initiative-field">
      <span>Initiative</span>
      <input name="initiative" type="number" min="-50" max="100" value="0" aria-label="Initiative total" required>
    </label>
    <button class="remove-player" type="button" aria-label="Remove player ${playerCount}">×</button>
  `;
  row.querySelector('[name="player-name"]').value = name;
  for (const [key] of abilityFields) {
    row.querySelector(`[name="${key}"]`).value = modifiers[key] ?? 0;
  }
  row.querySelector(".remove-player").addEventListener("click", () => {
    if (playersElement.children.length > 2) {
      row.remove();
      renumberPlayers();
    }
  });
  playersElement.append(row);
  updateRemovePlayerButtons();
  updatePlayerCount();
  updateActionCountPreview();
}

function renumberPlayers() {
  [...playersElement.children].forEach((row, index) => {
    const number = index + 1;
    row.querySelector("legend").textContent = `Player ${number}`;
    row.querySelector(".remove-player").setAttribute("aria-label", `Remove player ${number}`);
  });
  playerCount = playersElement.children.length;
  updateRemovePlayerButtons();
  updatePlayerCount();
  updateActionCountPreview();
}

function updateRemovePlayerButtons() {
  const canRemovePlayer = playersElement.children.length > 2;
  for (const button of playersElement.querySelectorAll(".remove-player")) {
    button.disabled = !canRemovePlayer;
  }
}

function updatePlayerCount() {
  const count = playersElement.children.length;
  document.querySelector("#player-count").textContent =
    `${count} ${count === 1 ? "player" : "players"} configured`;
}

function getAvailableActionCount(playerCount = playersElement.children.length) {
  const count = Math.min(playerCount, actions.length);
  return hardMode ? Math.max(1, count - 1) : count;
}

function updateActionCountPreview(playerCount = playersElement.children.length) {
  const count = getAvailableActionCount(playerCount);
  document.querySelector("#action-count-preview").textContent =
    `${count} ${count === 1 ? "action" : "actions"} available`;
}

function chooseAvailableActionsForParty(partySize) {
  const chosen = shuffle(actions).slice(0, getAvailableActionCount(partySize));
  selectedActions = new Set(chosen.map((action) => action.name));
}

function makeDeck() {
  return shuffle([
    ...Array.from({ length: 5 }, () => createCard("path")),
    ...Array.from({ length: 5 }, () => createCard("deadEnd")),
    ...Array.from({ length: 2 }, () => createCard("monster")),
    ...Array.from({ length: 3 }, () => createCard("trap"))
  ]);
}

function ensureDeck() {
  if (game.deck.length > 0 || game.discard.length === 0) return;
  game.deck = shuffle(game.discard);
  game.discard = [];
  game.knownTopCard = null;
  logEvent("The deck ran out. The discard pile was shuffled to make a new deck.");
}

function drawCard() {
  ensureDeck();
  if (game.deck.length === 0) return null;
  game.knownTopCard = null;
  return game.deck.shift();
}

function fillRiver() {
  while (game.river.length < 3) {
    const card = drawCard();
    if (!card) break;
    const occupiedSlots = new Set(game.river.map((riverCard) => riverCard.slot));
    let slot = 0;
    while (occupiedSlots.has(slot)) slot += 1;
    game.river.push({ ...card, faceUp: false, slot });
  }
}

async function createOnlineRoom() {
  clearRoomSubscriptions();
  onlineMembers = {};
  onlineRequests = {};
  handledCommands = new Set();
  const user = await getSignedInUser();
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const roomId = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  onlineSession = { role: "host", roomId, uid: user.uid };

  await set(ref(database, `rooms/${roomId}/hostUid`), user.uid);
  await set(ref(database, `rooms/${roomId}/public`), { status: "setting-up" });
  return onlineSession;
}

function showInviteLink(roomId) {
  const inviteUrl = new URL(window.location.href);
  inviteUrl.searchParams.set("room", roomId);
  document.querySelector("#invite-link").value = inviteUrl.href;
  document.querySelector("#invite-panel").hidden = false;
  window.history.replaceState(null, "", inviteUrl.href);
}

async function startMaze(event) {
  event.preventDefault();
  const wantsOnline = event.submitter?.dataset.mode === "online";
  document.querySelector("#local-party-details").open = !wantsOnline;
  const dcInput = document.querySelector("#maze-dc");
  const pathGoalInput = document.querySelector("#victory-paths");
  const partySizeInput = document.querySelector("#online-party-size");
  if (wantsOnline) {
    if (![dcInput, pathGoalInput].every((input) => input.reportValidity())) return;
    if (!partySizeInput.value) {
      partySizeInput.setCustomValidity("Set how many players are expected.");
      partySizeInput.reportValidity();
      partySizeInput.setCustomValidity("");
      return;
    }
    if (!partySizeInput.reportValidity()) return;
  } else if (![dcInput, pathGoalInput, ...playersElement.querySelectorAll("input")]
    .every((input) => input.reportValidity())) {
    return;
  }

  let players = [];
  if (!wantsOnline) {
    players = [...playersElement.querySelectorAll(".player-row")].map((row) => ({
      name: row.querySelector('[name="player-name"]').value.trim(),
      initiative: Number(row.querySelector('[name="initiative"]').value),
      modifiers: Object.fromEntries(abilityFields.map(([key]) => [
        key,
        Number(row.querySelector(`[name="${key}"]`).value)
      ])),
      sleepTurns: 0
    })).sort((a, b) => b.initiative - a.initiative);

    if (players.some((player) => !player.name)) {
      const emptyName = [...playersElement.querySelectorAll('[name="player-name"]')]
        .find((input) => !input.value.trim());
      emptyName?.setCustomValidity("Enter a character name for every party member.");
      emptyName?.reportValidity();
      emptyName?.setCustomValidity("");
      return;
    }
    if (players.length < 2) {
      playersElement.querySelector('[name="player-name"]').setCustomValidity("Add at least two players to start the maze.");
      playersElement.querySelector('[name="player-name"]').reportValidity();
      playersElement.querySelector('[name="player-name"]').setCustomValidity("");
      return;
    }
    const distinctNames = new Set(players.map((player) => player.name.toLocaleLowerCase()));
    if (distinctNames.size !== players.length) {
      const duplicate = [...playersElement.querySelectorAll('[name="player-name"]')]
        .find((input, index, inputs) => inputs.findIndex(
          (candidate) => candidate.value.trim().toLocaleLowerCase() === input.value.trim().toLocaleLowerCase()
        ) !== index);
      duplicate?.setCustomValidity("Character names must be unique for online turn controls.");
      duplicate?.reportValidity();
      duplicate?.setCustomValidity("");
      return;
    }
  }

  if (wantsOnline) {
    showOnlineStatus("Connecting to Firebase and creating a private invite link...");
    try {
      await createOnlineRoom();
    } catch (error) {
      onlineSession = null;
      showOnlineStatus(`Could not create the online room: ${describeFirebaseError(error)}`, true);
      return;
    }
  } else {
    clearRoomSubscriptions();
    onlineSession = null;
    onlineMembers = {};
    document.querySelector("#invite-panel").hidden = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    window.history.replaceState(null, "", url.href);
  }

  const dc = Number(dcInput.value);
  const pathGoal = Number(pathGoalInput.value);
  const partySize = wantsOnline ? Number(partySizeInput.value) : players.length;
  chooseAvailableActionsForParty(partySize);
  nextCardId = 1;
  game = {
    dc,
    pathGoal,
    partySize,
    players,
    round: wantsOnline ? 0 : 1,
    playerIndex: 0,
    deck: wantsOnline ? [] : makeDeck(),
    discard: [],
    river: [],
    knownTopCard: null,
    rightPaths: 0,
    monsterProgress: 0,
    usedActions: new Set(),
    phase: wantsOnline ? "lobby" : "action",
    turnActionUsed: false,
    actionResult: null,
    pendingTrap: null,
    pendingCards: [],
    selectedRiverIds: new Set(),
    carefulRiverIds: new Set(),
    pendingDeadEnds: 0,
    combatCard: null,
    finished: false,
    log: []
  };

  if (isOnlineHost()) {
    try {
      await set(
        ref(database, `rooms/${onlineSession.roomId}/public`),
        getPublicGameState()
      );
    } catch (error) {
      onlineSession = null;
      showOnlineStatus(`Could not open the online lobby: ${describeFirebaseError(error)}`, true);
      return;
    }
  }

  document.querySelector(".setup-panel").hidden = true;
  gamePanel.hidden = false;
  if (isOnlineHost()) {
    showInviteLink(onlineSession.roomId);
    subscribeToRoomMembers();
    subscribeToRoomRequests();
    subscribeToRoomCommands();
    showOnlineStatus("Online room created. Share the invite link with your players.");
  } else {
    document.querySelector("#invite-panel").hidden = true;
  }
  if (!wantsOnline) {
    fillRiver();
    logEvent(`The maze begins. ${currentPlayer().name} has the first turn.`);
  }
  renderGame();
  gamePanel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function currentPlayer() {
  return game.players[game.playerIndex];
}

function availableActionsExhausted() {
  return [...selectedActions].every((name) => game.usedActions.has(name));
}

function logEvent(message) {
  if (!game) return;
  game.log.unshift(`Round ${game.round}: ${message}`);
  if (game.log.length > 50) game.log.length = 50;
}

function getPublicGameState() {
  return {
    status: game.phase === "lobby" ? "lobby" : "playing",
    dc: game.dc,
    pathGoal: game.pathGoal,
    partySize: game.partySize,
    players: game.players.map((player) => ({
      name: player.name,
      initiative: player.initiative,
      modifiers: player.modifiers,
      sleepTurns: player.sleepTurns
    })),
    round: game.round,
    playerIndex: game.playerIndex,
    river: game.river.map((card) => ({
      id: card.id,
      type: card.faceUp ? card.type : null,
      faceUp: card.faceUp,
      slot: card.slot
    })),
    deckCount: game.deck.length,
    discardCount: game.discard.length,
    knownTopCard: game.knownTopCard,
    rightPaths: game.rightPaths,
    monsterProgress: game.monsterProgress,
    usedActions: [...game.usedActions],
    selectedActions: [...selectedActions],
    phase: game.phase,
    turnActionUsed: game.turnActionUsed,
    actionResult: game.actionResult,
    pendingTrap: game.pendingTrap,
    pendingCards: game.pendingCards,
    selectedRiverIds: [...game.selectedRiverIds],
    carefulRiverIds: [...game.carefulRiverIds],
    pendingDeadEnds: game.pendingDeadEnds,
    finished: game.finished,
    finishMessage: game.finishMessage ?? "",
    log: game.log
  };
}

function publishPublicGameState() {
  if (!isOnlineHost() || !game) return;
  const roomId = onlineSession.roomId;
  const state = getPublicGameState();
  publicWriteQueue = publicWriteQueue
    .then(() => set(ref(database, `rooms/${roomId}/public`), state))
    .catch((error) => {
      showOnlineStatus(`Could not sync game state: ${describeFirebaseError(error)}`, true);
    });
}

function receivePublicGameState(snapshot) {
  const state = snapshot.val();
  if (!state || state.status === "setting-up" || isOnlineHost()) return;

  selectedActions = new Set(state.selectedActions ?? []);
  const hasPreviousGameState = game !== null;
  const previousLog = game?.log ?? [];
  const previousRightPaths = game?.rightPaths;
  const wasFinished = game?.finished ?? false;
  game = {
    ...state,
    isRemoteView: true,
    deck: [],
    discard: [],
    deckCount: state.deckCount ?? 0,
    discardCount: state.discardCount ?? 0,
    river: (state.river ?? []).map((card, index) => ({
      ...card,
      slot: Number.isInteger(card.slot) ? card.slot : index
    })),
    usedActions: new Set(state.usedActions ?? []),
    selectedRiverIds: new Set(state.selectedRiverIds ?? []),
    carefulRiverIds: new Set(state.carefulRiverIds ?? []),
    pendingCards: state.pendingCards ?? [],
    log: state.log ?? []
  };
  const newReveal = hasPreviousGameState ? getNewReveal(game.log, previousLog) : null;
  if (previousRightPaths !== undefined
      && game.rightPaths > previousRightPaths
      && newReveal?.type === "path") {
    celebrateRightPath(newReveal.playerName);
  }
  const winningPath = newReveal?.type === "path" && game.finished;
  if (newReveal && !winningPath) showCardPopup(newReveal.type);
  if (!wasFinished && game.finished) showCardPopup("win");
  document.querySelector(".setup-panel").hidden = true;
  document.querySelector("#join-panel").hidden = true;
  gamePanel.hidden = false;
  renderGame();
}

function subscribeToRoomMembers() {
  const roomId = onlineSession.roomId;
  roomUnsubscribers.push(onValue(ref(database, `rooms/${roomId}/members`), (snapshot) => {
    onlineMembers = snapshot.val() ?? {};
    const names = Object.values(onlineMembers).map((member) => member.name);
    if (names.length > 0) {
      showOnlineStatus(`Online players joined: ${names.join(", ")}`);
    } else {
      showOnlineStatus("Online room created. Share the invite link with your players.");
    }
  }, (error) => {
    showOnlineStatus(`Could not load online players: ${describeFirebaseError(error)}`, true);
  }));
}

function subscribeToRoomRequests() {
  const roomId = onlineSession.roomId;
  roomUnsubscribers.push(onValue(ref(database, `rooms/${roomId}/requests`), (snapshot) => {
    onlineRequests = snapshot.val() ?? {};
    renderPendingJoins();
  }, (error) => {
    showOnlineStatus(`Could not load join requests: ${describeFirebaseError(error)}`, true);
  }));
}

function renderPendingJoins() {
  const pending = document.querySelector("#pending-joins");
  pending.replaceChildren();
  const requests = Object.entries(onlineRequests)
    .filter(([uid]) => !onlineMembers[uid]);
  if (requests.length === 0) return;

  const heading = document.createElement("h3");
  heading.textContent = "Join requests";
  pending.append(heading);
  for (const [uid, request] of requests) {
    const row = document.createElement("div");
    row.className = "pending-join";
    const details = document.createElement("span");
    const modifiers = abilityFields.map(([key, label]) =>
      `${label} ${request.modifiers?.[key] >= 0 ? "+" : ""}${request.modifiers?.[key]}`
    ).join(" · ");
    details.textContent = `${request.name} · Initiative ${request.initiative} · ${modifiers}`;
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "button button-secondary button-small";
    approve.textContent = "Approve";
    approve.disabled = game.phase !== "lobby" || game.players.length >= game.partySize
      || !makePlayerFromJoinRequest(request);
    approve.addEventListener("click", () => {
      approve.disabled = true;
      approvalQueue = approvalQueue.then(() => approveJoinRequest(uid, request))
        .catch((error) => {
          showOnlineStatus(`Could not approve ${request.name}: ${describeFirebaseError(error)}`, true);
        });
    });
    row.append(details, approve);
    pending.append(row);
  }
}

function makePlayerFromJoinRequest(request) {
  const name = typeof request?.name === "string" ? request.name.trim() : "";
  const modifiers = request?.modifiers;
  if (!name || name.length > 40 || !Number.isInteger(request.initiative)
      || request.initiative < -50 || request.initiative > 100) return null;
  if (!modifiers || abilityFields.some(([key]) =>
    !Number.isInteger(modifiers[key]) || modifiers[key] < -10 || modifiers[key] > 20
  )) return null;
  return {
    name,
    initiative: request.initiative,
    modifiers: Object.fromEntries(abilityFields.map(([key]) => [key, modifiers[key]])),
    sleepTurns: 0
  };
}

async function approveJoinRequest(uid, request) {
  const name = typeof request?.name === "string" ? request.name.trim() : "";
  const player = makePlayerFromJoinRequest(request);
  if (!player) {
    showOnlineStatus(`Cannot approve this request: ${name || "player"} details are invalid.`, true);
    return;
  }
  if (game.phase !== "lobby" || game.players.length >= game.partySize) {
    showOnlineStatus("The party is already full or the maze has started.", true);
    return;
  }
  const alreadyJoined = Object.values(onlineMembers).some(
    (member) => member.name.toLocaleLowerCase() === name.toLocaleLowerCase()
  );
  const duplicateRequest = game.players.some(
    (member) => member.name.toLocaleLowerCase() === name.toLocaleLowerCase()
  );
  if (duplicateRequest || alreadyJoined) {
    showOnlineStatus(
      `${name} is already connected to this room.`,
      true
    );
    return;
  }

  try {
    await set(ref(database, `rooms/${onlineSession.roomId}/members/${uid}`), { name });
    try {
      await remove(ref(database, `rooms/${onlineSession.roomId}/requests/${uid}`));
    } catch (error) {
      await remove(ref(database, `rooms/${onlineSession.roomId}/members/${uid}`));
      throw error;
    }
    onlineMembers[uid] = { name };
    game.players.push(player);
    if (game.players.length === game.partySize) {
      startOnlineGame();
    } else {
      renderGame();
    }
    showOnlineStatus(`${name} was approved.`);
  } catch (error) {
    showOnlineStatus(`Could not approve ${name}: ${describeFirebaseError(error)}`, true);
  }
}

function startOnlineGame() {
  game.players.sort((a, b) => b.initiative - a.initiative);
  game.round = 1;
  game.playerIndex = 0;
  game.deck = makeDeck();
  game.discard = [];
  game.river = [];
  game.knownTopCard = null;
  game.rightPaths = 0;
  game.monsterProgress = 0;
  game.usedActions = new Set();
  game.phase = "action";
  game.turnActionUsed = false;
  game.actionResult = null;
  game.pendingTrap = null;
  game.pendingCards = [];
  game.selectedRiverIds = new Set();
  game.carefulRiverIds = new Set();
  game.pendingDeadEnds = 0;
  game.combatCard = null;
  game.finished = false;
  game.log = [];
  fillRiver();
  logEvent(`The maze begins. ${currentPlayer().name} has the first turn.`);
  renderGame();
}

function subscribeToRoomCommands() {
  const roomId = onlineSession.roomId;
  roomUnsubscribers.push(onValue(ref(database, `rooms/${roomId}/commands`), (snapshot) => {
    snapshot.forEach((userSnapshot) => {
      userSnapshot.forEach((commandSnapshot) => {
        const commandId = `${userSnapshot.key}/${commandSnapshot.key}`;
        if (handledCommands.has(commandId)) return;
        handledCommands.add(commandId);
        commandQueue = commandQueue
          .then(() => onlineSession?.roomId === roomId
            ? processRoomCommand(userSnapshot.key, commandSnapshot.val())
            : undefined)
          .then(() => remove(ref(database, `rooms/${roomId}/commands/${commandId}`)))
          .catch((error) => {
            showOnlineStatus(`Could not process a player action: ${describeFirebaseError(error)}`, true);
          });
      });
    });
  }, (error) => {
    showOnlineStatus(`Could not listen for player actions: ${describeFirebaseError(error)}`, true);
  }));
}

async function processRoomCommand(uid, command) {
  if (!game || !command) return;
  const member = onlineMembers[uid];
  const playerIndex = game.players.findIndex(
    (player) => player.name.toLocaleLowerCase() === member?.name?.toLocaleLowerCase()
  );
  if (playerIndex < 0 || playerIndex !== game.playerIndex) {
    logEvent(`${member?.name ?? "A player"} sent an action outside their turn; it was ignored.`);
    renderGame();
    return;
  }

  switch (command.type) {
    case "action": {
      const action = actions.find((candidate) => candidate.name === command.name);
      if (action) attemptAction(action);
      break;
    }
    case "skip":
      skipAction();
      break;
    case "river": {
      const card = game.river.find((candidate) => candidate.id === command.cardId);
      if (card) handleRiverSelection(card);
      break;
    }
    case "careful-confirm":
      revealCarefulCards();
      break;
    case "elementary": {
      const card = game.pendingCards.find((candidate) => candidate.id === command.cardId);
      if (card) chooseElementaryBottom(card.id);
      break;
    }
    case "disarm":
      rollDisarmCheck(command.ability);
      break;
    case "leave-trap":
      leaveTrapUndisarmed();
      break;
    case "poison-saves":
      rollPoisonSaves();
      break;
    case "wake":
      wakePlayer(command.name);
      break;
    default:
      logEvent(`${member.name} sent an unknown action; it was ignored.`);
      renderGame();
  }
}

async function sendPlayerCommand(command) {
  if (!isOnlineGuest() || !onlineSession.uid) return;
  const { roomId, uid } = onlineSession;
  try {
    await push(ref(database, `rooms/${roomId}/commands/${uid}`), command);
    showOnlineStatus("Action sent to the DM's game. Waiting for the board to update.");
  } catch (error) {
    showOnlineStatus(`Could not send your action: ${describeFirebaseError(error)}`, true);
  }
}

async function joinOnlineRoom(event) {
  event.preventDefault();
  const roomId = new URLSearchParams(window.location.search).get("room");
  const name = document.querySelector("#join-name").value.trim();
  const form = document.querySelector("#join-form");
  if (!form.reportValidity()) return;
  const initiative = Number(document.querySelector("#join-initiative").value);
  const modifiers = Object.fromEntries(abilityFields.map(([key]) => [
    key,
    Number(form.querySelector(`[name="join-${key}"]`).value)
  ]));
  if (!roomId || !/^[a-f0-9]{36}$/.test(roomId) || !name || name.length > 40
      || !Number.isInteger(initiative)
      || abilityFields.some(([key]) => !Number.isInteger(modifiers[key]))) {
    showOnlineStatus("This invite link or character details are invalid.", true);
    return;
  }

  showOnlineStatus("Connecting to the game...");
  try {
    const user = await getSignedInUser();
    const memberRef = ref(database, `rooms/${roomId}/members/${user.uid}`);
    const existing = (await get(memberRef)).val();
    if (existing && existing.name !== name) {
      showOnlineStatus(`This browser is already joined as ${existing.name}.`, true);
      return;
    }
    if (existing) {
      beginGuestSession(roomId, user.uid, name);
      return;
    }

    const requestRef = ref(database, `rooms/${roomId}/requests/${user.uid}`);
    await set(requestRef, { name, modifiers, initiative });
    onlineSession = { role: "pending", roomId, uid: user.uid, name };
    showPlayerIdentity(name);
    showOnlineStatus("Join request sent. Waiting for the DM to approve you...");
    roomUnsubscribers.push(onValue(memberRef, (snapshot) => {
      const membership = snapshot.val();
      if (membership?.name === name) beginGuestSession(roomId, user.uid, name);
    }, (error) => {
      showOnlineStatus(`Could not check room approval: ${describeFirebaseError(error)}`, true);
    }));
  } catch (error) {
    showOnlineStatus(`Could not join the room: ${describeFirebaseError(error)}`, true);
  }
}

function beginGuestSession(roomId, uid, name) {
  if (isOnlineGuest() && onlineSession.roomId === roomId) return;
  clearRoomSubscriptions();
  onlineSession = { role: "guest", roomId, uid, name };
  showPlayerIdentity(name);
  showOnlineStatus(`Joined as ${name}. Waiting for the game board...`);
  roomUnsubscribers.push(onValue(ref(database, `rooms/${roomId}/public`), receivePublicGameState, (error) => {
    showOnlineStatus(`Could not load the game: ${describeFirebaseError(error)}`, true);
  }));
}

function renderSummary() {
  const summary = document.querySelector("#game-summary");
  summary.replaceChildren();
  const chips = [
    `Labyrinth DC: ${game.dc}`,
    game.phase === "lobby"
      ? `Players: ${game.players.length}/${game.partySize}`
      : `Party: ${game.players.length}`,
    `Right paths: ${game.rightPaths}/${game.pathGoal}`,
    `Monster threat: ${game.monsterProgress}/2`,
    ...(game.phase === "lobby" ? [] : [`Round: ${game.round}`])
  ];
  for (const text of chips) {
    const chip = document.createElement("span");
    chip.className = "summary-chip";
    chip.textContent = text;
    summary.append(chip);
  }
}

function renderTurn() {
  const heading = document.querySelector("#turn-heading");
  const instructions = document.querySelector("#phase-instructions");
  const actionResult = document.querySelector("#action-result");
  const tools = document.querySelector("#phase-tools");
  const turnPanel = document.querySelector(".turn-panel");
  tools.replaceChildren();
  const isPlayerTurn = game.phase !== "lobby"
    && (isOnlineGuest() ? isGuestTurn() : !isOnlineHost());
  turnPanel.classList.toggle("player-turn", isPlayerTurn);
  turnPanel.classList.toggle("action-success", game.actionResult?.success === true);
  turnPanel.classList.toggle("action-failure", game.actionResult?.success === false);
  actionResult.hidden = !game.actionResult;
  actionResult.classList.toggle("success", game.actionResult?.success === true);
  actionResult.classList.toggle("failure", game.actionResult?.success === false);
  actionResult.textContent = game.actionResult
    ? `Action ${game.actionResult.success ? "passed" : "failed"}: ${game.actionResult.actionName} (${game.actionResult.total} vs DC ${game.actionResult.dc}).`
    : "";

  if (game.finished) {
    heading.textContent = "Maze complete";
    instructions.textContent = game.finishMessage;
    return;
  }

  if (game.phase === "lobby") {
    heading.textContent = "Waiting for the party";
    document.querySelector("#round-indicator").textContent =
      `${game.players.length} of ${game.partySize} players approved`;
    instructions.textContent = isOnlineHost()
      ? "Approve players from the invite panel. The maze will begin when the party is complete."
      : `The DM is assembling the party. Waiting for ${game.partySize - game.players.length} more player(s).`;
    return;
  }

  heading.textContent = `${currentPlayer().name} · ${phaseTitle()}`;
  document.querySelector("#round-indicator").textContent =
    `Round ${game.round} · Turn ${game.playerIndex + 1} of ${game.players.length}`;
  if (!isGuestTurn()) {
    instructions.textContent = `Waiting for ${currentPlayer().name} to take their turn.`;
    return;
  }

  switch (game.phase) {
    case "action":
      instructions.textContent = game.turnActionUsed
        ? "Your action is resolved. Choose a card at The Crossroads to reveal and resolve."
        : "Optionally click an available action to roll. You may also skip your action and choose a card at The Crossroads.";
      if (!game.turnActionUsed) {
        addToolButton(tools, "Skip action and choose a card", "button-secondary",
          () => isOnlineGuest() ? sendPlayerCommand({ type: "skip" }) : skipAction());
      }
      renderWakeOptions(tools);
      break;
    case "choose":
      instructions.textContent = "Choose one card at The Crossroads. Its effect will resolve, then the other non-Dead End cards are discarded.";
      break;
    case "scout":
      instructions.textContent = game.knownTopCard
        ? `Scout Ahead: the next card in the deck is ${cardInfo[game.knownTopCard].name}. It stays on top. Choose one card at The Crossroads to reveal.`
        : "Scout Ahead: there is no deck card to preview. Choose one card at The Crossroads to reveal.";
      break;
    case "elementary":
      instructions.textContent = `It's Elementary!: choose one of these ${game.pendingCards.length} cards to put on the bottom of the deck. The others will be shuffled onto the top.`;
      renderElementaryChoices(tools);
      break;
    case "carefulReveal":
      instructions.textContent = `Careful Consideration: select 2 cards at The Crossroads to reveal (${game.selectedRiverIds.size}/2 selected). Then choose from those revealed cards.`;
      addToolButton(tools, "Reveal selected cards", "button-primary",
        () => isOnlineGuest() ? sendPlayerCommand({ type: "careful-confirm" }) : revealCarefulCards(),
        game.selectedRiverIds.size !== 2);
      break;
    case "carefulChoose":
      instructions.textContent = "Choose one of the two revealed cards to resolve.";
      break;
    case "trap":
      instructions.textContent = `${game.pendingTrap.name} · Disarm DC ${game.pendingTrap.dc}. ${game.pendingTrap.effect}`;
      renderTrapOptions(tools);
      break;
    case "trapSelect":
      if (isOnlineGuest()) {
        instructions.textContent = "The DM is choosing how to resolve this trap.";
      } else {
        instructions.textContent = "The DM can roll the sample Enchanted Forest trap table or choose a trap.";
        addToolButton(tools, "Roll trap table (d6)", "button-primary", () => selectTrapFromRoll(randomInt(1, 6)));
        for (const [key, trap] of Object.entries(trapInfo)) {
          addToolButton(tools, `Choose ${trap.name}`, "button-secondary", () => selectTrap(key));
        }
      }
      break;
    case "poisonSaves":
      instructions.textContent = "The poison dart hit. Each party member makes a DEX save; this rolls for everyone and reports damage to apply in D&D.";
      addToolButton(tools, "Roll party DEX saves", "button-primary",
        () => isOnlineGuest() ? sendPlayerCommand({ type: "poison-saves" }) : rollPoisonSaves());
      break;
    case "combat":
      instructions.textContent = isOnlineGuest()
        ? "Resolve combat in D&D. The DM will continue the maze when combat ends."
        : "Resolve combat in D&D. When it ends, record whether the monster was defeated; either way, the maze continues.";
      if (isOnlineHost() || !onlineSession) {
        addToolButton(tools, "Monster defeated — continue maze", "button-primary", () => finishCombat(true));
        addToolButton(tools, "Monster survived — continue maze", "button-secondary", () => finishCombat(false));
      }
      break;
    case "finished":
      instructions.textContent = game.finishMessage;
      break;
    default:
      instructions.textContent = "";
  }
}

function phaseTitle() {
  return ({
    action: "Action Phase",
    choose: "Choose a Path",
    scout: "Scout Ahead",
    elementary: "It's Elementary!",
    carefulReveal: "Careful Consideration",
    carefulChoose: "Choose a Revealed Card",
    trap: "Trap",
    trapSelect: "Trap Table",
    poisonSaves: "Poison Saves",
    combat: "Combat",
    finished: "Complete"
  })[game.phase] ?? "Turn";
}

function addToolButton(parent, text, className, onClick, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button ${className}`;
  button.textContent = text;
  button.disabled = disabled;
  button.addEventListener("click", onClick);
  parent.append(button);
  return button;
}

function renderWakeOptions(parent) {
  const sleeping = game.players.filter((player) => player.sleepTurns > 0);
  if (sleeping.length === 0 || game.turnActionUsed) return;
  for (const player of sleeping) {
    addToolButton(parent, `Use this turn to wake ${player.name}`, "button-secondary", () => {
      if (isOnlineGuest()) {
        void sendPlayerCommand({ type: "wake", name: player.name });
        return;
      }
      wakePlayer(player.name);
    });
  }
}

function wakePlayer(name) {
  const player = game.players.find((candidate) => candidate.name === name);
  if (!player || player.sleepTurns <= 0) return;
  player.sleepTurns = 0;
  logEvent(`${currentPlayer().name} uses their turn to wake ${player.name}.`);
  cleanupRiver();
  finishTurn();
}

function renderElementaryChoices(parent) {
  const choices = document.createElement("div");
  choices.className = "subphase-options";
  for (const card of game.pendingCards) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary";
    button.textContent = cardInfo[card.type].name;
    button.addEventListener("click", () => isOnlineGuest()
      ? sendPlayerCommand({ type: "elementary", cardId: card.id })
      : chooseElementaryBottom(card.id));
    choices.append(button);
  }
  parent.append(choices);
}

function renderTrapOptions(parent) {
  if (isOnlineGuest()) {
    parent.textContent = "Choose an ability and roll to disarm the trap.";
  }
  const abilitySelect = document.createElement("select");
  abilitySelect.className = "ability-select";
  abilitySelect.setAttribute("aria-label", "Ability modifier for disarm check");
  for (const [key, label] of abilityFields) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = `${label} (${currentPlayer().modifiers[key] >= 0 ? "+" : ""}${currentPlayer().modifiers[key]})`;
    abilitySelect.append(option);
  }
  parent.append(abilitySelect);
  addToolButton(parent, "Roll disarm check", "button-primary",
    () => isOnlineGuest()
      ? sendPlayerCommand({ type: "disarm", ability: abilitySelect.value })
      : rollDisarmCheck(abilitySelect.value));
  addToolButton(parent, "Do not disarm", "button-secondary",
    () => isOnlineGuest()
      ? sendPlayerCommand({ type: "leave-trap" })
      : leaveTrapUndisarmed());
}

function rollDisarmCheck(ability) {
  if (!abilityFields.some(([key]) => key === ability)) return;
  const modifier = currentPlayer().modifiers[ability];
  const roll = randomInt(1, 20);
  const total = roll + modifier;
  logEvent(`${currentPlayer().name} rolls ${roll}${modifier >= 0 ? "+" : ""}${modifier} = ${total} to disarm ${game.pendingTrap.name} (DC ${game.pendingTrap.dc}).`);
  if (total >= game.pendingTrap.dc) {
    logEvent(`${currentPlayer().name} disarms the trap.`);
    completeTrap();
  } else {
    logEvent(`${currentPlayer().name} fails to disarm the trap.`);
    applyTrapFailure();
  }
}

function leaveTrapUndisarmed() {
  logEvent(`${currentPlayer().name} leaves ${game.pendingTrap.name} undisarmed.`);
  applyTrapFailure();
}

function renderDeck() {
  const deckCount = game.deckCount ?? game.deck.length;
  const discardCount = game.discardCount ?? game.discard.length;
  document.querySelector("#deck-count").textContent =
    `${deckCount} deck · ${discardCount} discard`;
  const preview = document.querySelector("#deck-preview");
  preview.replaceChildren();
  const summary = document.createElement("span");
  summary.textContent = "The deck is shuffled; face-down cards are hidden.";
  preview.append(summary);
  if (game.knownTopCard) {
    const peek = document.createElement("div");
    peek.className = "deck-peek";
    peek.textContent = `Scout preview — next: ${cardInfo[game.knownTopCard].name} (still on top)`;
    preview.append(peek);
  }
}

function renderRiver() {
  const river = document.querySelector("#river-cards");
  river.replaceChildren();
  document.querySelector("#river-count").textContent = `${game.river.length}/3 cards`;
  if (game.river.length === 0) {
    const empty = document.createElement("p");
    empty.className = "card-description";
    empty.textContent = "The Crossroads are empty.";
    river.append(empty);
    return;
  }

  for (const card of [...game.river].sort((a, b) => a.slot - b.slot)) {
    const button = document.createElement("button");
    button.type = "button";
    button.style.gridColumn = String(card.slot + 1);
    button.className = `river-card${card.faceUp ? " face-up" : " face-down"}${card.type === "deadEnd" && card.faceUp ? " dead-end" : ""}`;
    const canPick = canSelectRiverCard(card);
    button.disabled = !canPick;
    if (game.phase === "carefulReveal" && game.selectedRiverIds.has(card.id)) {
      button.classList.add("selected");
    }

    const name = document.createElement("strong");
    const type = document.createElement("span");
    type.className = "card-type";
    const description = document.createElement("span");
    description.className = "card-description";
    if (card.faceUp) {
      name.textContent = cardInfo[card.type].name;
      type.textContent = card.type === "deadEnd" ? "Persistent dead end" : "Revealed";
      description.textContent = cardInfo[card.type].description;
    } else {
      button.setAttribute("aria-label", "Face-down card at The Crossroads. Select to reveal.");
      const cardBack = document.createElement("img");
      cardBack.className = "card-back-image";
      cardBack.src = new URL("./assets/labyrinth-card-back.jpg", import.meta.url).href;
      cardBack.alt = "";
      cardBack.draggable = false;
      button.append(cardBack);
    }
    if (card.faceUp) {
      const copy = document.createElement("span");
      copy.className = "card-face-copy";
      copy.append(type, name, description);
      button.append(copy);
    }
    button.addEventListener("click", () => handleRiverSelection(card));
    river.append(button);
  }
}

function canSelectRiverCard(card) {
  if (!isGuestTurn()) return false;
  if (game.finished || game.phase === "combat" || game.phase === "poisonSaves" || game.phase === "trap") return false;
  if (game.phase === "scout") return true;
  if (game.phase === "carefulReveal") return !game.selectedRiverIds.has(card.id);
  if (game.phase === "carefulChoose") return game.carefulRiverIds.has(card.id);
  if (game.phase !== "choose") return false;
  return true;
}

function handleRiverSelection(card) {
  if (isOnlineGuest()) {
    void sendPlayerCommand({ type: "river", cardId: card.id });
    return;
  }
  if (game.phase === "scout") {
    card.faceUp = true;
    logEvent(`${currentPlayer().name} scouts and reveals a ${cardInfo[card.type].name} at The Crossroads.`);
    game.phase = "choose";
    renderGame();
    return;
  }
  if (game.phase === "carefulReveal") {
    game.selectedRiverIds.add(card.id);
    renderGame();
    return;
  }
  if (game.phase === "carefulChoose") {
    resolveRiverCard(card);
    return;
  }
  if (game.phase === "choose") {
    resolveRiverCard(card);
  }
}

function renderActions() {
  const list = document.querySelector("#action-list");
  list.replaceChildren(...actions.map((action) => {
    const isAvailable = selectedActions.has(action.name);
    const isUsed = game?.usedActions.has(action.name) ?? false;
    const card = document.createElement("article");
    card.className = `action-card${isAvailable ? "" : " unavailable"}${isUsed ? " used" : ""}`;
    const title = document.createElement("strong");
    title.textContent = action.name;
    const description = document.createElement("p");
    description.textContent = action.description;
    const status = document.createElement("span");
    status.className = "action-status";
    status.textContent = !isAvailable ? "Unavailable this maze"
      : isUsed ? "Used — waiting for remaining actions"
        : "Available";
    card.append(title, description, status);

    if (game && !game.finished) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button button-secondary";
      button.textContent = `Roll ${action.ability.toUpperCase()} check`;
      const actionPhase = game.phase === "action" && !game.turnActionUsed;
      button.disabled = !isAvailable || isUsed || !actionPhase || !isGuestTurn();
      button.addEventListener("click", () => isOnlineGuest()
        ? sendPlayerCommand({ type: "action", name: action.name })
        : attemptAction(action));
      card.append(button);
    }
    list.append(card);
    return card;
  }));
}

function renderLog() {
  const log = document.querySelector("#event-log");
  log.replaceChildren(...game.log.map((entry) => {
    const item = document.createElement("li");
    item.textContent = entry;
    return item;
  }));
}

function renderGame() {
  if (!game) return;
  if (isOnlineHost()) publishPublicGameState();
  if (isOnlineHost()) renderPendingJoins();
  gamePanel.classList.toggle("lobby-mode", game.phase === "lobby");
  document.querySelector("#new-maze").hidden = isOnlineGuest();
  renderSummary();
  renderTurn();
  renderDeck();
  renderRiver();
  renderActions();
  renderLog();
}

function attemptAction(action) {
  if (game.phase !== "action" || game.turnActionUsed || game.usedActions.has(action.name)) return;
  if (isOnlineGuest()) {
    void sendPlayerCommand({ type: "action", name: action.name });
    return;
  }
  game.usedActions.add(action.name);
  game.turnActionUsed = true;
  const player = currentPlayer();
  const roll = randomInt(1, 20);
  const modifier = player.modifiers[action.ability];
  const total = roll + modifier;
  const success = total >= game.dc;
  game.actionResult = {
    actionName: action.name,
    success,
    total,
    dc: game.dc
  };
  logEvent(`${player.name} rolls ${roll}${modifier >= 0 ? "+" : ""}${modifier} = ${total} for ${action.name} against DC ${game.dc}: ${success ? "success" : "failure"}. The action is now used.`);
  if (!success) {
    game.phase = "choose";
    renderGame();
    return;
  }

  switch (action.name) {
    case "Forge A Path (STR)":
      game.discard.push(createCard("path"), createCard("path"));
      logEvent("Two Right Path cards are added to the discard pile.");
      game.phase = "choose";
      break;
    case "Scout Ahead (DEX)":
      ensureDeck();
      game.knownTopCard = game.deck[0]?.type ?? null;
      game.phase = "scout";
      break;
    case "It's Elementary! (INT)":
      game.pendingCards = Array.from({ length: 3 }, () => drawCard()).filter(Boolean);
      if (game.pendingCards.length === 0) {
        logEvent("There are no cards available to draw.");
        game.phase = "choose";
      } else {
        if (game.pendingCards.length < 3) {
          logEvent(`Only ${game.pendingCards.length} card(s) were available to draw.`);
        }
        game.phase = "elementary";
      }
      break;
    case "Careful Consideration (WIS)":
      game.selectedRiverIds.clear();
      game.phase = "carefulReveal";
      break;
    case "Boost Moral (CHA)":
      boostMorale();
      game.phase = "choose";
      break;
    default:
      game.phase = "choose";
  }
  renderGame();
}

function skipAction() {
  if (game.phase !== "action" || game.turnActionUsed) return;
  game.phase = "choose";
  renderGame();
}

function chooseElementaryBottom(cardId) {
  const bottomCard = game.pendingCards.find((card) => card.id === cardId);
  if (!bottomCard) return;
  const remaining = game.pendingCards.filter((card) => card.id !== cardId);
  game.deck.push(bottomCard);
  game.deck = [...shuffle(remaining), ...game.deck];
  game.knownTopCard = null;
  game.pendingCards = [];
  logEvent(`${currentPlayer().name} puts a ${cardInfo[bottomCard.type].name} on the bottom and shuffles the other cards onto the top of the deck.`);
  game.phase = "choose";
  renderGame();
}

function revealCarefulCards() {
  if (game.selectedRiverIds.size !== 2) return;
  for (const card of game.river) {
    if (game.selectedRiverIds.has(card.id)) card.faceUp = true;
  }
  game.carefulRiverIds = new Set(game.selectedRiverIds);
  game.selectedRiverIds.clear();
  game.phase = "carefulChoose";
  renderGame();
}

function boostMorale() {
  const deadEndIndex = game.river.findIndex((card) => card.type === "deadEnd" && card.faceUp);
  if (deadEndIndex < 0) {
    logEvent("Boost Moral had no revealed Dead End to remove.");
    return;
  }
  const [removed] = game.river.splice(deadEndIndex, 1);
  logEvent("A Dead End is removed from the game by Boost Moral.");
  const replacement = drawCard();
  if (replacement) {
    game.river.push({ ...replacement, faceUp: false, slot: removed.slot });
    logEvent("A replacement card is placed face down at The Crossroads.");
  } else {
    logEvent("There are no cards available to replace it.");
  }
}

function resolveRiverCard(card) {
  if (!game.river.some((riverCard) => riverCard.id === card.id)) return;
  card.faceUp = true;
  logEvent(`${currentPlayer().name} reveals ${cardInfo[card.type].name}.`);

  if (card.type === "trap") {
    showCardPopup("trap");
    resolveTrapCard();
    return;
  }

  if (card.type === "path") {
    game.rightPaths += 1;
    const playerName = currentPlayer().name;
    celebrateRightPath(playerName);
    if (game.rightPaths < game.pathGoal) showCardPopup("path");
    logEvent(`The party has found ${game.rightPaths} of ${game.pathGoal} Right Paths.`);
  } else if (card.type === "monster") {
    game.monsterProgress += 1;
    showCardPopup("monster");
    logEvent(`Monster threat rises to ${game.monsterProgress} of 2.`);
  }

  const startsCombat = card.type === "monster" && game.monsterProgress >= 2;
  if (startsCombat) {
    game.monsterProgress = 0;
    game.combatCard = card;
  }
  cleanupRiver();

  if (game.rightPaths >= game.pathGoal) {
    finishGame("The party found the required Right Paths and escaped the labyrinth!");
  } else if (startsCombat) {
    game.phase = "combat";
    logEvent("The monster catches up. Combat begins; resolve it in D&D, then report the outcome here.");
  } else {
    finishTurn();
    return;
  }
  renderGame();
}

function resolveTrapCard() {
  game.phase = "trapSelect";
  renderGame();
}

function selectTrapFromRoll(roll) {
  const trapKey = roll <= 3 ? "slowing" : roll <= 5 ? "poison" : "sleep";
  logEvent(`The DM rolls ${roll} on the trap table.`);
  selectTrap(trapKey);
}

function selectTrap(trapKey) {
  const trap = trapInfo[trapKey];
  game.pendingTrap = {
    name: trap.name,
    key: trapKey,
    effect: trap.effect,
    dc: trap.dc(game.dc)
  };
  logEvent(`${trap.name} is selected (disarm DC ${game.pendingTrap.dc}).`);
  game.phase = "trap";
  renderGame();
}

function completeTrap() {
  game.pendingTrap = null;
  completeResolvedCard();
}

function applyTrapFailure() {
  const trap = game.pendingTrap;
  if (trap.key === "slowing") {
    game.pendingDeadEnds += 1;
    logEvent("A Dead End is queued for The Crossroads after cleanup.");
    game.pendingTrap = null;
    completeResolvedCard();
  } else if (trap.key === "poison") {
    game.phase = "poisonSaves";
    renderGame();
  } else {
    const monster = createCard("monster");
    game.deck.unshift(monster);
    game.knownTopCard = null;
    currentPlayer().sleepTurns = 2;
    logEvent(`${currentPlayer().name} falls asleep for their next two turns. A Monster is placed on top of the deck.`);
    game.pendingTrap = null;
    completeResolvedCard();
  }
}

function rollPoisonSaves() {
  const saveDc = game.dc + 2;
  for (const player of game.players) {
    const roll = randomInt(1, 20);
    const total = roll + player.modifiers.dex;
    const succeeds = total >= saveDc;
    const damage = succeeds ? 0 : randomInt(1, 12);
    logEvent(`${player.name} rolls DEX save ${roll}${player.modifiers.dex >= 0 ? "+" : ""}${player.modifiers.dex} = ${total} vs DC ${saveDc}: ${succeeds ? "success" : `failure, take ${damage} poison damage`}.`);
  }
  game.pendingTrap = null;
  completeResolvedCard();
}

function completeResolvedCard() {
  cleanupRiver();
  if (game.rightPaths >= game.pathGoal) {
    finishGame("The party found the required Right Paths and escaped the labyrinth!");
  } else {
    finishTurn();
    return;
  }
  renderGame();
}

function cleanupRiver() {
  game.river = game.river.filter((card) => {
    if (card.type === "deadEnd" && card.faceUp) return true;
    game.discard.push(card);
    return false;
  });

  while (game.pendingDeadEnds > 0) {
    const occupiedSlots = new Set(game.river.map((card) => card.slot));
    let slot = 0;
    while (occupiedSlots.has(slot)) slot += 1;
    game.river.push({ ...createCard("deadEnd"), faceUp: true, slot });
    game.pendingDeadEnds -= 1;
  }

  if (game.river.length >= 3 && game.river.every((card) => card.type === "deadEnd")) {
    game.river = [];
    game.discard.push(createCard("monster"));
    logEvent("Dead Ends filled The Crossroads. They are removed, and an extra Monster is added to the discard pile.");
  }
}

function finishTurn() {
  game.carefulRiverIds.clear();
  game.selectedRiverIds.clear();
  game.turnActionUsed = false;
  game.actionResult = null;
  game.playerIndex += 1;
  if (game.playerIndex >= game.players.length) {
    game.playerIndex = 0;
    game.round += 1;
    logEvent(`Round ${game.round} begins.`);
    if (availableActionsExhausted()) {
      game.usedActions.clear();
      logEvent("All available actions were used. The actions are available again.");
    }
  }
  if (game.finished) {
    renderGame();
    return;
  }
  if (currentPlayer().sleepTurns > 0) {
    currentPlayer().sleepTurns -= 1;
    logEvent(`${currentPlayer().name} is asleep and misses this turn (${currentPlayer().sleepTurns} skipped turn(s) remain).`);
    finishTurn();
    return;
  }
  fillRiver();
  game.phase = "action";
  renderGame();
}

function finishCombat(defeated) {
  if (defeated) {
    let removed = removeMonsterCard(game.deck) || removeMonsterCard(game.discard);
    if (!removed && game.combatCard) removed = game.combatCard;
    if (removed) {
      logEvent("The monster is defeated. One Monster card is removed from the deck; the maze continues.");
    } else {
      logEvent("The monster is defeated, but no Monster card remained to remove. The maze continues.");
    }
  } else {
    logEvent("The party resumes the maze. The monster remains in the deck.");
    if (game.combatCard && !game.deck.includes(game.combatCard) && !game.discard.includes(game.combatCard)) {
      game.discard.push(game.combatCard);
    }
  }
  game.combatCard = null;
  finishTurn();
}

function removeMonsterCard(pile) {
  const index = pile.findIndex((card) => card.type === "monster");
  if (index < 0) return null;
  const [removed] = pile.splice(index, 1);
  if (pile === game.deck && index === 0) game.knownTopCard = null;
  return removed;
}

function finishGame(message) {
  game.finished = true;
  game.phase = "finished";
  game.finishMessage = message;
  logEvent(message);
  showCardPopup("win");
}

document.querySelector("#add-player").addEventListener("click", () => addPlayer());
document.querySelector("#join-form").addEventListener("submit", joinOnlineRoom);
document.querySelector("#hard-mode").addEventListener("click", (event) => {
  hardMode = !hardMode;
  event.currentTarget.setAttribute("aria-pressed", String(hardMode));
  event.currentTarget.textContent = `Fewer actions: ${hardMode ? "On" : "Off"}`;
  updateActionCountPreview();
});
document.querySelector("#online-party-size").addEventListener("input", (event) => {
  updateActionCountPreview(Number(event.currentTarget.value));
});
document.querySelector("#edit-setup").addEventListener("click", () => {
  gamePanel.hidden = true;
  document.querySelector(".setup-panel").hidden = false;
  document.querySelector("#setup-title").focus();
});
document.querySelector("#card-popup-close").addEventListener("click", closeCardPopup);
document.querySelector("#card-popup").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closeCardPopup();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !document.querySelector("#card-popup").hidden) {
    closeCardPopup();
  }
});
document.querySelector("#new-maze").addEventListener("click", () => {
  game = null;
  onlineSession = null;
  gamePanel.hidden = true;
  document.querySelector(".setup-panel").hidden = false;
  document.querySelector("#invite-panel").hidden = true;
  document.querySelector("#setup-title").focus();
});
document.querySelector("#copy-invite").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(document.querySelector("#invite-link").value);
    showOnlineStatus("Invite link copied.");
  } catch (error) {
    showOnlineStatus(`Could not copy the invite link: ${describeFirebaseError(error)}`, true);
  }
});
setupForm.addEventListener("submit", startMaze);

addPlayer();
addPlayer();
renderActions();

if (new URLSearchParams(window.location.search).has("room")) {
  document.querySelector("#join-panel").hidden = false;
  document.querySelector(".setup-panel").hidden = true;
  showOnlineStatus("Enter your character details to request to join.");
}
