// Every call to Ad Director lives in this module. The endpoints aren't versioned
// and may change, so this is the only file that should need to change with them.

const ORIGIN = "https://ads.goperceptron.com";
const BASE = `${ORIGIN}/director/api/`;
const WS_BASE = "wss://ads.goperceptron.com/ws/";
const TOKEN_KEY = "adDirector.token";

/* ------------------------------------------------------------------ token */

export const token = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t) => localStorage.setItem(TOKEN_KEY, t.trim()),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

let unauthorizedHandler = () => {};
/** Called (once per 401) after the stored token has been cleared. */
export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message || `Request failed (${status})`);
    this.status = status;
  }
}

/* ---------------------------------------------------------------- request */

async function request(method, path, body) {
  const t = token.get();
  if (!t) {
    unauthorizedHandler();
    throw new ApiError(401, "Not signed in");
  }
  const headers = { Authorization: `Bearer ${t}` };
  let payload;
  if (body instanceof FormData) {
    payload = body; // the browser sets the multipart boundary itself
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let res;
  try {
    // No cookies, ever: credentials stays "omit".
    res = await fetch(BASE + path, { method, headers, body: payload, credentials: "omit", mode: "cors" });
  } catch (e) {
    throw new ApiError(0, "Network error. If this persists, check that this page's origin is allowlisted by Ad Director (see the console for CORS errors).");
  }

  if (res.status === 401) {
    token.clear();
    unauthorizedHandler();
    throw new ApiError(401, "Your token is no longer valid. Please paste a new one.");
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg = (data && typeof data === "object" && data.error) || (typeof data === "string" && data) || null;
    throw new ApiError(res.status, msg || (res.status === 404 ? "Not found, or you can't open it." : undefined));
  }
  return data;
}

const get = (p) => request("GET", p);
const post = (p, body = {}) => request("POST", p, body);
const enc = encodeURIComponent;

/* -------------------------------------------------------------- endpoints */

export const api = {
  me: () => get("me"),

  listFilms: () => get("films").then((d) => d.films || []),
  createFilm: (text) => post("films", { text }).then((d) => d.film),

  filmState: (id) => get(`f/${enc(id)}/state`),
  sendMessage: (id, text, uploadIds = [], viewingVersion = null) =>
    post(`f/${enc(id)}/messages`, { text, upload_ids: uploadIds, viewing_version: viewingVersion }),
  upload: (id, file) => {
    const fd = new FormData();
    fd.append("file", file);
    return request("POST", `f/${enc(id)}/upload`, fd);
  },
  setTitle: (id, title) => post(`f/${enc(id)}/title`, { title }),
  share: (id) => post(`f/${enc(id)}/share`).then((d) => d.url),

  invite: (id, email) => post(`f/${enc(id)}/members`, { email }),
  removeMember: (id, userId) => post(`f/${enc(id)}/members/${enc(userId)}/remove`),
  searchPeople: (id, q) =>
    get(`f/${enc(id)}/people?q=${enc(q)}`).then((d) => (Array.isArray(d) ? d : d.people || d.results || [])),

  // New thread. `t` is seconds into the video; `x`, `y` are the spot on the frame (sent as 0..1 fractions).
  newThread: (id, { body, mentions = [], version, t = null, x = null, y = null }) =>
    post(`f/${enc(id)}/comments`, { body, mentions, version, t, x, y }),
  reply: (id, parent, body, mentions = []) => post(`f/${enc(id)}/comments`, { body, mentions, parent }),
  editComment: (id, cid, body) => post(`f/${enc(id)}/comments/${enc(cid)}/edit`, { body }),
  deleteComment: (id, cid) => post(`f/${enc(id)}/comments/${enc(cid)}/delete`),
  resolveComment: (id, cid, resolved) => post(`f/${enc(id)}/comments/${enc(cid)}/resolve`, { resolved }),
  seenComment: (id, cid) => post(`f/${enc(id)}/comments/${enc(cid)}/seen`),

  notifications: () => get("notifications"),
  markNotificationsRead: (ids) => post("notifications/read", ids ? { ids } : { all: true }),

  wsTicket: () => post("ws-ticket").then((d) => d.ticket),
  mediaLinks: (paths) => post("media-links", { paths }).then((d) => d.links || {}),
};

/* ------------------------------------------------------------------ media */
// Media paths (/media/...) can't be loaded directly, because <img>/<video> can't send the token.
// We trade them for signed URLs (valid 1h), cache them ~50 min, and refresh them on error.

const LINK_TTL = 50 * 60 * 1000;
const RETRY_AFTER = 30 * 1000;
const links = new Map(); // path -> { url, at }
const denied = new Map(); // path -> time we were told the user can't see it
const lastRefresh = new Map(); // path -> time of last error-triggered refresh
const queue = new Set();
const listeners = new Set();
let flushTimer = null;

export const media = {
  /** The signed URL for a path, or null if we don't have a fresh one (and queue a fetch). */
  url(path) {
    if (!path) return null;
    const hit = links.get(path);
    if (hit && Date.now() - hit.at < LINK_TTL) return hit.url;
    media.need([path]);
    return null;
  },
  /** True when the server left this path out (user can't see it). */
  isDenied: (path) => denied.has(path) && Date.now() - denied.get(path) < LINK_TTL,
  need(paths) {
    for (const p of paths) {
      if (!p || media.isDenied(p)) continue;
      const hit = links.get(p);
      if (hit && Date.now() - hit.at < LINK_TTL) continue;
      queue.add(p);
    }
    if (queue.size && !flushTimer) flushTimer = setTimeout(flush, 30);
  },
  /** Call from an <img>/<video> error handler: drops the link and fetches a new one (rate-limited). */
  refresh(path) {
    const last = lastRefresh.get(path) || 0;
    if (Date.now() - last < RETRY_AFTER) return;
    lastRefresh.set(path, Date.now());
    links.delete(path);
    media.need([path]);
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  clear() {
    links.clear();
    denied.clear();
    queue.clear();
  },
};

async function flush() {
  flushTimer = null;
  const all = [...queue];
  queue.clear();
  for (let i = 0; i < all.length; i += 500) {
    const batch = all.slice(i, i + 500);
    try {
      const got = await api.mediaLinks(batch);
      const now = Date.now();
      for (const p of batch) {
        if (got[p]) links.set(p, { url: got[p], at: now });
        else denied.set(p, now);
      }
    } catch (e) {
      console.warn("media-links failed", e);
    }
  }
  listeners.forEach((fn) => fn());
}

/* -------------------------------------------------------------- websocket */
// Browsers can't send headers on a websocket, so each connection uses a fresh 60s ticket.

export class LiveSocket {
  /**
   * @param {object} o
   * @param {(after:number|null) => string} o.path  e.g. after => `films/12/?after=${after}`
   * @param {number|null} [o.after]                 last event id already seen
   * @param {(msg:object) => void} o.onEvent
   * @param {(code:number) => void} [o.onFatal]     4404: the user can't open this
   * @param {(status:string) => void} [o.onStatus]  "connecting" | "open" | "closed"
   */
  constructor({ path, after = null, onEvent, onFatal = () => {}, onStatus = () => {} }) {
    Object.assign(this, { path, after, onEvent, onFatal, onStatus });
    this.ws = null;
    this.stopped = false;
    this.failures = 0;
    this.pingTimer = null;
    this.retryTimer = null;
  }

  async connect() {
    if (this.stopped) return;
    this.onStatus("connecting");
    let ticket;
    try {
      ticket = await api.wsTicket();
    } catch (e) {
      if (e.status === 401) return this.stop();
      return this.scheduleRetry();
    }
    if (this.stopped) return;

    const base = this.path(this.after);
    const url = `${WS_BASE}${base}${base.includes("?") ? "&" : "?"}ticket=${encodeURIComponent(ticket)}`;
    const ws = (this.ws = new WebSocket(url));

    ws.onopen = () => {
      this.failures = 0;
      this.onStatus("open");
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
      }, 25000);
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (typeof msg.event_id === "number") {
        // Replays after a reconnect may repeat events we already applied.
        if (this.after != null && msg.event_id <= this.after) return;
        this.after = msg.event_id;
      }
      if (msg.type === "pong") return;
      this.onEvent(msg);
    };
    ws.onclose = (ev) => {
      clearInterval(this.pingTimer);
      this.ws = null;
      this.onStatus("closed");
      if (this.stopped) return;
      if (ev.code === 4404) {
        this.stopped = true;
        return this.onFatal(4404);
      }
      // 4401 (bad/expired ticket) and anything else: new ticket, reconnect from `after`.
      this.scheduleRetry();
    };
  }

  scheduleRetry() {
    if (this.stopped) return;
    this.failures++;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(this.failures - 1, 5)) * (0.75 + Math.random() * 0.5);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    if (this.ws) this.ws.close(1000);
    this.ws = null;
  }
}

export const sockets = {
  film: (filmId, after, handlers) =>
    new LiveSocket({ path: (a) => `films/${enc(filmId)}/${a != null ? `?after=${a}` : ""}`, after, ...handlers }),
  me: (handlers) => new LiveSocket({ path: () => "me/", ...handlers }),
};

export const API_ORIGIN = ORIGIN;
