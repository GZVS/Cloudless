"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  models: [], online: false, model: null, chat: null, chats: [],
  generating: null, downloads: new Map(), pendingDelete: null,
  openingChat: 0, refreshing: false,
};
const slim = matchMedia("(max-width: 900px)");
const mobile = matchMedia("(max-width: 640px)");

function element(name, className, text) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}

function titleButton(name, iconName, className = "icon-button") {
  const button = element("button", className);
  button.type = "button";
  button.title = name;
  button.setAttribute("aria-label", name);
  button.append(icon(iconName));
  return button;
}

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(typeof payload?.detail === "string" ? payload.detail : "Cloudless couldn’t complete that request.");
  }
  return response;
}

function post(body, signal) {
  return {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body),
    signal,
  };
}

async function readEvents(response, receive) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  function consume(line) {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === "error") throw new Error(event.message);
    if (event.type === "done") ended = true;
    receive(event);
  }
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split("\n");
      buffer = lines.pop();
      lines.forEach(consume);
    }
    consume(buffer + decoder.decode());
    if (!ended) throw new Error("The connection closed before the request finished.");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function announce(text) {
  $("announcement").textContent = text;
}

function showFeedback(text = "") {
  $("feedback").textContent = text;
  $("feedback").hidden = !text;
}

function selectedModel() {
  return state.models.find((model) => model.id === state.model);
}

function composerState() {
  const model = selectedModel();
  const active = Boolean(state.generating);
  const canSend = state.online && model?.installed;
  $("prompt").placeholder = model ? "Message " + model.name + "…" : "Write a message…";
  $("send").disabled = active || !canSend || !$("prompt").value.trim();
  $("send").hidden = active;
  $("stop").hidden = !active;
  $("new-chat").disabled = active;
  $("model-select").disabled = active || state.models.length === 0;
  let note = "Conversations are saved on this device.";
  if (!state.online) note = "Start Ollama to send a message.";
  else if (!model?.installed) note = "Download " + (model?.name || "a model") + " from the model library.";
  $("composer-footer").textContent = note;
}

function renderPicker() {
  const select = $("model-select");
  const options = state.models.map((model) => new Option(
    model.name + (model.installed ? "" : " · Download required"),
    model.id,
  ));
  select.replaceChildren(...options);
  select.value = state.model;
  composerState();
}

function renderLibrary() {
  const list = $("model-list");
  list.replaceChildren();
  for (const model of state.models) {
    const selected = model.id === state.model;
    const download = state.downloads.get(model.id);
    const card = element("article", "model-card" + (selected ? " selected" : ""));
    const title = element("h3", null, model.name);
    const description = element("p", null, model.description);
    const footer = element("footer");
    const detail = element("span", null, model.installed ? "Installed · " + model.kind : model.size + " · " + model.kind);
    const action = element("button", "model-action");
    action.type = "button";
    if (download && !download.error) {
      action.textContent = "Cancel";
      action.addEventListener("click", () => download.controller.abort());
      detail.textContent = download.status || "Starting download…";
    } else if (model.installed) {
      action.textContent = selected ? "Active" : "Use";
      action.classList.toggle("current", selected);
      action.disabled = selected || Boolean(state.generating);
      if (!action.disabled) action.addEventListener("click", () => selectModel(model.id));
    } else {
      action.textContent = download?.error ? "Retry" : "Download";
      action.disabled = !state.online;
      action.setAttribute("aria-label", action.textContent + " " + model.name);
      action.addEventListener("click", () => downloadModel(model));
    }
    footer.append(detail, action);
    card.append(title, description, footer);
    if (download && !download.error) {
      const progress = element("progress", "model-progress");
      progress.setAttribute("aria-label", "Download progress for " + model.name);
      if (Number.isFinite(download.percent)) {
        progress.max = 100;
        progress.value = download.percent;
      }
      card.append(progress);
    }
    if (download?.error) card.append(element("p", "model-error", download.error));
    list.append(card);
  }
}

function updateLibraryProgress(model, transfer) {
  const index = state.models.findIndex((entry) => entry.id === model.id);
  const card = $("model-list").children[index];
  if (!card || !card.querySelector("progress")) return;
  card.querySelector("footer span").textContent = transfer.status;
  const progress = card.querySelector("progress");
  if (Number.isFinite(transfer.percent)) {
    progress.max = 100;
    progress.value = transfer.percent;
  } else progress.removeAttribute("value");
}

async function refreshModels() {
  if (state.refreshing) return;
  state.refreshing = true;
  $("library-refresh").disabled = true;
  try {
    const data = await (await request("/api/models")).json();
    state.models = data.models;
    state.online = data.online;
    if (!state.models.some((model) => model.id === state.model)) state.model = data.default;
  } catch (error) {
    state.online = false;
    showFeedback(error.message);
  } finally {
    $("connection").className = "connection " + (state.online ? "online" : "unavailable");
    $("connection-label").textContent = state.online ? "On device" : "Ollama offline";
    $("runtime").className = "runtime " + (state.online ? "online" : "unavailable");
    $("runtime-description").textContent = state.online ? "Connected at 127.0.0.1:11434" : "Start Ollama, then refresh this library.";
    $("runtime-link").hidden = state.online;
    renderPicker();
    renderLibrary();
    $("library-refresh").disabled = false;
    state.refreshing = false;
  }
}

