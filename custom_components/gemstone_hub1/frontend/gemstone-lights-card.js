/* Dashboard card for Gemstone Lights Hub1: the phone app's controls.
 *
 * type: custom:gemstone-lights-card
 * entities: [light.front_lights, light.back_lights]
 */
const DOMAIN = "gemstone_hub1";
const PAGE = 60;
const SOLID = [
  ["Red", [255, 0, 0, 0]],
  ["Orange", [255, 90, 0, 0]],
  ["Amber", [255, 163, 0, 0]],
  ["Yellow", [255, 230, 0, 0]],
  ["Green", [0, 255, 0, 0]],
  ["Teal", [0, 200, 120, 0]],
  ["Cyan", [0, 220, 255, 0]],
  ["Blue", [0, 0, 255, 0]],
  ["Purple", [130, 0, 255, 0]],
  ["Pink", [255, 0, 140, 0]],
  ["Warm white", [0, 0, 0, 255]],
  ["White", [255, 255, 255, 255]],
];

const esc = (text) =>
  String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The colour as it looks: the fourth channel is a warm white bulb. */
const mix = ([r, g, b, w = 0]) =>
  [r + w, g + w * 0.78, b + w * 0.5].map((c) => Math.min(255, Math.round(c)));
const css = (color) => `rgb(${mix(color).join(",")})`;
const toHex = (color) =>
  "#" +
  mix(color)
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("");
const fromHex = (hex) => {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  // Pure white lights the white channel too, as the app's own patterns do.
  return [...rgb, rgb.every((c) => c === 255) ? 255 : 0];
};
const decode = (dp101) => {
  const b = Uint8Array.from(atob(dp101), (c) => c.charCodeAt(0));
  const colors = [];
  for (let i = 13; i + 3 < b.length; i += 4) colors.push([...b.slice(i, i + 4)]);
  return {
    background: [...b.slice(3, 7)],
    animation: b[7],
    direction: b[8],
    speed: b[9],
    brightness: b[10],
    colors,
  };
};
/** A strip with one equal block per colour. */
const strip = (colors) => {
  if (!colors.length) return "var(--disabled-color, #999)";
  const step = 100 / colors.length;
  return `linear-gradient(90deg, ${colors
    .map((c, i) => `${css(c)} ${i * step}% ${(i + 1) * step}%`)
    .join(", ")})`;
};
const percent = (value) => `${Math.max(1, Math.round((value * 100) / 255))}%`;

class GemstoneLightsCard extends HTMLElement {
  static getStubConfig(hass) {
    return {
      entities: Object.values(hass.states)
        .filter((s) => s.entity_id.startsWith("light.") && "pattern_colors" in s.attributes)
        .map((s) => s.entity_id),
    };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._target = "all";
    this._tab = "patterns";
    this._list = null;
    this._folder = null;
    this._search = "";
    this._limit = PAGE;
    this._library = null;
    this._saved = { favourites: [], recent: [], own: {} };
    this._draft = null;
    this._selected = 0;
  }

  setConfig(config) {
    if (!Array.isArray(config.entities) || !config.entities.length)
      throw new Error("List the Gemstone lights under entities");
    this._config = config;
    if (this._built) this._build();
  }

  getCardSize() {
    return 14;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  set hass(hass) {
    const before = this._hass;
    this._hass = hass;
    if (!this._built) this._build();
    this._connect();
    if (!before || this._config.entities.some((id) => before.states[id] !== hass.states[id]))
      this._showNow();
  }

  connectedCallback() {
    if (this._hass) this._connect();
  }

  disconnectedCallback() {
    const stop = this._unsubscribe;
    this._unsubscribe = null;
    if (stop) stop.then((off) => off()).catch(() => {});
  }

  /** Load the library once, and follow favourites and own patterns. */
  _connect() {
    if (this._unsubscribe || !this.isConnected) return;
    this._unsubscribe = this._hass.connection.subscribeMessage(
      (saved) => {
        this._saved = saved;
        this._ownPatterns = null;
        this._showList();
      },
      { type: `${DOMAIN}/saved/subscribe` },
    );
    this._unsubscribe.catch(() => this._say("Could not load the saved patterns"));
    if (this._library) return;
    this._hass
      .callWS({ type: `${DOMAIN}/library` })
      .then((library) => {
        this._library = library;
        this._index = new Map();
        this._all = library.patterns.map(([folder, name, dp101]) => {
          const item = { folder, name, dp101 };
          this._index.set(`${folder}\n${name}`, item);
          return item;
        });
        this._folders = [...new Set(this._all.map((p) => p.folder))].sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
        );
        this._fillAnimations();
        this._showNow();
        this._showList();
        this._showDraft();
      })
      .catch(() => this._say("Could not load the pattern library"));
  }

