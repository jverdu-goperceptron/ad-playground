import { api, token, media, sockets, onUnauthorized, API_ORIGIN } from "./api.js";

/* ================================================================ helpers */

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

const $app = document.getElementById("app");
/** replaceChildren that skips null/false/"" (like h() does). */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((c) => c != null && c !== false && c !== ""));
const money = (n) => (typeof n === "number" ? `$${n.toFixed(2)}` : "");
const clock = (s) => {
  if (typeof s !== "number" || !isFinite(s)) return "";
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};
const when = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
const upsert = (arr, obj) => {
  const i = arr.findIndex((x) => x.id === obj.id);
  if (i >= 0) arr[i] = obj;
  else arr.push(obj);
};
const personName = (p) => (p && (p.name || p.email)) || "Someone";

let toastTimer;
function toast(msg, kind = "info") {
  let el = document.getElementById("toast");
  if (!el) document.body.append((el = h("div", { id: "toast", role: "status" })));
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), 4500);
}
const fail = (e) => toast(e.message || String(e), "error");

/** <img> for a media path: signed URL, placeholder when missing, refresh on error. */
function mediaImg(path, attrs = {}) {
  const url = media.url(path);
  if (!url) return h("div", { class: `ph ${attrs.class || ""}`, title: media.isDenied(path) ? "Unavailable" : "Loading…" });
  return h("img", { ...attrs, src: url, loading: "lazy", alt: attrs.alt || "", onerror: () => media.refresh(path) });
}

/* ================================================================ session */

let me = null;
let teardown = () => {};
let meSocket = null;

onUnauthorized(() => {
  me = null;
  stopAll();
  renderLogin("Your token was rejected or has expired. Paste a new one.");
});

function stopAll() {
  teardown();
  teardown = () => {};
  meSocket?.stop();
  meSocket = null;
  media.clear();
}

function signOut() {
  token.clear();
  me = null;
  stopAll();
  location.hash = "";
  renderLogin();
}

async function boot() {
  if (!token.get()) return renderLogin();
  $app.replaceChildren(h("p", { class: "center muted" }, "Signing in…"));
  try {
    me = await api.me();
  } catch (e) {
    if (e.status === 401) return; // handler already showed the login
    $app.replaceChildren(
      h("div", { class: "center card narrow" },
        h("h2", {}, "Can't reach Ad Director"),
        h("p", {}, e.message),
        h("div", { class: "row" },
          h("button", { onclick: boot }, "Try again"),
          h("button", { class: "ghost", onclick: signOut }, "Sign out"))));
    return;
  }
  startNotifications();
  route();
}

window.addEventListener("hashchange", () => me && route());