function selectModel(id) {
  state.model = id;
  $("model-select").value = id;
  showFeedback();
  renderLibrary();
  composerState();
}

async function downloadModel(model) {
  const controller = new AbortController();
  const transfer = {controller, status: "Starting download…", percent: null, error: null};
  state.downloads.set(model.id, transfer);
  renderLibrary();
  try {
    const response = await request("/api/download", post({model: model.id}, controller.signal));
    await readEvents(response, (event) => {
      if (event.type !== "progress") return;
      transfer.percent = event.total > 0 ? Math.min(100, 100 * (event.completed || 0) / event.total) : null;
      transfer.status = transfer.percent === null ? event.status : "Downloading · " + Math.floor(transfer.percent) + "%";
      updateLibraryProgress(model, transfer);
    });
    state.downloads.delete(model.id);
    announce(model.name + " is installed.");
  } catch (error) {
    if (error.name === "AbortError") state.downloads.delete(model.id);
    else transfer.error = error.message;
  } finally {
    await refreshModels();
    renderLibrary();
  }
}

function renderChats() {
  $("history-empty").hidden = state.chats.length !== 0;
  const list = $("chat-list");
  list.replaceChildren();
  for (const chat of state.chats) {
    const selected = chat.id === state.chat;
    const row = element("li", selected ? "selected" : "");
    const label = element("button", "chat-label");
    label.type = "button";
    label.title = chat.title;
    label.disabled = Boolean(state.generating);
    if (selected) label.setAttribute("aria-current", "true");
    label.append(icon("chat"), element("span", null, chat.title));
    label.addEventListener("click", () => openChat(chat.id));
    const remove = titleButton("Delete " + chat.title, "trash", "icon-button delete-chat");
    remove.disabled = Boolean(state.generating);
    remove.addEventListener("click", () => {
      state.pendingDelete = chat.id;
      $("delete-dialog").showModal();
    });
    row.append(label, remove);
    list.append(row);
  }
}

async function refreshChats() {
  try {
    state.chats = await (await request("/api/chats")).json();
    renderChats();
  } catch (error) {
    showFeedback(error.message);
  }
}

function setEmpty(empty) {
  $("welcome").hidden = !empty;
  $("messages").hidden = empty;
}

function scrollToLatest() {
  const conversation = $("conversation");
  conversation.scrollTop = conversation.scrollHeight;
}

function revealLatest() {
  const conversation = $("conversation");
  if (conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 110) {
    requestAnimationFrame(scrollToLatest);
  }
}