  // State

  get _ids() {
    return this._target === "all" ? this._config.entities : [this._target];
  }

  get _states() {
    return this._ids.map((id) => this._hass.states[id]).filter(Boolean);
  }

  _name(id) {
    const name = this._hass.states[id]?.attributes.friendly_name || id;
    return name.replace(/\s+lights$/i, "");
  }

  _own() {
    this._ownPatterns ||= Object.entries(this._saved.own).map(([name, dp101]) => ({
      folder: this._library?.my_folder || "My patterns",
      name,
      dp101,
    }));
    return this._ownPatterns;
  }

  _find([folder, name]) {
    return (
      this._index?.get(`${folder}\n${name}`) ||
      this._own().find((p) => p.folder === folder && p.name === name)
    );
  }

  /** What one light shows: a pattern, a colour or neither. */
  _playing(state) {
    const a = state.attributes;
    if (a.pattern_colors)
      return {
        kind: "pattern",
        label: a.pattern,
        colors: a.pattern_colors,
        animation: a.animation_id,
        direction: a.direction,
        speed: a.speed,
        brightness: a.brightness,
        background: a.pattern_background || [0, 0, 0, 0],
      };
    if (a.color_mode === "white") return { kind: "color", colors: [[255, 255, 255, 0]] };
    const color = a.rgbw_color || (a.rgb_color && [...a.rgb_color, 0]);
    return color ? { kind: "color", colors: [color] } : { kind: "none", colors: [] };
  }

  /** The pattern all chosen lights share, if they do. */
  _shared() {
    const shown = this._states.filter((s) => s.state === "on").map((s) => this._playing(s));
    if (!shown.length) return null;
    const same = (p) => JSON.stringify([p.kind, p.colors, p.animation, p.direction]);
    return shown.every((p) => same(p) === same(shown[0])) ? shown[0] : null;
  }

  // Commands

  async _call(domain, service, data) {
    this._busy = (this._busy || 0) + 1;
    this._root("busy").hidden = false;
    try {
      await this._hass.callService(domain, service, data, { entity_id: this._ids });
    } catch (err) {
      this._say(err?.message || "The lights did not answer");
    } finally {
      this._busy -= 1;
      this._root("busy").hidden = this._busy > 0 ? false : true;
      this._showNow();
    }
  }

  _play(item) {
    return this._playPattern(decode(item.dp101));
  }

  _playPattern(p) {
    return this._call(DOMAIN, "play_pattern", {
      colors: p.colors,
      animation: p.animation,
      direction: p.direction,
      speed: p.speed,
      brightness: p.brightness || 255,
      background: p.background || [0, 0, 0, 0],
    });
  }

  /** Change one thing about the running pattern. */
  _adjust(changes) {
    const now = this._shared();
    if (now?.kind !== "pattern") return;
    const next = { ...now, ...changes };
    if ("animation" in changes && next.direction >= this._directions(next.animation).length)
      next.direction = 0;
    this._playPattern(next);
  }

  _directions(animation) {
    return this._library?.animations.find((a) => a.id === animation)?.directions || [];
  }

  _ws(command, data) {
    return this._hass
      .callWS({ type: `${DOMAIN}/saved/${command}`, ...data })
      .catch((err) => {
        this._say(err?.message || "That could not be saved");
        throw err;
      });
  }

  _say(text) {
    const box = this._root("toast");
    if (!box) return;
    box.textContent = text;
    box.hidden = false;
    clearTimeout(this._toast);
    this._toast = setTimeout(() => (box.hidden = true), 5000);
  }

  // Drawing

  _root(id) {
    return this.shadowRoot.getElementById(id);
  }