function route() {
  teardown();
  teardown = () => {};
  const m = location.hash.match(/^#\/f\/([^/?#]+)/);
  if (m) renderFilm(decodeURIComponent(m[1]));
  else renderFilms();
}

/* ================================================================ login */

function renderLogin(message) {
  const input = h("input", { type: "password", placeholder: "adk_…", autocomplete: "off", spellcheck: "false", required: true });
  const form = h("form", { class: "card narrow center", onsubmit: (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      token.set(v);
      boot();
    } },
    h("h1", {}, "Ad Director"),
    message && h("p", { class: "notice error" }, message),
    h("label", {}, "Paste your API token", input),
    h("p", { class: "muted small" },
      "Get one at ",
      h("a", { href: `${API_ORIGIN}/api-token/`, target: "_blank", rel: "noopener noreferrer" }, "ads.goperceptron.com/api-token/"),
      " → “Make a token”. It acts as your account, and renders cost real money. It's kept only in this browser (localStorage) until you sign out."),
    h("button", { type: "submit" }, "Sign in"));
  $app.replaceChildren(form);
  input.focus();
}

/* ================================================================ chrome */

const notif = { items: [], open: false, el: null };

function topbar(...middle) {
  notif.el = h("div", { class: "notif-wrap" });
  renderBell();
  return h("header", { class: "topbar" },
    h("a", { href: "#/", class: "brand" }, "Ad Director"),
    h("div", { class: "grow row" }, ...middle),
    notif.el,
    h("span", { class: "muted small", title: me?.email || "" }, me?.name || me?.email || ""),
    h("button", { class: "ghost small", onclick: signOut }, "Sign out"));
}

function startNotifications() {
  loadNotifications();
  meSocket = sockets.me({ onEvent: (m) => m.type === "notifications" && loadNotifications() });
  meSocket.connect();
}

async function loadNotifications() {
  try {
    const d = await api.notifications();
    notif.items = Array.isArray(d) ? d : d.notifications || d.items || [];
    renderBell();
  } catch (e) {
    if (e.status !== 401) console.warn("notifications", e);
  }
}

function renderBell() {
  if (!notif.el) return;
  const unread = notif.items.filter((n) => !(n.read || n.read_at || n.seen)).length;
  const btn = h("button", { class: "ghost small bell", "aria-label": "Notifications", onclick: () => {
      notif.open = !notif.open;
      renderBell();
    } }, "🔔", unread ? h("span", { class: "badge" }, unread) : null);
  const panel = notif.open &&
    h("div", { class: "notif-panel card" },
      h("div", { class: "row between" },
        h("strong", {}, "Notifications"),
        unread > 0 && h("button", { class: "ghost small", onclick: async () => {
            try {
              await api.markNotificationsRead();
              loadNotifications();
            } catch (e) {
              fail(e);
            }
          } }, "Mark all read")),
      notif.items.length === 0 && h("p", { class: "muted small" }, "Nothing yet."),
      notif.items.slice(0, 50).map((n) => {
        const filmId = n.film_id ?? n.film?.id;
        const text = n.text || n.message || n.body || n.title || n.kind || "Notification";
        return h("a", {
            class: `notif ${n.read || n.read_at || n.seen ? "" : "unread"}`,
            href: filmId != null ? `#/f/${filmId}` : null,
            onclick: () => {
              notif.open = false;
              if (n.id != null) api.markNotificationsRead([n.id]).then(loadNotifications).catch(() => {});
            },
          },
          h("div", {}, text),
          h("div", { class: "muted small" }, when(n.created || n.created_at)));
      }));
  fill(notif.el, btn, panel || "");
}

/* ================================================================ films list */

async function renderFilms() {
  const list = h("div", { class: "films" }, h("p", { class: "muted" }, "Loading films…"));
  const textarea = h("textarea", { rows: 4, placeholder: "Describe the ad you want. E.g. “A 15-second vertical ad for our oat-milk cold brew, sunny and playful.”", required: true });
  const createBtn = h("button", { type: "submit" }, "Start a film");
  const form = h("form", { class: "card", onsubmit: async (e) => {
      e.preventDefault();
      const text = textarea.value.trim();
      if (!text) return;
      createBtn.disabled = true;
      createBtn.textContent = "Starting…";
      try {
        const film = await api.createFilm(text);
        location.hash = `#/f/${film.id}`;
      } catch (err) {
        fail(err);
        createBtn.disabled = false;
        createBtn.textContent = "Start a film";
      }
    } },
    h("h2", {}, "New film"),
    textarea,
    h("p", { class: "muted small" }, "The director starts working right away. Renders cost real money."),
    createBtn);

  $app.replaceChildren(topbar(), h("main", { class: "page" }, form, h("h2", {}, "Your films"), list));

  try {
    const films = await api.listFilms();
    if (!films.length) return fill(list, h("p", { class: "muted" }, "No films yet."));
    fill(list, 
      ...films.map((f) =>
        h("a", { class: "film card", href: `#/f/${f.id}` },
          h("div", { class: "film-title" }, f.title || "Untitled"),
          h("div", { class: "muted small row" },
            f.aspect && h("span", {}, f.aspect),
            f.look && h("span", {}, f.look),
            f.role && h("span", { class: "pill" }, f.role),
            h("span", { class: "grow" }),
            money(f.cost_usd)))));
  } catch (e) {
    if (e.status !== 401) fill(list, h("p", { class: "notice error" }, e.message));
  }
}

/* ================================================================ film view */

function renderFilm(filmId) {
  const S = {
    id: filmId,
    data: null,
    selectedId: null, // null = follow the latest version
    pendingUploads: [],
    pin: null, // {x, y} draft pin for a new comment
    pinMode: false,
    showMembers: false,
    socket: null,
    alive: true,
    rafPending: false,
  };

  const el = {
    title: h("div", { class: "grow row" }),
    status: h("span", { class: "dot", title: "Live updates" }),
    chat: h("div", { class: "chat-list" }),
    turn: h("div", { class: "turn" }),
    composer: null,
    player: h("div", { class: "player" }),
    segments: h("div", { class: "segments" }),
    vinfo: h("div", { class: "vinfo" }),
    versions: h("div", { class: "versions" }),
    comments: h("div", { class: "comments" }),
    members: h("div", { class: "members" }),
  };

  // Persistent video element so re-renders don't reset playback.
  const video = h("video", { controls: true, playsinline: true, preload: "metadata" });
  let videoPath = null;
  video.addEventListener("error", () => videoPath && media.refresh(videoPath));
  const pinLayer = h("div", { class: "pins" });
  const stage = h("div", { class: "stage" }, video, pinLayer);
  stage.addEventListener("click", (e) => {
    if (!S.pinMode) return;
    const r = video.getBoundingClientRect();
    S.pin = { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
    S.pinMode = false;
    video.pause();
    schedule();
  });

  /* ---------- composer (built once to keep typed text) */
  const msgInput = h("textarea", { rows: 3, placeholder: "Tell the director what to make or change…" });
  const fileInput = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  const chips = h("div", { class: "chips" });
  const sendBtn = h("button", { type: "submit" }, "Send");
  msgInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) el.composer.requestSubmit();
  });
  fileInput.addEventListener("change", async () => {
    for (const file of fileInput.files) {
      const chip = { name: file.name, id: null, busy: true };
      S.pendingUploads.push(chip);
      renderChips();
      try {
        const res = await api.upload(S.id, file);
        chip.id = res.upload?.id;
        chip.busy = false;
        if (res.upload && S.data) upsert(S.data.uploads, res.upload);
        if (res.warning) toast(res.warning);
      } catch (e) {
        S.pendingUploads.splice(S.pendingUploads.indexOf(chip), 1);
        fail(e);
      }
      renderChips();
    }
    fileInput.value = "";
  });
  function renderChips() {
    fill(chips, 
      ...S.pendingUploads.map((c) =>
        h("span", { class: "chip" }, c.busy ? "Uploading… " : "📎 ", c.name,
          !c.busy && h("button", { class: "x", "aria-label": "Remove", onclick: () => {
              S.pendingUploads.splice(S.pendingUploads.indexOf(c), 1);
              renderChips();
            } }, "×"))));
  }
  el.composer = h("form", { class: "composer", onsubmit: async (e) => {
      e.preventDefault();
      const text = msgInput.value.trim();
      if (!text || S.pendingUploads.some((c) => c.busy)) return;
      const ids = S.pendingUploads.map((c) => c.id).filter((x) => x != null);
      const v = currentVersion();
      sendBtn.disabled = true;
      try {
        await api.sendMessage(S.id, text, ids, v ? v.number : null);
        msgInput.value = "";
        S.pendingUploads = [];
        renderChips();
        stickChat = true;
      } catch (err) {
        fail(err);
      } finally {
        sendBtn.disabled = false;
        schedule();
      }
    } },
    msgInput, chips,
    h("div", { class: "row" },
      h("button", { type: "button", class: "ghost small", onclick: () => fileInput.click() }, "Attach image"),
      fileInput,
      h("span", { class: "grow muted small composer-hint" }),
      sendBtn));

  /* ---------- layout */
  $app.replaceChildren(
    topbar(el.title, el.status),
    h("main", { class: "film-view" },
      h("section", { class: "panel chat" }, el.chat, el.turn, el.composer),
      h("section", { class: "panel watch" },
        el.player, el.segments, el.vinfo,
        h("h3", {}, "Versions"), el.versions,
        el.comments),
      el.members));
  el.player.append(stage);
  fill(el.chat, h("p", { class: "muted center" }, "Loading film…"));

  let stickChat = true;
  el.chat.addEventListener("scroll", () => {
    stickChat = el.chat.scrollHeight - el.chat.scrollTop - el.chat.clientHeight < 80;
  });

  const unsubMedia = media.subscribe(() => schedule());
  teardown = () => {
    S.alive = false;
    S.socket?.stop();
    unsubMedia();
    video.removeAttribute("src");
    video.load();
  };

  /* ---------- data */
  load();

  async function load() {
    try {
      const data = await api.filmState(S.id);
      if (!S.alive) return;
      for (const k of ["messages", "versions", "shots", "assets", "uploads", "comments", "members"]) data[k] ||= [];
      data.chat ||= { turn_status: "idle" };
      S.data = data;
      schedule();
      S.socket = sockets.film(S.id, data.last_event_id ?? null, {
        onEvent: applyEvent,
        onFatal: () => {
          toast("You no longer have access to this film.", "error");
          location.hash = "#/";
        },
        onStatus: (s) => (el.status.className = `dot ${s}`),
      });
      S.socket.connect();
    } catch (e) {
      if (e.status === 401) return;
      $app.querySelector("main").replaceChildren(
        h("div", { class: "card narrow center" },
          h("h2", {}, e.status === 404 ? "Film not found" : "Couldn't load this film"),
          h("p", {}, e.message),
          h("a", { href: "#/" }, "← Back to films")));
    }
  }

  function applyEvent(ev) {
    const d = S.data;
    if (!d) return;
    const msgById = (id) => d.messages.find((m) => m.id === id);
    switch (ev.type) {
      case "turn":
        d.chat.turn_status = ev.status;
        d.chat.error = ev.error || null;
        break;
      case "message":
        upsert(d.messages, ev.message);
        break;
      case "text": {
        const m = msgById(ev.message_id);
        if (!m) break;
        m.items ||= [];
        const last = m.items[m.items.length - 1];
        if (last && last.kind === "text") last.text = (last.text || "") + ev.delta;
        else m.items.push({ kind: "text", text: ev.delta });
        break;
      }
      case "item": {
        const m = msgById(ev.message_id);
        if (m) (m.items ||= []).push(ev.item);
        break;
      }
      case "version":
        upsert(d.versions, ev.version);
        break;
      case "shot":
        upsert(d.shots, ev.shot);
        break;
      case "asset":
        upsert(d.assets, ev.asset);
        break;
      case "upload":
        upsert(d.uploads, ev.upload);
        break;
      case "film":
        d.film = ev.film;
        break;
      case "members":
        d.members = ev.members || [];
        break;
      case "cost":
        d.film = { ...d.film, cost_usd: ev.cost_usd };
        break;
      case "comment":
        upsert(d.comments, ev.thread);
        break;
      case "comment_deleted":
        d.comments = d.comments.filter((t) => t.id !== ev.id);
        for (const t of d.comments) if (t.replies) t.replies = t.replies.filter((r) => r.id !== ev.id);
        break;
      default:
        return;
    }
    schedule();
  }

  /* ---------- derived */
  function sortedVersions() {
    return [...S.data.versions].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  }
  function currentVersion() {
    if (!S.data) return null;
    const vs = sortedVersions();
    if (S.selectedId != null) return vs.find((v) => v.id === S.selectedId) || null;
    return [...vs].reverse().find((v) => v.status === "done") || vs[vs.length - 1] || null;
  }
  function selectVersion(id) {
    S.selectedId = id;
    S.pin = null;
    schedule();
    el.player.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  /* ---------- render */
  function schedule() {
    if (S.rafPending || !S.alive) return;
    S.rafPending = true;
    requestAnimationFrame(() => {
      S.rafPending = false;
      if (S.alive && S.data) render();
    });
  }

  function render() {
    const d = S.data;
    const canEdit = !!d.me?.can_edit;
    // Ask for every media path we're about to show in one batch.
    media.need([
      ...d.versions.flatMap((v) => [v.poster, ...(v.segments || []).map((s) => s.poster)]),
      currentVersion()?.url,
      ...d.uploads.map((u) => u.url),
    ]);
    renderTitle(canEdit);
    renderChat(canEdit);
    renderPlayer();
    renderVersions();
    renderComments(canEdit);
    renderMembers(canEdit);
  }

  function renderTitle(canEdit) {
    const f = S.data.film || {};
    if (document.activeElement?.dataset.role !== "title") {
      const titleEl = canEdit
        ? h("input", { class: "title-input", "data-role": "title", value: f.title || "", placeholder: "Untitled", "aria-label": "Film title",
            onkeydown: (e) => e.key === "Enter" && e.target.blur(),
            onblur: async (e) => {
              const t = e.target.value.trim();
              if (!t || t === f.title) return;
              try {
                await api.setTitle(S.id, t);
                S.data.film = { ...S.data.film, title: t };
              } catch (err) {
                fail(err);
              }
            } })
        : h("strong", { class: "title-text" }, f.title || "Untitled");
      fill(el.title, 
        titleEl,
        h("span", { class: "muted small" }, [f.aspect, f.look].filter(Boolean).join(" · ")),
        h("span", { class: "muted small", title: "Spent on this film" }, money(f.cost_usd)),
        h("span", { class: "grow" }),
        h("button", { class: "ghost small", onclick: shareFilm }, "Share"),
        h("button", { class: "ghost small", onclick: () => {
            S.showMembers = !S.showMembers;
            schedule();
          } }, `People (${S.data.members.length})`));
    } else {
      // Don't clobber a title being typed; just refresh the rest on next blur.
    }
    document.title = `${f.title || "Untitled"} · Ad Director`;
  }

  async function shareFilm() {
    try {
      const url = await api.share(S.id);
      try {
        await navigator.clipboard.writeText(url);
        toast("Read-only share link copied.");
      } catch {
        window.prompt("Read-only share link:", url);
      }
    } catch (e) {
      fail(e);
    }
  }

  function renderChat(canEdit) {
    const d = S.data;
    const versionsById = new Map(d.versions.map((v) => [v.id, v]));
    const uploadsById = new Map(d.uploads.map((u) => [u.id, u]));
    const nodes = d.messages.map((m) =>
      h("div", { class: `msg ${m.role}` },
        (m.items || []).map((it) => {
          switch (it.kind) {
            case "text":
              return h("div", { class: "text" }, it.text || "");
            case "version": {
              const v = versionsById.get(it.version_id);
              if (!v) return h("div", { class: "vcard muted small" }, "New version");
              return h("button", { class: "vcard", onclick: () => selectVersion(v.id) },
                mediaImg(v.poster, { class: "thumb" }),
                h("div", {},
                  h("strong", {}, `Version ${v.number}`),
                  h("div", { class: "small" }, v.summary || ""),
                  h("span", { class: `status ${v.status}` }, statusLabel(v.status))));
            }
            case "upload": {
              const u = uploadsById.get(it.upload_id);
              return u ? mediaImg(u.url, { class: "upload-img", alt: u.name || "Uploaded image" }) : null;
            }
            case "comment":
              return h("div", { class: "small muted comment-item" }, "💬 ", it.body || it.text || "Comment");
            default:
              return null;
          }
        })));
    if (!nodes.length) nodes.push(h("p", { class: "muted center" }, "No messages yet."));
    fill(el.chat, ...nodes);
    if (stickChat) el.chat.scrollTop = el.chat.scrollHeight;

    const st = d.chat.turn_status;
    fill(el.turn, 
      st === "running" ? h("span", { class: "working" }, "Director is working…") : "",
      st === "error" ? h("span", { class: "notice error" }, d.chat.error || "The director hit an error. Try sending your message again.") : "");

    el.composer.hidden = !canEdit;
    sendBtn.disabled = st === "running";
    const v = currentVersion();
    el.composer.querySelector(".composer-hint").textContent = v ? `Editing from version ${v.number}` : "";
  }

  function statusLabel(s) {
    return { assets: "Preparing assets", rendering: "Rendering", joining: "Joining", done: "Ready", failed: "Failed" }[s] || s || "";
  }

  function renderPlayer() {
    const v = currentVersion();
    const want = v && v.status === "done" ? v.url : null;
    const src = want ? media.url(want) : null;
    if (want !== videoPath || (src && video.getAttribute("src") !== src)) {
      const t = want === videoPath ? video.currentTime : 0;
      const wasPlaying = !video.paused;
      videoPath = want;
      if (src) {
        video.src = src;
        if (t) video.currentTime = t;
        if (wasPlaying && t) video.play().catch(() => {});
      } else {
        video.removeAttribute("src");
        video.load();
      }
    }
    const posterUrl = v?.poster ? media.url(v.poster) : null;
    if (posterUrl) video.poster = posterUrl;
    else video.removeAttribute("poster");

    stage.classList.toggle("pinning", S.pinMode);
    stage.classList.toggle("empty", !v);

    // Pins for this version's comment threads.
    const threads = threadsFor(v);
    fill(pinLayer, 
      ...threads
        .filter((t) => typeof t.x === "number" && typeof t.y === "number" && !t.resolved)
        .map((t, i) =>
          h("button", { class: "pin", style: { left: `${t.x * 100}%`, top: `${t.y * 100}%` }, title: t.body || "",
            onclick: (e) => {
              e.stopPropagation();
              seekThread(t);
            } }, String(i + 1))),
      S.pin ? h("span", { class: "pin draft", style: { left: `${S.pin.x * 100}%`, top: `${S.pin.y * 100}%` } }, "+") : "");

    fill(el.segments, 
      ...(v?.segments || []).map((s, i) =>
        h("button", { class: "seg", title: `${clock(s.start)}–${clock(s.end)}`, onclick: () => {
            if (video.src) video.currentTime = s.start || 0;
          } }, mediaImg(s.poster, { class: "seg-img", alt: `Segment ${i + 1}` }))));

    fill(el.vinfo, 
      !v ? h("p", { class: "muted" }, "No versions yet. The director will make one.")
        : h("div", { class: "row" },
            h("strong", {}, `Version ${v.number}`),
            h("span", { class: `status ${v.status}` }, statusLabel(v.status)),
            v.duration_s && h("span", { class: "muted small" }, clock(v.duration_s)),
            h("span", { class: "grow" }),
            S.selectedId != null && h("button", { class: "ghost small", onclick: () => selectVersion(null) }, "Follow latest")),
      v?.summary && h("p", { class: "small" }, v.summary),
      v?.status === "failed" && h("p", { class: "notice error" }, v.error || "This render failed."));
  }

  function renderVersions() {
    const cur = currentVersion();
    const vs = sortedVersions().reverse();
    fill(el.versions, 
      ...vs.map((v) =>
        h("button", { class: `ver ${cur && cur.id === v.id ? "active" : ""}`, onclick: () => selectVersion(v.id) },
          mediaImg(v.poster, { class: "thumb" }),
          h("div", { class: "ver-meta" },
            h("div", {}, h("strong", {}, `v${v.number}`), " ", h("span", { class: `status ${v.status}` }, statusLabel(v.status))),
            h("div", { class: "small muted" }, v.summary || v.kind || ""),
            h("div", { class: "small muted" }, [v.by?.name || (typeof v.by === "string" ? v.by : ""), when(v.created)].filter(Boolean).join(" · "))))));
    if (!vs.length) fill(el.versions, h("p", { class: "muted small" }, "None yet."));
  }

  /* ---------- comments */
  function threadsFor(v) {
    if (!v || !S.data.me?.sees_comments) return [];
    return S.data.comments
      .filter((t) => t.version === v.id || t.version === v.number || t.version_id === v.id)
      .sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  }

  function seekThread(t) {
    if (typeof t.t === "number" && video.src) {
      video.currentTime = t.t;
      video.pause();
    }
    api.seenComment(S.id, t.id).catch(() => {});
  }

  const isMine = (c) => {
    const uid = c.author?.id ?? c.author_id ?? c.user_id ?? c.by?.id;
    return uid != null && uid === S.data.me?.id;
  };

  function commentBody(c, canEdit, isThread) {
    const actions = h("span", { class: "c-actions" },
      isMine(c) && h("button", { class: "link", onclick: async () => {
          const body = window.prompt("Edit comment", c.body || "");
          if (body == null || !body.trim()) return;
          try {
            await api.editComment(S.id, c.id, body.trim());
          } catch (e) {
            fail(e);
          }
        } }, "Edit"),
      isMine(c) && h("button", { class: "link", onclick: async () => {
          if (!confirm("Delete this comment?")) return;
          try {
            await api.deleteComment(S.id, c.id);
          } catch (e) {
            fail(e);
          }
        } }, "Delete"),
      isThread && canEdit && h("button", { class: "link", onclick: async () => {
          try {
            await api.resolveComment(S.id, c.id, !c.resolved);
          } catch (e) {
            fail(e);
          }
        } }, c.resolved ? "Reopen" : "Resolve"));
    return h("div", { class: "c" },
      h("div", { class: "c-head small" },
        h("strong", {}, personName(c.author || c.by)),
        h("span", { class: "muted" }, when(c.created || c.created_at)),
        actions),
      h("div", { class: "c-body" }, c.body || ""));
  }

  function renderComments(canEdit) {
    const d = S.data;
    if (!d.me?.sees_comments) return fill(el.comments, );
    const v = currentVersion();
    if (!v) return fill(el.comments, );
    const threads = threadsFor(v);

    const nodes = threads.map((t, i) => {
      const replyInput = h("input", { placeholder: "Reply…" });
      return h("div", { class: `thread ${t.resolved ? "resolved" : ""}` },
        h("button", { class: "thread-tag", onclick: () => seekThread(t), title: "Jump to this moment" },
          typeof t.x === "number" ? `#${threads.filter((x) => typeof x.x === "number" && !x.resolved).indexOf(t) + 1 || "–"}` : "•",
          typeof t.t === "number" ? ` ${clock(t.t)}` : ""),
        h("div", { class: "grow" },
          commentBody(t, canEdit, true),
          (t.replies || []).map((r) => commentBody(r, canEdit, false)),
          canEdit && h("form", { class: "reply", onsubmit: async (e) => {
              e.preventDefault();
              const body = replyInput.value.trim();
              if (!body) return;
              try {
                await api.reply(S.id, t.id, body);
                replyInput.value = "";
              } catch (err) {
                fail(err);
              }
            } }, replyInput)));
    });

    let composer = null;
    if (canEdit) {
      const body = h("textarea", { rows: 2, placeholder: `Comment on version ${v.number}…` });
      const atTime = h("input", { type: "checkbox", checked: true });
      composer = h("form", { class: "c-new", onsubmit: async (e) => {
          e.preventDefault();
          const text = body.value.trim();
          if (!text) return;
          try {
            await api.newThread(S.id, {
              body: text,
              version: v.id,
              t: atTime.checked && video.src ? Math.round(video.currentTime * 100) / 100 : null,
              x: S.pin?.x ?? null,
              y: S.pin?.y ?? null,
            });
            body.value = "";
            S.pin = null;
            schedule();
          } catch (err) {
            fail(err);
          }
        } },
        body,
        h("div", { class: "row small" },
          h("label", { class: "inline" }, atTime, " at current time"),
          h("button", { type: "button", class: `ghost small ${S.pinMode ? "on" : ""}`, onclick: () => {
              S.pinMode = !S.pinMode;
              schedule();
            } }, S.pinMode ? "Click the video…" : S.pin ? "Move pin" : "Pin on frame"),
          S.pin && h("button", { type: "button", class: "link", onclick: () => {
              S.pin = null;
              schedule();
            } }, "Clear pin"),
          h("span", { class: "grow" }),
          h("button", { type: "submit", class: "small" }, "Comment")));
    }

    // Don't rebuild while the user is typing in the comments area.
    if (el.comments.contains(document.activeElement) && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    fill(el.comments, 
      h("h3", {}, `Comments (${threads.length})`),
      ...nodes,
      !threads.length && h("p", { class: "muted small" }, "No comments on this version."),
      composer);
  }

  /* ---------- members */
  function renderMembers(canEdit) {
    if (!S.showMembers) return fill(el.members, );
    if (el.members.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
    const d = S.data;
    const email = h("input", { type: "email", placeholder: "Email to invite", list: "people-list", autocomplete: "off" });
    const datalist = h("datalist", { id: "people-list" });
    let searchTimer;
    email.addEventListener("input", () => {
      clearTimeout(searchTimer);
      const q = email.value.trim();
      if (q.length < 2) return;
      searchTimer = setTimeout(async () => {
        try {
          const people = await api.searchPeople(S.id, q);
          datalist.replaceChildren(...people.filter((p) => p.email).map((p) => h("option", { value: p.email }, p.name || p.email)));
        } catch {}
      }, 250);
    });
    fill(el.members, 
      h("div", { class: "card members-card" },
        h("div", { class: "row between" },
          h("h3", {}, "People"),
          h("button", { class: "ghost small", onclick: () => {
              S.showMembers = false;
              schedule();
            } }, "Close")),
        d.members.map((m) => {
          const uid = m.user_id ?? m.id;
          const self = uid === d.me?.id;
          return h("div", { class: "row member" },
            h("div", { class: "grow" },
              h("div", {}, personName(m), self ? " (you)" : ""),
              h("div", { class: "muted small" }, [m.email, m.role].filter(Boolean).join(" · "))),
            (self || canEdit) && h("button", { class: "ghost small", onclick: async () => {
                if (!confirm(self ? "Leave this film?" : `Remove ${personName(m)}?`)) return;
                try {
                  await api.removeMember(S.id, uid);
                  if (self) location.hash = "#/";
                } catch (e) {
                  fail(e);
                }
              } }, self ? "Leave" : "Remove"));
        }),
        canEdit && h("form", { class: "row", onsubmit: async (e) => {
            e.preventDefault();
            const v = email.value.trim();
            if (!v) return;
            try {
              await api.invite(S.id, v);
              email.value = "";
              toast(`Invited ${v}.`);
            } catch (err) {
              fail(err);
            }
          } }, email, datalist, h("button", { type: "submit", class: "small" }, "Invite"))));
  }
}

const clamp01 = (n) => Math.max(0, Math.min(1, n));

boot();