function renderAnswer(container, text) {
  const fence = String.fromCharCode(96).repeat(3);
  const segments = text.split(fence);
  container.replaceChildren();
  segments.forEach((segment, index) => {
    if (index % 2 === 0) {
      container.append(document.createTextNode(segment));
      return;
    }
    const pre = element("pre");
    pre.append(element("code", null, segment.replace(/^[a-zA-Z0-9_+#.-]*\r?\n/, "").trimEnd()));
    container.append(pre);
  });
}

function updateReply(message, content, status) {
  if (content) renderAnswer(message.body, content);
  else message.body.textContent = status === "Generating…" ? status : "";
  message.footer.replaceChildren();
  if (status && status !== "Generating…") message.footer.append(element("span", null, status));
  if (content && status !== "Generating…") {
    const copy = titleButton("Copy response", "copy");
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(content);
        announce("Response copied.");
        copy.title = "Copied";
      } catch {
        showFeedback("Clipboard access failed. Select the reply text to copy it.");
      }
    });
    message.footer.append(copy);
  }
}

function addMessage(role, content, modelId, status) {
  const message = element("article", "message " + role);
  const header = element("div", "message-head");
  const name = state.models.find((model) => model.id === modelId)?.name || "Phi";
  if (role === "assistant") {
    const logo = element("img");
    logo.src = "/static/cloudless.png";
    logo.alt = "";
    header.append(logo);
  }
  header.append(element("span", null, role === "user" ? "You" : name));
  const body = element("div", "message-content");
  const footer = element("div", "message-status");
  message.append(header, body);
  if (role === "assistant") {
    message.append(footer);
    updateReply({body, footer}, content, status);
  } else body.textContent = content;
  $("messages").append(message);
  return {node: message, body, footer};
}

function newChat() {
  if (state.generating) return;
  state.openingChat += 1;
  state.chat = null;
  $("messages").replaceChildren();
  $("prompt").value = "";
  setEmpty(true);
  showFeedback();
  renderChats();
  closeDrawers();
  composerState();
  $("prompt").focus({preventScroll: true});
}

async function openChat(id) {
  if (state.generating) return;
  const ticket = ++state.openingChat;
  try {
    const chat = await (await request("/api/chats/" + encodeURIComponent(id))).json();
    if (ticket !== state.openingChat || state.generating) return;
    state.chat = chat.id;
    $("messages").replaceChildren();
    $("prompt").value = "";
    selectModel(chat.model);
    setEmpty(chat.messages.length === 0);
    for (const message of chat.messages) {
      const status = {stopped: "Stopped", interrupted: "Interrupted"}[message.status];
      addMessage(message.role, message.content, message.model, status);
    }
    renderChats();
    closeDrawers();
    scrollToLatest();
  } catch (error) {
    showFeedback(error.message);
  }
}

async function deleteChat() {
  const id = state.pendingDelete;
  $("delete-dialog").close();
  if (!id) return;
  try {
    await request("/api/chats/" + encodeURIComponent(id), {method: "DELETE"});
    if (state.chat === id) newChat();
    await refreshChats();
  } catch (error) {
    showFeedback(error.message);
  }
}

async function sendMessage(event) {
  event.preventDefault();
  const prompt = $("prompt").value.trim();
  if (!prompt || state.generating || !selectedModel()?.installed) return;
  const controller = new AbortController();
  const model = state.model;
  const chatId = state.chat;
  let answer = "";
  let accepted = false;
  let replyStatus = "";
  let assistant;
  let user;
  state.generating = controller;
  showFeedback();
  $("prompt").value = "";
  composerState();
  renderChats();
  renderLibrary();
  setEmpty(false);
  user = addMessage("user", prompt);
  assistant = addMessage("assistant", "", model, "Generating…");
  scrollToLatest();
  try {
    const response = await request("/api/generate", post({model, prompt, chat_id: chatId}, controller.signal));
    await readEvents(response, (chunk) => {
      if (chunk.type === "start") {
        accepted = true;
        state.chat = chunk.chat_id;
        const saved = state.chats.find((chat) => chat.id === state.chat);
        if (!saved) state.chats.unshift({id: state.chat, title: chunk.title});
        renderChats();
      } else if (chunk.type === "token") {
        answer += chunk.text;
        assistant.body.textContent = answer;
        revealLatest();
      }
    });
    if (!answer) replyStatus = "Phi returned an empty reply.";
    announce("Reply complete.");
  } catch (error) {
    if (error.name === "AbortError") {
      replyStatus = "Stopped";
      announce("Reply stopped.");
    } else {
      replyStatus = "Interrupted";
      showFeedback(error.message);
    }
    if (!accepted) {
      user.node.remove();
      assistant.node.remove();
      if (!$("prompt").value) $("prompt").value = prompt;
      setEmpty(!$("messages").children.length);
    }
  } finally {
    if (accepted) updateReply(assistant, answer, replyStatus);
    state.generating = null;
    composerState();
    renderLibrary();
    renderChats();
    await refreshChats();
  }
}

function syncDrawers() {
  const libraryOpen = slim.matches ? document.body.classList.contains("library-open") : !document.body.classList.contains("library-closed");
  const sidebarOpen = !mobile.matches || document.body.classList.contains("sidebar-open");
  $("models-toggle").setAttribute("aria-expanded", String(libraryOpen));
  $("sidebar-toggle").setAttribute("aria-expanded", String(sidebarOpen));
  $("scrim").hidden = !(slim.matches && libraryOpen || mobile.matches && sidebarOpen);
}

function closeDrawers() {
  document.body.classList.remove("library-open", "sidebar-open");
  syncDrawers();
}

$("new-chat").addEventListener("click", newChat);
$("composer").addEventListener("submit", sendMessage);
$("prompt").addEventListener("input", composerState);
$("prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !matchMedia("(pointer: coarse)").matches) {
    event.preventDefault();
    if (!$("send").disabled) $("composer").requestSubmit();
  }
});
$("stop").addEventListener("click", () => state.generating?.abort());
$("model-select").addEventListener("change", (event) => selectModel(event.target.value));
$("library-refresh").addEventListener("click", refreshModels);
$("about-open").addEventListener("click", () => {
  $("about").showModal();
});
$("about-close").addEventListener("click", () => $("about").close());
$("delete-cancel").addEventListener("click", () => $("delete-dialog").close());
$("delete-confirm").addEventListener("click", deleteChat);
$("about").addEventListener("click", (event) => {
  if (event.target === $("about")) {
    const box = event.target.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
      event.target.close();
    }
  }
});
$("models-toggle").addEventListener("click", () => {
  if (slim.matches) {
    document.body.classList.remove("sidebar-open");
    document.body.classList.toggle("library-open");
  } else document.body.classList.toggle("library-closed");
  syncDrawers();
});
$("sidebar-toggle").addEventListener("click", () => {
  document.body.classList.remove("library-open");
  document.body.classList.toggle("sidebar-open");
  syncDrawers();
});
$("scrim").addEventListener("click", closeDrawers);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("about").open && !$("delete-dialog").open) closeDrawers();
});
slim.addEventListener("change", closeDrawers);
mobile.addEventListener("change", closeDrawers);
for (const starter of document.querySelectorAll("[data-prompt]")) {
  starter.addEventListener("click", () => {
    $("prompt").value = starter.dataset.prompt;
    composerState();
    $("prompt").focus();
  });
}

syncDrawers();
Promise.all([refreshModels(), refreshChats()]);