  _build() {
    this._built = true;
    const several = this._config.entities.length > 1;
    const targets = several ? ["all", ...this._config.entities] : this._config.entities;
    if (!several) this._target = this._config.entities[0];
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        <div class="wrap">
          ${
            several
              ? `<div class="seg" id="targets" role="group" aria-label="Which lights">${targets
                  .map(
                    (id) =>
                      `<button data-id="${esc(id)}">${esc(id === "all" ? "Both" : this._name(id)).replace(
                        "Both",
                        this._config.entities.length === 2 ? "Both" : "All",
                      )}</button>`,
                  )
                  .join("")}</div>`
              : ""
          }
          <section class="now">
            <div class="nowtop">
              <div class="nowtext"><div id="title"></div><div id="sub"></div></div>
              <button id="power" class="power" aria-label="Turn on or off"><ha-icon icon="mdi:power"></ha-icon></button>
            </div>
            <div id="roof" class="roof" aria-hidden="true"></div>
            <label class="slide"><span>Brightness</span><input id="bright" type="range" min="3" max="255"><output id="brightout"></output></label>
            <div id="adjust" hidden>
              <div class="pair">
                <label class="field"><span>Animation</span><select id="anim"></select></label>
                <label class="field" id="dirfield"><span id="dirlabel">Direction</span><select id="dir"></select></label>
              </div>
              <label class="slide" id="speedrow"><span>Speed</span><input id="speed" type="range" min="0" max="255"><output id="speedout"></output></label>
            </div>
            <div id="busy" class="busy" hidden></div>
          </section>
          <div class="tabs" id="tabs" role="tablist">
            <button role="tab" data-tab="patterns">Patterns</button>
            <button role="tab" data-tab="colors">Colours</button>
            <button role="tab" data-tab="make">Make your own</button>
          </div>
          <section id="patterns" role="tabpanel">
            <input id="search" type="search" placeholder="Search all patterns" autocomplete="off" aria-label="Search all patterns">
            <div class="chips" id="chips"></div>
            <div id="list"></div>
          </section>
          <section id="colors" role="tabpanel" hidden>
            <div class="grid" id="solids">${SOLID.map(
              ([name, c], i) =>
                `<button data-i="${i}"><i style="background:${css(c)}"></i>${name}</button>`,
            ).join("")}</div>
            <label class="pick"><input id="pick" type="color" value="#ff6600"><span>Any other colour</span></label>
          </section>
          <section id="make" role="tabpanel" hidden></section>
          <div id="toast" class="toast" role="status" hidden></div>
        </div>
      </ha-card>`;
    this._listen();
    this._fillAnimations();
    this._showNow();
    this._showTab();
    this._showList();
    this._showDraft();
  }

  _listen() {
    const on = (id, type, handler) => this._root(id)?.addEventListener(type, handler);
    on("targets", "click", (ev) => {
      const id = ev.target.closest("button")?.dataset.id;
      if (!id) return;
      this._target = id;
      this._showNow();
    });
    on("power", "click", () => {
      const lit = this._states.some((s) => s.state === "on");
      this._call("light", lit ? "turn_off" : "turn_on", {});
    });
    for (const [id, text] of [["bright", percent], ["speed", percent]])
      on(id, "input", (ev) => {
        this._sliding = true;
        this._root(`${id}out`).textContent = text(+ev.target.value);
      });
    on("bright", "change", (ev) => {
      this._sliding = false;
      this._call("light", "turn_on", { brightness: +ev.target.value });
    });
    on("speed", "change", (ev) => {
      this._sliding = false;
      this._adjust({ speed: +ev.target.value });
    });
    on("anim", "change", (ev) => this._adjust({ animation: +ev.target.value }));
    on("dir", "change", (ev) => this._adjust({ direction: +ev.target.value }));
    on("tabs", "click", (ev) => {
      const tab = ev.target.closest("button")?.dataset.tab;
      if (!tab) return;
      this._tab = tab;
      this._showTab();
    });
    on("search", "input", (ev) => {
      this._search = ev.target.value.trim().toLowerCase();
      this._limit = PAGE;
      this._showList();
    });
    on("chips", "click", (ev) => {
      const list = ev.target.closest("button")?.dataset.list;
      if (!list) return;
      this._list = list;
      this._folder = null;
      this._search = this._root("search").value = "";
      this._limit = PAGE;
      this._showList();
    });
    on("list", "click", (ev) => this._listClick(ev));
    on("solids", "click", (ev) => {
      const i = ev.target.closest("button")?.dataset.i;
      if (i !== undefined) this._call("light", "turn_on", { rgbw_color: SOLID[i][1] });
    });
    on("pick", "change", (ev) =>
      this._call("light", "turn_on", { rgbw_color: fromHex(ev.target.value) }),
    );
    on("make", "click", (ev) => this._draftClick(ev));
    on("make", "input", (ev) => this._draftInput(ev));
  }

  _fillAnimations() {
    if (!this._library || !this._built) return;
    this._root("anim").innerHTML = this._library.animations
      .map((a) => `<option value="${a.id}">${esc(a.name)}</option>`)
      .join("");
  }

  _directionOptions(animation) {
    return this._directions(animation)
      .map((name, i) => `<option value="${i}">${esc(name)}</option>`)
      .join("");
  }

  _showNow() {
    if (!this._built || !this._hass) return;
    this.shadowRoot
      .querySelectorAll("#targets button")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === this._target)));
    const states = this._states;
    const reachable = states.filter((s) => s.state !== "unavailable");
    const lit = reachable.filter((s) => s.state === "on");
    const now = this._shared();
    let title = "Off";
    let sub = "";
    if (!reachable.length) title = "Not reachable";
    else if (lit.length) {
      if (now?.kind === "pattern") {
        const [folder, ...rest] = (now.label || "").split(" / ");
        title = now.label ? rest.join(" / ") : "Unsaved pattern";
        sub = now.label ? folder : "";
      } else if (now?.kind === "color") title = "Solid colour";
      else if (now) title = "On";
      else title = "Different patterns";
      if (!now)
        sub = lit
          .map((s) => {
            const p = this._playing(s);
            const what =
              p.kind === "pattern"
                ? (p.label || "Unsaved pattern").split(" / ").pop()
                : p.kind === "color"
                  ? "Solid colour"
                  : "On";
            return `${this._name(s.entity_id)}: ${what}`;
          })
          .join(", ");
      else if (lit.length < states.length)
        sub = [sub, `${lit.map((s) => this._name(s.entity_id)).join(", ")} only`]
          .filter(Boolean)
          .join(" · ");
    }
    this._root("title").textContent = title;
    this._root("sub").textContent = sub;
    const power = this._root("power");
    power.setAttribute("aria-pressed", String(lit.length > 0));
    power.disabled = !reachable.length;

    // One row of bulbs per different look.
    const looks = now ? [now] : lit.map((s) => this._playing(s));
    this._root("roof").innerHTML = (looks.length ? looks : [{ colors: [] }])
      .map((look) => {
        const n = 24;
        return `<div>${Array.from({ length: n }, (_, i) => {
          const c = look.colors[i % (look.colors.length || 1)];
          const dark = !c || Math.max(...c) === 0;
          return `<i${dark ? "" : ` class="lit" style="--c:${css(c)}"`}></i>`;
        }).join("")}</div>`;
      })
      .join("");

    if (!this._sliding) {
      const level = lit.find((s) => s.attributes.brightness)?.attributes.brightness;
      const bright = this._root("bright");
      bright.disabled = !lit.length;
      bright.value = level || 255;
      this._root("brightout").textContent = lit.length ? percent(level || 255) : "";
    }
    const pattern = now?.kind === "pattern" && this._library;
    this._root("adjust").hidden = !pattern;
    if (pattern) {
      this._root("anim").value = String(now.animation);
      const options = this._directions(now.animation);
      this._root("dirfield").hidden = options.length < 2;
      this._root("dirlabel").textContent = options.length > 5 ? "Spacing" : "Direction";
      const dir = this._root("dir");
      if (dir.dataset.for !== String(now.animation)) {
        dir.innerHTML = this._directionOptions(now.animation);
        dir.dataset.for = String(now.animation);
      }
      dir.value = String(now.direction);
      this._root("speedrow").hidden = now.animation === 0;
      if (!this._sliding) {
        this._root("speed").value = now.speed;
        this._root("speedout").textContent = percent(now.speed);
      }
    }
    if (this._markedLabel !== now?.label) {
      this._markedLabel = now?.label;
      this._showList();
    }
  }

  _showTab() {
    for (const tab of ["patterns", "colors", "make"]) {
      this._root(tab).hidden = tab !== this._tab;
      this.shadowRoot
        .querySelector(`[data-tab="${tab}"]`)
        .setAttribute("aria-selected", String(tab === this._tab));
    }
  }

  _showList() {
    if (!this._built) return;
    const box = this._root("list");
    if (!this._library) {
      box.innerHTML = `<p class="hint">Loading patterns…</p>`;
      return;
    }
    const saved = this._saved;
    const list =
      this._list || (saved.favourites.length ? "favourites" : saved.recent.length ? "recent" : "all");
    this._root("chips").innerHTML = [
      ["favourites", "Favourites"],
      ["recent", "Recent"],
      ["mine", "My patterns"],
      ["all", "Folders"],
    ]
      .map(
        ([id, name]) =>
          `<button data-list="${id}" aria-pressed="${!this._search && list === id}">${name}</button>`,
      )
      .join("");

    let items;
    let head = "";
    let empty = "";
    if (this._search) {
      const words = this._search.split(/\s+/);
      items = [...this._own(), ...this._all].filter((p) => {
        const text = `${p.folder} ${p.name}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
      head = `<p class="hint">${items.length} found</p>`;
      if (!items.length) head = `<p class="hint">No pattern matches that search.</p>`;
    } else if (list === "favourites") {
      items = saved.favourites.map((k) => this._find(k)).filter(Boolean);
      empty = "Tap the star on any pattern to keep it here.";
    } else if (list === "recent") {
      items = saved.recent.map((k) => this._find(k)).filter(Boolean);
      empty = "Patterns you play will show here.";
    } else if (list === "mine") {
      items = this._own();
      empty = "Patterns you save under Make your own will show here.";
    } else if (this._folder) {
      items = this._all.filter((p) => p.folder === this._folder);
      head = `<button class="back" data-back><ha-icon icon="mdi:chevron-left"></ha-icon>${esc(this._folder)}</button>`;
    } else {
      const counts = new Map();
      for (const p of this._all) counts.set(p.folder, (counts.get(p.folder) || 0) + 1);
      box.innerHTML = `<div class="folders">${this._folders
        .map(
          (f) =>
            `<button data-folder="${esc(f)}"><span>${esc(f)}</span><small>${counts.get(f)}</small></button>`,
        )
        .join("")}</div>`;
      return;
    }
    const stars = new Set(saved.favourites.map((k) => k.join("\n")));
    const mine = this._library.my_folder;
    const showFolder = Boolean(this._search) || !["mine", "all"].includes(list);
    this._rows = items.slice(0, this._limit);
    box.innerHTML =
      head +
      (items.length || !empty ? "" : `<p class="hint">${empty}</p>`) +
      `<ul>${this._rows
        .map((p, i) => {
          const star = stars.has(`${p.folder}\n${p.name}`);
          const label = `${p.folder} / ${p.name}`;
          return `<li${label === this._markedLabel ? ' class="on"' : ""}>
            <button class="play" data-play="${i}"><i style="background:${strip(decode(p.dp101).colors)}"></i><span><b>${esc(p.name)}</b>${showFolder ? `<small>${esc(p.folder)}</small>` : ""}</span></button>
            ${p.folder === mine ? `<button class="icon" data-edit="${i}" aria-label="Edit ${esc(p.name)}"><ha-icon icon="mdi:pencil"></ha-icon></button>` : ""}
            <button class="icon${star ? " star" : ""}" data-star="${i}" aria-pressed="${star}" aria-label="Favourite ${esc(p.name)}"><ha-icon icon="${star ? "mdi:star" : "mdi:star-outline"}"></ha-icon></button>
          </li>`;
        })
        .join("")}</ul>` +
      (items.length > this._limit
        ? `<button class="more" data-more>Show more (${items.length - this._limit} left)</button>`
        : "");
  }

  _listClick(ev) {
    const button = ev.target.closest("button");
    if (!button) return;
    const { play, star, edit, folder } = button.dataset;
    if (play !== undefined) this._play(this._rows[play]);
    else if (star !== undefined) {
      const { folder: f, name } = this._rows[star];
      const favourite = button.getAttribute("aria-pressed") !== "true";
      this._ws("favourite", { folder: f, name, favourite }).catch(() => {});
    } else if (edit !== undefined) {
      const item = this._rows[edit];
      this._startDraft({ ...decode(item.dp101), name: item.name, saved: true });
      this._tab = "make";
      this._showTab();
    } else if (folder !== undefined) {
      this._folder = folder;
      this._list = "all";
      this._limit = PAGE;
      this._showList();
    } else if ("back" in button.dataset) {
      this._folder = null;
      this._showList();
    } else if ("more" in button.dataset) {
      this._limit += PAGE;
      this._showList();
    }
  }

  // Making a pattern

  _startDraft(draft) {
    this._draft = draft;
    this._selected = 0;
    this._deleting = false;
    this._showDraft();
  }

  _showDraft() {
    if (!this._built || !this._library) return;
    this._draft ||= {
      name: "",
      colors: [
        [255, 0, 0, 0],
        [0, 255, 0, 0],
        [255, 255, 255, 255],
      ],
      animation: 3,
      direction: 0,
      speed: 128,
      brightness: 255,
      background: [0, 0, 0, 0],
    };
    const d = this._draft;
    const max = this._library.max_colors;
    this._selected = Math.min(this._selected, d.colors.length - 1);
    const directions = this._directions(d.animation);
    this._root("make").innerHTML = `
      <div class="copy"><button class="soft" data-do="copy">Start from what's playing</button>
      ${d.saved ? `<button class="soft" data-do="new">Start a new one</button>` : ""}</div>
      <div class="label">Colours <small>${d.colors.length} of ${max}, tap one to change it</small></div>
      <div class="dots">${d.colors
        .map(
          (c, i) =>
            `<button data-dot="${i}" aria-pressed="${i === this._selected}" aria-label="Colour ${i + 1}" style="background:${css(c)}"></button>`,
        )
        .join("")}${d.colors.length < max ? `<button data-do="add" class="add" aria-label="Add a colour">+</button>` : ""}</div>
      <div class="edit">
        <label class="pick"><input data-in="color" type="color" value="${toHex(d.colors[this._selected])}"><span>Colour ${this._selected + 1}</span></label>
        <button class="soft" data-do="off">Unlit</button>
        ${d.colors.length > 1 ? `<button class="soft" data-do="remove">Remove</button>` : ""}
      </div>
      <div class="mini">${SOLID.map(([name, c], i) => `<button data-solid="${i}" aria-label="${name}" title="${name}" style="background:${css(c)}"></button>`).join("")}</div>
      <div class="pair">
        <label class="field"><span>Animation</span><select data-in="animation">${this._library.animations
          .map((a) => `<option value="${a.id}"${a.id === d.animation ? " selected" : ""}>${esc(a.name)}</option>`)
          .join("")}</select></label>
        ${
          directions.length > 1
            ? `<label class="field"><span>${directions.length > 5 ? "Spacing" : "Direction"}</span><select data-in="direction">${directions
                .map((n, i) => `<option value="${i}"${i === d.direction ? " selected" : ""}>${esc(n)}</option>`)
                .join("")}</select></label>`
            : ""
        }
      </div>
      ${d.animation ? `<label class="slide"><span>Speed</span><input data-in="speed" type="range" min="0" max="255" value="${d.speed}"><output>${percent(d.speed)}</output></label>` : ""}
      <label class="slide"><span>Brightness</span><input data-in="brightness" type="range" min="3" max="255" value="${d.brightness}"><output>${percent(d.brightness)}</output></label>
      <label class="field"><span>Name</span><input data-in="name" type="text" maxlength="40" value="${esc(d.name)}" placeholder="Game night" autocomplete="off"></label>
      <div class="actions">
        <button class="soft" data-do="try">Try it</button>
        <button class="main" data-do="save">Save</button>
        ${d.saved ? `<button class="danger" data-do="delete">${this._deleting ? "Tap again to delete" : "Delete"}</button>` : ""}
      </div>`;
  }

  _draftInput(ev) {
    const input = ev.target;
    const key = input.dataset.in;
    const d = this._draft;
    if (!key) return;
    if (key === "name") d.name = input.value;
    else if (key === "color") {
      d.colors[this._selected] = fromHex(input.value);
      this.shadowRoot.querySelector(`[data-dot="${this._selected}"]`).style.background = css(
        d.colors[this._selected],
      );
    } else {
      d[key] = +input.value;
      if (key === "animation") {
        if (d.direction >= this._directions(d.animation).length) d.direction = 0;
        this._showDraft();
      } else if (key !== "direction") input.nextElementSibling.textContent = percent(d[key]);
    }
  }

  async _draftClick(ev) {
    const button = ev.target.closest("button");
    if (!button) return;
    const d = this._draft;
    const { dot, solid, do: action } = button.dataset;
    if (action !== "delete") this._deleting = false;
    if (dot !== undefined) this._selected = +dot;
    else if (solid !== undefined) d.colors[this._selected] = [...SOLID[solid][1]];
    else if (action === "off") d.colors[this._selected] = [0, 0, 0, 0];
    else if (action === "add") {
      d.colors.push([...d.colors[this._selected]]);
      this._selected = d.colors.length - 1;
    } else if (action === "remove") d.colors.splice(this._selected, 1);
    else if (action === "try") return void this._playPattern(d);
    else if (action === "new") return this._startDraft(null);
    else if (action === "copy") {
      const now = this._shared();
      if (now?.kind !== "pattern") return this._say("No single pattern is playing on these lights");
      return this._startDraft({
        ...now,
        colors: now.colors.map((c) => [...c]),
        name: now.label ? `${now.label.split(" / ").pop()} copy`.slice(0, 40) : "",
      });
    } else if (action === "save") {
      const name = d.name.trim();
      if (!name) return this._say("Give it a name first");
      const { colors, animation, direction, speed, brightness, background } = d;
      try {
        await this._ws("pattern", { name, colors, animation, direction, speed, brightness, background });
      } catch {
        return;
      }
      d.saved = true;
      this._say(`Saved ${name} under My patterns`);
    } else if (action === "delete") {
      if (!this._deleting) this._deleting = true;
      else {
        try {
          await this._ws("delete", { name: d.name.trim() });
        } catch {
          return;
        }
        this._say(`Deleted ${d.name.trim()}`);
        return this._startDraft(null);
      }
    }
    this._showDraft();
  }
}

const STYLE = `
:host { display: block; }
[hidden] { display: none !important; }
.wrap { padding: 16px; position: relative; color: var(--primary-text-color); font-size: 15px; }
button, select, input { font: inherit; color: inherit; }
button { cursor: pointer; border: 0; background: none; padding: 0; -webkit-tap-highlight-color: transparent; }
button:disabled { opacity: .4; cursor: default; }
:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
small { color: var(--secondary-text-color); font-size: 13px; }
.seg { display: flex; gap: 4px; padding: 4px; margin-bottom: 16px; border-radius: 12px; background: var(--secondary-background-color); }
.seg button { flex: 1; min-height: 40px; border-radius: 9px; font-weight: 500; }
.seg button[aria-pressed=true] { background: var(--card-background-color); box-shadow: 0 1px 3px rgba(0,0,0,.18); }
.nowtop { display: flex; align-items: center; gap: 12px; }
.nowtext { flex: 1; min-width: 0; }
#title { font-size: 22px; font-weight: 500; line-height: 1.25; overflow-wrap: anywhere; }
#sub { color: var(--secondary-text-color); font-size: 14px; }
.power { width: 52px; height: 52px; border-radius: 50%; background: var(--secondary-background-color); flex: none; --mdc-icon-size: 26px; }
.power[aria-pressed=true] { background: var(--primary-color); color: var(--text-primary-color, #fff); }
.roof { background: #11141c; border-radius: 12px; padding: 14px 12px; margin: 14px 0 8px; display: grid; gap: 14px; }
.roof div { display: flex; justify-content: space-between; }
.roof i { width: 7px; height: 7px; border-radius: 50%; background: #333947; }
.roof i.lit { background: var(--c); box-shadow: 0 0 8px 2px var(--c); }
.slide { display: grid; grid-template-columns: 84px 1fr 44px; align-items: center; gap: 10px; min-height: 44px; }
.slide input { width: 100%; accent-color: var(--primary-color); height: 32px; margin: 0; }
.slide output { text-align: right; color: var(--secondary-text-color); font-variant-numeric: tabular-nums; }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin: 6px 0; }
.field { display: grid; gap: 4px; }
.field > span, .label { font-size: 13px; color: var(--secondary-text-color); }
select, input[type=text], input[type=search] { width: 100%; box-sizing: border-box; min-height: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--divider-color); background: var(--card-background-color); font-size: 16px; }
.busy { height: 3px; border-radius: 2px; background: linear-gradient(90deg, transparent, var(--primary-color), transparent) 0 0 / 50% 100% repeat-x; animation: go 1s linear infinite; }
@keyframes go { to { background-position: 100% 0; } }
@media (prefers-reduced-motion: reduce) { .busy { animation: none; background: var(--primary-color); } }
.tabs { display: flex; gap: 20px; margin: 16px 0 14px; border-bottom: 1px solid var(--divider-color); }
.tabs button { min-height: 44px; color: var(--secondary-text-color); border-bottom: 2px solid transparent; margin-bottom: -1px; }
.tabs button[aria-selected=true] { color: var(--primary-text-color); font-weight: 500; border-color: var(--primary-color); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0; }
.chips button, .soft { min-height: 40px; padding: 0 12px; border-radius: 20px; background: var(--secondary-background-color); }
.chips button[aria-pressed=true], .main { background: var(--primary-color); color: var(--text-primary-color, #fff); }
ul { list-style: none; margin: 0; padding: 0; }
li { display: flex; align-items: center; border-radius: 10px; }
li.on { background: var(--secondary-background-color); }
.play { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; text-align: left; min-height: 54px; padding: 4px 8px; }
.play i { width: 64px; height: 26px; border-radius: 7px; flex: none; box-shadow: inset 0 0 0 1px rgba(0,0,0,.15); }
.play span { min-width: 0; display: grid; }
.play b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.icon { width: 44px; height: 44px; flex: none; color: var(--secondary-text-color); }
.icon.star { color: #df8e1d; }
.folders { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.folders button { display: flex; justify-content: space-between; align-items: center; gap: 8px; text-align: left; min-height: 48px; padding: 0 14px; border-radius: 10px; background: var(--secondary-background-color); overflow-wrap: anywhere; }
.folders small { flex: none; }
.back { display: flex; align-items: center; min-height: 44px; font-weight: 500; font-size: 17px; }
.more { width: 100%; min-height: 44px; color: var(--primary-color); }
.hint { color: var(--secondary-text-color); margin: 8px 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 12px; }
.grid button { display: grid; gap: 6px; justify-items: center; font-size: 13px; }
.grid i { width: 52px; height: 52px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0,0,0,.18); }
.pick { display: flex; align-items: center; gap: 12px; min-height: 44px; margin-top: 12px; cursor: pointer; }
.pick input { width: 52px; height: 40px; padding: 2px; border-radius: 10px; border: 1px solid var(--divider-color); background: var(--card-background-color); }
.copy, .edit, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.edit .pick { margin: 0; }
.label { margin: 16px 0 8px; }
.dots, .mini { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
.dots button { width: 44px; height: 44px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0,0,0,.25); }
.dots button[aria-pressed=true] { outline: 3px solid var(--primary-color); outline-offset: 2px; }
.dots .add { background: var(--secondary-background-color); font-size: 22px; box-shadow: none; }
.mini { margin: 12px 0 14px; }
.mini button { width: 30px; height: 30px; border-radius: 8px; box-shadow: inset 0 0 0 1px rgba(0,0,0,.18); }
.actions { margin-top: 16px; }
.actions button { min-height: 44px; padding: 0 20px; border-radius: 22px; font-weight: 500; }
.danger { color: var(--error-color); }
.toast { position: sticky; bottom: 12px; margin-top: 12px; padding: 12px 16px; border-radius: 10px; background: var(--primary-text-color); color: var(--card-background-color); }
`;

if (!customElements.get("gemstone-lights-card")) {
  customElements.define("gemstone-lights-card", GemstoneLightsCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "gemstone-lights-card",
    name: "Gemstone Lights",
    description: "Patterns, colours and effects for Gemstone Lights Hub1",
  });
}
