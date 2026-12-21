// Loaded in <head>: apply the theme before first paint.
const THEMES = ["dark", "light", "soft"];
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* ignore */ } },
};
function applyTheme(value) {
  const theme = THEMES.includes(value) ? value : "light";
  document.documentElement.dataset.theme = theme;
  for (const button of document.querySelectorAll("[data-theme-choice]")) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === theme));
  }
  // The sidebar Theme button is a plain light/dark switch; the sign-in page keeps the dialog.
  for (const button of document.querySelectorAll(".theme-launch:not([aria-haspopup])")) {
    button.setAttribute("aria-pressed", String(theme === "dark"));
    button.title = theme === "dark" ? "Theme: Dark" : "Theme: Light";
  }
}
applyTheme(store.get("router-mini-theme"));

const el = (tag, props = {}, ...children) => {
  const { dataset, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  Object.assign(node.dataset, dataset);
  for (const [name, value] of Object.entries(rest)) if (name.startsWith("aria-")) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

function initSelects(root = document) {
  const close = (except) => root.querySelectorAll(".custom-select.open").forEach((item) => {
    if (item === except) return;
    item.classList.remove("open");
    item.querySelector(".select-menu")?.setAttribute("hidden", "");
    item.querySelector(".select-trigger")?.setAttribute("aria-expanded", "false");
  });
  root.querySelectorAll(".custom-select").forEach((select) => {
    const trigger = select.querySelector(".select-trigger"), menu = select.querySelector(".select-menu");
    if (!trigger || !menu) return;
    if (select.dataset.initialized) return;
    select.dataset.initialized = "true";
    const options = () => [...menu.querySelectorAll('[role="option"]')].filter((option) => !option.disabled && option.getAttribute("aria-disabled") !== "true");
    const value = () => select.dataset.value || "";
    const pick = (option) => {
      if (!option || option.disabled || option.getAttribute("aria-disabled") === "true") return;
      select.dataset.value = option.dataset.value ?? "";
      select.value = select.dataset.value;
      const hidden = select.querySelector('input[type="hidden"]');
      if (hidden) hidden.value = select.dataset.value;
      trigger.textContent = option.textContent;
      menu.querySelectorAll('[role="option"]').forEach((item) => item.setAttribute("aria-selected", String(item === option)));
      select.dispatchEvent(new Event("change", { bubbles: true }));
      close();
      trigger.focus();
    };
    trigger.addEventListener("click", () => {
      const opening = !select.classList.contains("open");
      close(select);
      select.classList.toggle("open", opening);
      if (opening) menu.removeAttribute("hidden"); else menu.setAttribute("hidden", "");
      trigger.setAttribute("aria-expanded", String(opening));
      if (opening) options()[Math.max(0, options().findIndex((item) => item.dataset.value === value()))]?.focus();
    });
    trigger.addEventListener("keydown", (event) => { if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); if (!select.classList.contains("open")) trigger.click(); } });
    menu.addEventListener("keydown", (event) => {
      const list = options(), index = list.indexOf(document.activeElement);
      if (event.key === "Escape") { event.preventDefault(); close(); trigger.focus(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); list[(index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus(); }
      else if (event.key === "Home") { event.preventDefault(); list[0]?.focus(); }
      else if (event.key === "End") { event.preventDefault(); list.at(-1)?.focus(); }
      else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(document.activeElement); }
    });
    menu.addEventListener("click", (event) => pick(event.target.closest('[role="option"]')));
    menu.querySelectorAll('[role="option"]').forEach((option) => { option.tabIndex = -1; });
    menu.addEventListener("mouseover", (event) => { const option = event.target.closest('[role="option"]'); if (option && !option.disabled) option.focus(); });
    const selected = options().find((option) => option.dataset.value === value() && option.getAttribute("aria-selected") === "true");
    if (selected) trigger.textContent = selected.textContent;
    select.tabIndex = -1;
  });
  if (!document.__customSelectOutsideHandler) {
    document.__customSelectOutsideHandler = true;
    document.addEventListener("click", (event) => { if (!event.target.closest(".custom-select")) close(); });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const $ = (selector) => document.querySelector(selector);
  applyTheme(document.documentElement.dataset.theme);
  let modelSaveTimer;
  let modelSaveRequest = Promise.resolve();
  document.addEventListener("change", (event) => {
    const checkbox = event.target.closest(".models-form input[name=\"model\"]");
    if (!checkbox) return;
    clearTimeout(modelSaveTimer);
    modelSaveTimer = setTimeout(() => {
      const form = checkbox.form;
      const values = new FormData(form);
      modelSaveRequest = modelSaveRequest
        .then(() => fetch(form.action, { method: "POST", body: values }))
        .then((response) => { if (!response.ok) throw new Error(String(response.status)); })
        .then(() => {
          const count = form.querySelector(".models-count");
          if (count) {
            const boxes = [...form.querySelectorAll('input[name="model"]')];
            count.textContent = `${boxes.filter((box) => box.checked).length} of ${boxes.length} enabled`;
          }
          $("#result").textContent = "Models saved.";
        })
        .catch(() => { $("#result").textContent = "Could not save models."; });
    }, 180);
  });
  document.addEventListener("input", (event) => {
    const filter = event.target.closest(".model-filter");
    if (!filter) return;
    const query = filter.value.trim().toLowerCase();
    for (const row of filter.closest(".provider-card").querySelectorAll(".mrow")) row.hidden = !row.dataset.modelSearch.includes(query);
  });

  document.addEventListener("click", (event) => {
    const accountRow = event.target.closest(".account-row[data-test-account]");
    if (accountRow) {
      const card = accountRow.closest(".provider-card");
      card.dataset.testAccount = accountRow.dataset.testAccount;
      card.querySelectorAll(".account-row[data-test-account]").forEach((row) => row.setAttribute("aria-pressed", String(row === accountRow)));
      $("#result").textContent = `Model tests use @${accountRow.dataset.testAccount}.`;
    }
    const target = event.target.closest("button");
    if (!target) return;
    if (target.matches(".theme-launch[aria-haspopup]")) $("#themes").showModal();
    if (target.matches(".theme-launch:not([aria-haspopup])")) {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      applyTheme(next);
      store.set("router-mini-theme", next);
    }
    if (target.dataset.themeChoice) {
      applyTheme(target.dataset.themeChoice);
      store.set("router-mini-theme", target.dataset.themeChoice);
    }
    if (target.dataset.open) document.getElementById(target.dataset.open).showModal();
    if (target.dataset.comboRename) {
      const name = prompt(`Rename combo "${target.dataset.comboRename}"`, target.dataset.comboRename)?.trim();
      if (name && name !== target.dataset.comboRename) {
        fetch("/dashboard/combos", { method: "POST", body: new URLSearchParams({ action: "rename", name: target.dataset.comboRename, newName: name }) }).then((response) => { if (response.ok) location.reload(); });
      }
    }
    if (target.dataset.copyKey) navigator.clipboard.writeText(target.dataset.copyKey).then(() => { target.textContent = "Copied"; }).catch(() => { target.textContent = "Copy failed"; });
    if (target.dataset.comboDelete) target.closest(".combo-card")?.querySelector("form[data-confirm]")?.requestSubmit();
    if (target.dataset.providerAdd) {
      const form = target.closest(".provider-card")?.querySelector(".account-form");
      if (form) {
        form.hidden = !form.hidden;
        target.setAttribute("aria-expanded", String(!form.hidden));
        if (!form.hidden) form.querySelector('input[name="label"]')?.focus();
      }
    }
    if (target.id === "key-visibility") {
      const input = $("#secret");
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      target.textContent = show ? "Hide" : "Show";
      target.setAttribute("aria-label", show ? "Hide password" : "Show password");
    }
  });

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.matches("form[data-chatgpt-connect]")) {
      event.preventDefault();
      // Open a blank popup synchronously; redirect only to the trusted auth origin below.
      const popup = window.open("/dashboard/providers", "router-mini-chatgpt-login");
      const label = new FormData(form).get("label") || "chatgpt";
      const trusted = (value) => {
        try {
          if (typeof value !== "string" || !value.startsWith("https://")) return null;
          const url = new URL(value);
          if (url.protocol !== "https:" || url.hostname !== "auth.openai.com" || url.port || url.username || url.password) return null;
          return url.pathname === "/oauth/authorize" ? url.toString() : null;
        } catch {
          return null;
        }
      };
      fetch(`/dashboard/providers/chatgpt/connect?popup=1&label=${encodeURIComponent(label)}`)
        .then((response) => response.json())
        .then((data) => {
          const authorizeUrl = trusted(data.authorizeUrl);
          if (!authorizeUrl) throw new Error(data.error || "Could not start login");
          if (popup) popup.location.replace(authorizeUrl);
          window.location.assign(`/dashboard/providers?chatgpt_login=${encodeURIComponent(authorizeUrl)}`);
        })
        .catch(() => {
          if (popup) popup.close();
          window.location.assign("/dashboard/providers?error=Could%20not%20start%20ChatGPT%20login.");
        });
      return;
    }
    if (!form.dataset.confirm) return;
    event.preventDefault();
    const dialog = $("#confirm-dialog");
    $("#confirm-title").textContent = form.dataset.confirm;
    dialog.returnValue = "";
    dialog.onclose = () => { if (dialog.returnValue === "ok") form.submit(); };
    dialog.showModal();
  });

  const toggle = $("#sidebar-toggle");
  if (toggle) {
    const narrow = matchMedia("(max-width:640px)");
    const setSidebar = (compact) => {
      document.body.classList.toggle("sidebar-compact", compact);
      const label = compact ? "Expand sidebar" : "Collapse sidebar";
      toggle.setAttribute("aria-expanded", String(!compact));
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    };
    const initial = () => setSidebar(narrow.matches || store.get("router-mini-sidebar") === "compact");
    initial();
    narrow.addEventListener("change", initial);
    toggle.addEventListener("click", () => {
      const compact = !document.body.classList.contains("sidebar-compact");
      setSidebar(compact);
      if (!narrow.matches) store.set("router-mini-sidebar", compact ? "compact" : "wide");
    });
    // On a phone the sidebar is an overlay drawer: Escape and moving into the page close it.
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && narrow.matches && !document.body.classList.contains("sidebar-compact")) {
        setSidebar(true);
        toggle.focus();
      }
    });
    document.querySelector("main")?.addEventListener("focusin", () => {
      if (narrow.matches) setSidebar(true);
    });
  }

  initSelects();
  document.querySelectorAll(".route-picker").forEach(routePicker);
  document.addEventListener("click", testClick);
  if ($(".quota-grid") || $("[data-account-quota],[data-quota]")) {
    loadQuotas(false);
    $("#check-quota")?.addEventListener("click", () => loadQuotas(true));
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-quota-refresh]");
      if (!button) return;
      button.disabled = true;
      button.classList.add("is-loading");
      button.setAttribute("aria-busy", "true");
      button.closest("[data-quota-provider]")?.classList.remove("has-error");
      const id = button.dataset.quotaRefresh;
      loadQuotas(true, id).finally(() => {
        button.disabled = false;
        button.classList.remove("is-loading");
        button.removeAttribute("aria-busy");
        if (document.activeElement === document.body) document.querySelector(`[data-quota-refresh="${id}"]`)?.focus();
      });
    });
  }
  if ($("#playground-form")) playground();
  if ($("#graph")) routeMap();
  if ($("#traffic-bars")) traffic();
});

// Ordered route list (drag handle, up/down buttons) over a checkbox pool; the hidden "models" field holds one route per line.
function routePicker(root) {
  const field = root.querySelector('input[name="models"]');
  const list = root.querySelector(".route-list");
  const boxes = [...root.querySelectorAll("input[data-route]")];
  let routes = field.value.split("\n").map((line) => line.trim()).filter(Boolean);
  let dragFrom = -1;
  const move = (from, to) => {
    if (to < 0 || to >= routes.length || from === to) return;
    routes.splice(to, 0, routes.splice(from, 1)[0]);
    render(to);
  };
  const button = (text, label, onclick, disabled) => {
    const b = el("button", { type: "button", textContent: text, onclick });
    b.setAttribute("aria-label", label);
    b.disabled = Boolean(disabled);
    return b;
  };
  function render(focusIndex) {
    field.value = routes.join("\n");
    for (const box of boxes) box.checked = routes.includes(box.dataset.route);
    for (const option of menu?.querySelectorAll('[role="option"]') || []) option.disabled = routes.includes(option.dataset.value);
    list.replaceChildren(
      ...routes.map((route, i) => {
        const li = el("li", { className: "seat-row" });
        const grip = el("span", { className: "grip", textContent: "⋮⋮", title: "Drag to reorder", draggable: true });
        const baseRoute = route.split("@")[0];
        const box = boxes.find((item) => item.dataset.route.split("@")[0] === baseRoute);
        const account = route.includes("@") ? `@${route.split("@").at(-1)}` : "Any account";
        const modelId = route.split("/").slice(1).join("/").split("@")[0];
        li.append(grip, el("span", { className: "num", textContent: String(i + 1) }), el("span", { className: "seat-name" }, el("b", { textContent: modelId }), el("small", { textContent: box?.dataset.provider || route.split("/")[0] })), el("span", { className: "seat-account", textContent: account }), button("Remove", `Remove ${route}`, () => { routes.splice(i, 1); render(); }));
        grip.addEventListener("dragstart", (event) => { dragFrom = i; li.classList.add("dragging"); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", route); });
        li.addEventListener("dragend", () => li.classList.remove("dragging"));
        li.addEventListener("dragover", (event) => { event.preventDefault(); li.classList.add("over"); });
        li.addEventListener("dragleave", () => li.classList.remove("over"));
        li.addEventListener("drop", (event) => { event.preventDefault(); move(dragFrom, i); });
        return li;
      }),
    );
    if (focusIndex !== undefined) {
      const buttons = list.children[focusIndex]?.querySelectorAll("button");
      (buttons?.[focusIndex === 0 ? 1 : 0] || buttons?.[0])?.focus();
    }
  }
  const select = root.querySelector(".seat-model"), menu = select?.querySelector(".select-menu");
  if (select && menu) {
    menu.replaceChildren(...boxes.map((box) => {
      const option = el("button", { type: "button", role: "option", textContent: `${box.dataset.route.split("/").slice(1).join("/").split("@")[0]} · ${box.dataset.provider}` });
      option.dataset.value = box.dataset.route;
      option.disabled = routes.includes(box.dataset.route);
      return option;
    }));
    menu.querySelectorAll('[role="option"]').forEach((option) => { option.tabIndex = -1; });
    const trigger = select.querySelector(".select-trigger");
    const placeholder = trigger.textContent;
    select.addEventListener("change", () => { trigger.textContent = placeholder; });
    root.querySelector(".seat-add-button").addEventListener("click", () => {
      const route = select.dataset.value;
      if (!route || routes.includes(route)) return;
      routes.push(route);
      select.dataset.value = "";
      const hidden = select.querySelector('input[type="hidden"]');
      if (hidden) hidden.value = "";
      select.querySelector(".select-trigger").textContent = "Choose an enabled model";
      render();
    });
  }
  for (const box of boxes) {
    box.addEventListener("change", () => {
      const route = box.dataset.route;
      routes = box.checked ? [...routes, route] : routes.filter((item) => item !== route);
      render();
    });
  }
  const filter = root.querySelector(".route-filter");
  if (filter) filter.addEventListener("input", () => {
    const term = filter.value.trim().toLowerCase();
    for (const group of root.querySelectorAll(".route-group")) {
      let shown = 0;
      for (const option of group.querySelectorAll(".route-option")) {
        const hit = !term || option.textContent.toLowerCase().includes(term);
        option.hidden = !hit;
        if (hit) shown++;
      }
      group.hidden = !shown;
      if (term && shown) group.open = true;
    }
  });
  // Enter in the filter must not submit the form.
  filter?.addEventListener("keydown", (event) => { if (event.key === "Enter") event.preventDefault(); });
  render();
  const form = root.closest("form");
  if (form?.querySelector('input[name="name"]')?.value) {
    let timer;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fetch(form.action, { method: "POST", body: new FormData(form) }), 250);
    };
    root.addEventListener("click", (event) => { if (event.target.closest(".seat-row button, .seat-add-button")) save(); });
    list.addEventListener("drop", save);
  }
}

// Provider "Test key" / "Test" buttons: one POST per click, result shown next to the button.
async function testClick(event) {
  const button = event.target.closest?.("button[data-test]");
  if (!button) return;
  const out = button.parentElement.querySelector(".test-out");
  const params = new URLSearchParams({ kind: button.dataset.test, provider: button.dataset.provider });
  if (button.dataset.model) params.set("model", button.dataset.model);
  const card = button.closest(".provider-card, .expand");
  const pick = card?.querySelector('[data-test-account][aria-pressed="true"]') || card?.querySelector("[data-test-account]");
  const account = button.dataset.account ?? card?.dataset.testAccount ?? pick?.dataset.testAccount;
  if (account) params.set("account", account);
  button.disabled = true;
  out.textContent = "Testing…";
  out.className = "test-out";
  try {
    const response = await fetch("/dashboard/providers/test", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: params });
    const result = await response.json();
    out.textContent = `${result.ok ? "✓" : "×"} ${result.message || ""}${result.ms ? ` · ${result.ms} ms` : ""}`;
    out.className = `test-out ${result.ok ? "ok" : "bad"}`;
  } catch {
    out.textContent = "× Network error";
    out.className = "test-out bad";
  }
  button.disabled = false;
}

function quotaText(q) {
  const n = (v) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const money = (v) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (q.isBalance) return q.currency ? `${q.currency} ${money(q.remaining)} left` : `${n(q.remaining)} credits left`;
  if (q.percent || q.name === "Weekly limit") return `${n(q.used)}% used`;
  return `${n(q.used)} / ${n(q.total)} used`;
}

function absoluteResetText(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? `Resets ${new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}` : "";
}

function resetText(value, now = Date.now()) {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time <= now) return "";
  const minutes = Math.floor((time - now) / 60000);
  if (minutes < 24 * 60) return `Resets in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `Resets ${new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
}

function quotaDisplayText(q) {
  const empty = !q.isBalance && q.total > 0 && q.used >= q.total;
  const value = empty ? `0 / ${q.total} left` : quotaText(q);
  const reset = resetText(q.resetAt);
  return { text: `${value}${reset ? ` · ${reset}` : ""}`, empty };
}

let quotaTimer = null;

async function loadQuotas(refresh, provider = "all") {
  const result = document.getElementById("result");
  const button = document.getElementById("check-quota");
  const grids = [...document.querySelectorAll(".quota-grid")];
  const cells = [...document.querySelectorAll("[data-quota],[data-account-quota]")];
  if (provider === "all") clearTimeout(quotaTimer);
  if (refresh) result.textContent = "Checking balances…";
  button?.setAttribute("disabled", "");
  let payload;
  try {
    const response = await fetch(`/dashboard/quotas${refresh ? `?refresh=1&provider=${encodeURIComponent(provider)}` : ""}`);
    if (!response.ok) throw new Error(String(response.status));
    payload = await response.json();
  } catch {
    result.textContent = "Balance check failed.";
    if (provider === "all") {
      for (const grid of grids) {
        grid.removeAttribute("aria-busy");
        grid.replaceChildren(el("p", { className: "empty", textContent: "Balance check failed." }));
      }
      for (const cell of cells) { cell.className = ""; cell.textContent = "unavailable"; }
    } else {
      const card = document.querySelector(`[data-quota-provider="${provider}"]`);
      card?.classList.add("has-error");
      card?.querySelector(".quota-error")?.remove();
      card?.append(el("small", { className: "quota-error", textContent: "Refetch failed. Try again." }));
    }
    button?.removeAttribute("disabled");
    return;
  }
  const quotas = payload.quotas || [];
  const selectedQuota = provider === "all" ? null : quotas.find((item) => item.provider === provider);
  if (!payload.enabled) {
    for (const grid of grids) {
      grid.removeAttribute("aria-busy");
      grid.replaceChildren(
        el("p", { className: "empty" }, "Balance checks are off. ", el("a", { href: "/dashboard/providers", textContent: "Turn them on in Providers" })),
      );
    }
    for (const cell of cells) {
      cell.className = "";
      cell.textContent = "off";
    }
    if (refresh) result.textContent = "Balance checks are off.";
    return;
  }
  if (refresh) result.textContent = "Balances updated.";

  // Render each available account's own quota rows; never invent missing balances.
  const accountRows = (accounts) => accounts.map((account) => {
    const row = el("div", { className: "quota-account" });
    const label = account.label ? `@${account.label}` : "Account";
    row.append(el("b", { textContent: label }));
    if (!account.ok) { row.append(el("small", { textContent: account.message || "Unavailable" })); return row; }
    const quotas = account.quotas || [];
    if (!quotas.length) { row.append(el("small", { textContent: "No quota data." })); return row; }
    const windows = quotas.length > 1 && quotas.every((item) => item.percent) ? quotas : [quotas.find((item) => item.isBalance) || quotas.reduce((best, item) => !best || item.used / (item.total || 1) > best.used / (best.total || 1) ? item : best, null)];
    for (const quota of windows) {
      const { text, empty } = quotaDisplayText(quota);
      const windowText = windows.length > 1 ? `${quota.name} · ${quota.used}% used${absoluteResetText(quota.resetAt) ? ` · ${absoluteResetText(quota.resetAt)}` : ""}` : text;
      const line = el("div", { className: "quota-account-window" }, el("small", { className: empty ? "quota-empty" : "", textContent: windowText }));
      if (quota.total > 0) line.append(el("meter", { max: quota.total, value: quota.isBalance ? quota.remaining : quota.used, "aria-label": `${label} ${quota.name}: ${quotaText(quota)}` }));
      row.append(line);
    }
    return row;
  });
  const withAccounts = (node, quota) => { node.append(...accountRows(quota.accounts || [])); return node; };
  const card = (quota) => {
    const accountCount = quota.accounts?.length || 0;
    const node = el("article", { className: "quota-card", dataset: { quotaProvider: quota.provider } }, el("header", { className: "quota-head" }, el("h3", { textContent: quota.name }), el("small", { textContent: accountCount ? `${accountCount} ${accountCount === 1 ? "account" : "accounts"}` : "No accounts" }), el("button", { type: "button", className: "quota-refresh", dataset: { quotaRefresh: quota.provider }, "aria-label": `Refresh ${quota.name} balance`, title: `Refresh ${quota.name} balance`, textContent: "↻" })));
    if (!accountCount) node.append(el("small", { textContent: "Add an API key in Providers to see limits." }));
    return withAccounts(node, quota);
  };
  for (const grid of grids) {
    if (selectedQuota && !grid.querySelector(`[data-quota-provider="${provider}"]`)) continue;
    grid.removeAttribute("aria-busy");
    if (grid.closest(".usage-quota")) {
      const providers = ["commandcode", "opencode-go", "deepseek", "openrouter", "chatgpt"];
      if (selectedQuota) providers.splice(0, providers.length, provider);
      const cards = providers.map((provider) => {
        const quota = quotas.find((item) => item.provider === provider);
        const account = quota?.accounts?.find((item) => item.ok) || quota?.accounts?.[0];
        const q = account?.quotas?.find((item) => item.isBalance) || account?.quotas?.reduce((best, item) => !best || item.used / (item.total || 1) > best.used / (best.total || 1) ? item : best, null);
        const status = account?.ok ? "Connected" : provider === "openrouter" && !account ? "Key required" : account?.message || "Unavailable";
        const windows = account?.ok && account.quotas?.length > 1 && account.quotas.every((item) => item.percent) ? account.quotas : null;
        const display = q && account?.ok ? quotaDisplayText(q) : null;
        const value = display?.text.split(" · Resets")[0] || "Unavailable";
        const reset = display && display.text !== value ? display.text.slice(value.length + 3) : "";
        const node = el("article", { className: `quota-card usage-quota-card${display?.empty ? " is-empty" : ""}${windows ? " has-windows" : ""}${!account?.ok ? " is-unavailable" : ""}`, dataset: { quotaProvider: provider } }, el("h3", { textContent: quota?.name || provider }), el("button", { type: "button", className: "quota-refresh", dataset: { quotaRefresh: provider }, "aria-label": `Refresh ${quota?.name || provider} balance`, title: `Refresh ${quota?.name || provider} balance`, textContent: "↻" }), el("small", { textContent: windows ? status : `${q?.name || "Credits"} · ${status}` }));
        if (windows) {
          for (const window of windows) {
            const text = quotaDisplayText(window).text;
            const reset = absoluteResetText(window.resetAt);
            const line = el("div", { className: "usage-quota-window" }, el("small", { textContent: `${window.name} · ${window.used}% used` }));
            if (window.total > 0) line.append(el("meter", { max: window.total, value: window.used, "aria-label": `${window.name}: ${text}` }));
            if (reset) line.append(el("small", { className: "quota-reset", textContent: reset, title: reset }));
            node.append(line);
          }
        } else {
          node.append(el("strong", { textContent: value, title: display?.text || value }));
          if (q?.total > 0) node.append(el("meter", { max: q.total, value: q.isBalance ? q.remaining : q.used, "aria-label": `${quota.name}: ${quotaDisplayText(q).text}` }));
          if (reset) node.append(el("small", { className: "quota-reset", textContent: reset, title: reset }));
        }
        return node;
      });
      if (selectedQuota) {
        const old = grid.querySelector(`[data-quota-provider="${provider}"]`);
        const next = cards[0];
        old?.replaceWith(next);
      } else grid.replaceChildren(...cards);
    } else if (selectedQuota) {
      const old = grid.querySelector(`[data-quota-provider="${provider}"]`);
      if (old) old.replaceWith(card(selectedQuota));
    } else grid.replaceChildren(...quotas.map(card));
  }
  for (const cell of cells) {
    if (cell.dataset.accountQuota) {
      const [provider, label] = cell.dataset.accountQuota.split("|");
      if (selectedQuota && provider !== selectedQuota.provider) continue;
      const quota = quotas.find((item) => item.provider === provider);
      const account = quota?.accounts?.find((item) => item.label === label) || (quota && !quota.accounts ? { label, ...quota } : null);
      cell.textContent = account?.ok && account.quotas?.length ? quotaDisplayText(account.quotas.find((item) => item.isBalance) || account.quotas[0]).text : account?.message || "unavailable";
      continue;
    }
    const quota = quotas.find((item) => item.provider === cell.dataset.quota);
    if (selectedQuota && cell.dataset.quota !== provider) continue;
    if (quota?.accounts) {
      cell.className = "";
      cell.textContent = `${quota.accounts.length} accounts`;
      continue;
    }
    // A balance comes first; for windowed limits show the fullest one, which is what blocks requests.
    let q = quota?.ok ? quota.quotas?.[0] : null;
    if (q && !q.isBalance) q = quota.quotas.reduce((a, b) => (b.used / b.total > a.used / a.total ? b : a));
    cell.className = "";
    cell.textContent = !q ? "unavailable" : `${quotaDisplayText(q).text}${q.isBalance ? "" : ` (${q.name})`}`;
  }
  button?.removeAttribute("disabled");
  const note = document.getElementById("quota-updated");
  const seconds = Math.max(15, Number(payload.intervalSeconds) || 60);
  if (note) {
    note.textContent = `Updated ${new Date(payload.fetchedAt).toLocaleTimeString("en-US")} · cached for ${seconds} seconds.`;
  }
  const schedule = () => {
    quotaTimer = setTimeout(() => (document.hidden ? schedule() : loadQuotas(false)), seconds * 1000);
  };
  if (provider === "all") schedule();
}

function playground() {
  const form = document.getElementById("playground-form");
  const prompt = document.getElementById("playground-prompt");
  const send = form.querySelector('button[type="submit"]');
  const stop = document.getElementById("playground-stop");
  const panel = document.getElementById("playground-result");
  const status = document.getElementById("playground-status");
  const answer = document.getElementById("playground-answer");
  const skeleton = document.getElementById("playground-skeleton");
  const result = document.getElementById("result");
  const meta = {
    provider: document.getElementById("meta-provider"),
    fallback: document.getElementById("meta-fallback"),
    latency: document.getElementById("meta-latency"),
    tokens: document.getElementById("meta-tokens"),
  };
  const setStatus = (text) => {
    status.hidden = !text;
    status.textContent = text || "";
  };
  const resetMeta = () => {
    for (const node of Object.values(meta)) node.textContent = "—";
  };
  const showMeta = (info) => {
    meta.provider.textContent = info.providerName || info.provider || "—";
    meta.fallback.textContent = info.fallback ? `Yes · attempt ${info.attempt} of ${info.attempts}` : "No";
    meta.latency.textContent = `${Number(info.ms).toLocaleString("en-US")} ms`;
    meta.tokens.textContent = usageText(info.usage);
  };
  const usageText = (usage) =>
    usage
      ? `${Number(usage.prompt_tokens || 0).toLocaleString("en-US")} in / ${Number(usage.completion_tokens || 0).toLocaleString("en-US")} out`
      : "—";
  const effortChoices = [...form.querySelectorAll('input[name="effort-choice"]')];
  const selectEffort = (choice) => {
    form.elements.effort.value = choice.value;
    for (const item of effortChoices) item.setAttribute("aria-pressed", String(item === choice));
  };
  effortChoices.forEach((choice) => choice.addEventListener("change", () => selectEffort(choice)));
  const selectedEffort = effortChoices.find((choice) => choice.checked) || effortChoices.find((choice) => choice.value === "");
  if (selectedEffort) { selectedEffort.checked = true; selectEffort(selectedEffort); }

  let controller = null;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (controller) return;
    const text = prompt.value.trim();
    if (!text) return;
    controller = new AbortController();
    result.textContent = "";
    answer.textContent = "";
    answer.classList.add("streaming");
    resetMeta();
    panel.hidden = false;
    skeleton.hidden = false;
    setStatus("Streaming");
    send.disabled = true;
    stop.hidden = false;
    const started = performance.now();
    let usage = null;
    let received = false;
    let streamError = null;
    try {
      const response = await fetch("/dashboard/playground/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: form.querySelector('input[name="model"]').value, effort: form.elements.effort.value, prompt: text }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error?.message || `Request failed (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let chunk;
          try {
            chunk = JSON.parse(payload);
          } catch {
            continue;
          }
          if (chunk.router_mini) {
            showMeta(chunk.router_mini);
            continue;
          }
          if (chunk.error) {
            streamError = chunk.error.message || "Upstream error";
            break;
          }
          if (chunk.usage) usage = chunk.usage;
          const delta = chunk.choices?.[0]?.delta;
          const content = typeof delta?.content === "string" ? delta.content : "";
          if (content) {
            if (!received) {
              received = true;
              skeleton.hidden = true;
            }
            answer.textContent += content;
          }
        }
        if (streamError) break;
      }
      if (streamError) throw new Error(streamError);
      skeleton.hidden = true;
      if (usage && meta.tokens.textContent === "—") meta.tokens.textContent = usageText(usage);
      if (meta.latency.textContent === "—") meta.latency.textContent = `${Math.round(performance.now() - started)} ms`;
      setStatus("Done");
    } catch (error) {
      if (error.name === "AbortError") {
        setStatus("Stopped");
      } else {
        result.textContent = error.message;
        setStatus("Error");
      }
    } finally {
      controller = null;
      send.disabled = false;
      stop.hidden = true;
      answer.classList.remove("streaming");
      skeleton.hidden = true;
    }
  });
  stop.addEventListener("click", () => controller?.abort());
}

const CLIENTS = ["pi", "omp", "opencode", "other"];
function clientKey(label) { return CLIENTS.includes(label) ? label : "other"; }

// Activity rows mirror the server-rendered ones: provider · status, then model · account · outcome.
function attemptText(event) {
  const model = event.model ? `${event.model}${event.account ? ` · @${event.account}` : ""} · ` : "";
  return model + (event.type === "success" ? "Succeeded" : "Failed attempt");
}

// Union of everything in flight (or just finished), per edge. Each client edge sees only its own requests.
function routeState(requests) {
  const rank = { active: 1, ok: 1, limited: 2, failed: 3 };
  const state = {};
  const paint = (name, status, moving, reverse) => {
    const edge = (state[name] ||= { status: "", moving: false, reverse: false });
    if ((rank[status] || 0) >= (rank[edge.status] || 0)) edge.status = status;
    if (moving) Object.assign(edge, { moving, reverse });
  };
  for (const request of requests) {
    paint(request.client, request.failed ? "failed" : request.done ? "ok" : "active", !request.failed, request.done);
    for (const [provider, info] of request.providers) paint(provider, info.status, info.moving, info.reverse);
  }
  return state;
}

function routeMap() {
  const graph = document.getElementById("graph");
  const nodes = Object.fromEntries([...graph.querySelectorAll("[data-node]")].map((node) => [node.dataset.node, node]));
  const names = Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, node.querySelector("b").textContent]));
  const idle = Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, node.querySelector("small").textContent]));
  const providerIds = Object.keys(nodes).filter((id) => id !== "router" && !CLIENTS.includes(id));
  const ns = "http://www.w3.org/2000/svg";
  const canvas = document.createElementNS(ns, "svg");
  canvas.classList.add("route-edges");
  canvas.setAttribute("aria-hidden", "true");
  graph.prepend(canvas);
  const lane = graph.querySelector(".client-lane > div");
  const edges = new Map();
  const addEdge = (name) => {
    const base = document.createElementNS(ns, "path");
    const flow = document.createElementNS(ns, "path");
    base.classList.add("route-edge");
    flow.classList.add("route-flow");
    canvas.append(base, flow);
    edges.set(name, { base, flow });
  };
  for (const name of [...CLIENTS.filter((id) => nodes[id]), ...providerIds]) addEdge(name);
  // Clients leave from their right edge into the router's left edge; the router leaves from its right edge to each provider's left edge.
  function draw() {
    const box = graph.getBoundingClientRect();
    const point = (node, side) => {
      const rect = node.getBoundingClientRect();
      return [rect[side] - box.left, rect.top + rect.height / 2 - box.top];
    };
    for (const [name, { base, flow }] of edges) {
      const inbound = CLIENTS.includes(name);
      const [x, y] = point(inbound ? nodes[name] : nodes.router, "right");
      const [ex, ey] = point(inbound ? nodes.router : nodes[name], "left");
      const middle = (x + ex) / 2;
      const d = `M ${x} ${y} C ${middle} ${y} ${middle} ${ey} ${ex} ${ey}`;
      base.setAttribute("d", d);
      flow.setAttribute("d", d);
    }
  }
  const resizer = new ResizeObserver(draw);
  resizer.observe(graph);
  for (const node of Object.values(nodes)) resizer.observe(node);
  window.addEventListener("resize", draw, { passive: true });

  // Unknown clients get their fallback node only while they send traffic.
  const addFallback = () => {
    if (nodes.other) return;
    const node = el("div", { className: "journey-node" }, el("b", { textContent: "client" }), el("small", { textContent: "Idle" }));
    node.dataset.node = "other";
    lane.append(node);
    nodes.other = node;
    names.other = "client";
    idle.other = "Idle";
    addEdge("other");
    resizer.observe(nodes.other);
    draw();
  };
  const dropFallback = () => {
    if (!nodes.other || [...live.values()].some((request) => request.client === "other")) return;
    const edge = edges.get("other");
    edge.base.remove();
    edge.flow.remove();
    edges.delete("other");
    resizer.unobserve(nodes.other);
    nodes.other.remove();
    delete nodes.other;
    delete names.other;
    delete idle.other;
    draw();
  };

  // One entry per request.
  const live = new Map();
  function render() {
    const state = routeState(live.values());
    const busy = [...live.values()].some((request) => !request.done);
    for (const [name, { base, flow }] of edges) {
      const { status = "", moving = false, reverse = false } = state[name] || {};
      base.setAttribute("class", "route-edge " + status);
      flow.setAttribute("class", "route-flow " + status + (moving ? " moving" : "") + (reverse ? " reverse" : ""));
      nodes[name].classList.toggle("routing-active", moving);
      nodes[name].dataset.state = status;
    }
    nodes.router.classList.toggle("routing-active", busy);
    // the hub takes the worst outcome among the requests still on the map
    const states = [...live.values()].map((request) => (request.failed ? "failed" : request.done ? "ok" : "active"));
    nodes.router.dataset.state = ["failed", "active", "ok"].find((s) => states.includes(s)) || "";
  }

  const output = document.getElementById("route-state");
  const detail = document.getElementById("route-detail");
  const activity = document.getElementById("activity");
  const label = (node, text, className = "") => {
    const small = node.querySelector("small");
    small.textContent = text;
    small.className = className;
  };
  const say = (title, text, className = "") => {
    output.textContent = title;
    output.className = className;
    detail.textContent = text;
  };

  function log(icon, color, name, status, summary, ts) {
    document.getElementById("activity-empty")?.remove();
    const time = new Date(ts);
    activity.prepend(el("li", {},
      el("span", { className: color, textContent: icon }),
      el("div", {}, el("b", { textContent: `${name} ` }, el("span", { className: "mono", textContent: `· ${status}` })), el("small", { textContent: summary })),
      el("time", { dateTime: time.toISOString(), textContent: time.toLocaleTimeString("en-GB", { timeZone: "UTC" }) })));
    while (activity.children.length > 7) activity.lastElementChild.remove();
  }

  function handle(event) {
    let request = live.get(event.id);
    if (!request) live.set(event.id, (request = { client: clientKey(event.client), providers: new Map(), path: [], done: false }));
    clearTimeout(request.timer);
    const name = names[event.provider] || "router-mini";
    const from = names[request.client];
    document.getElementById("route-id").textContent = "#" + String(event.id).padStart(3, "0");
    if (event.type === "start") {
      if (request.client === "other") addFallback();
      label(nodes[request.client], "Sending");
      say("Request received", `${from} → router-mini`);
    } else if (event.type === "provider") {
      request.providers.set(event.provider, { status: "active", moving: true });
      label(nodes[event.provider], "Sending request");
      say(request.path.length ? "Fallback in progress" : "Sending request", [...request.path, `router-mini → ${name}`].join(" → "));
    } else if (event.type === "fallback") {
      const limited = event.status === 429;
      request.providers.set(event.provider, { status: limited ? "limited" : "failed" });
      request.path.push(`${name} ${event.status}`);
      label(nodes[event.provider], `${event.status} ${limited ? "Limit" : "Error"}`, "warning");
      say("Fallback in progress", request.path.join(" → "), "warning");
      log("×", "error", name, event.status, attemptText(event), event.ts);
    } else {
      const ok = event.type === "success";
      request.done = true;
      request.failed = !ok;
      if (event.provider) {
        request.providers.set(event.provider, { status: ok ? "ok" : "failed", moving: ok, reverse: true });
        label(nodes[event.provider], ok ? "200 OK" : `${event.status} Error`, ok ? "good" : "error");
      }
      const title = ok ? (request.path.length ? "Fallback success" : "Success") : "Request failed";
      const last = event.provider ? [`${name} ${event.status}`] : [];
      say(title, [...request.path, ...last].join(" → "), ok ? "good" : "error");
      log(ok ? "✓" : "×", ok ? "good" : "error", name, event.status, attemptText(event), event.ts);
      request.timer = setTimeout(() => {
        live.delete(event.id);
        for (const id of providerIds) {
          if (![...live.values()].some((other) => other.providers.has(id))) label(nodes[id], idle[id]);
        }
        for (const id of CLIENTS) {
          if (![...live.values()].some((other) => other.client === id)) label(nodes[id], idle[id]);
        }
        dropFallback();
        render();
      }, 5000);
    }
    render();
  }

  // The map foot carries the stream state, so no header bar is needed.
  let reconnecting = false;
  const source = new EventSource("/dashboard/events");
  source.onopen = () => {
    if (!reconnecting) return;
    reconnecting = false;
    say("Waiting for requests", "");
  };
  source.onerror = () => {
    reconnecting = true;
    say("Reconnecting", "Stream disconnected — retrying", "warning");
    for (const request of live.values()) clearTimeout(request.timer);
    live.clear();
    for (const id of [...CLIENTS, ...providerIds].filter((id) => nodes[id])) label(nodes[id], idle[id]);
    document.getElementById("route-id").textContent = "";
    render();
  };
  source.onmessage = (message) => {
    try {
      handle(JSON.parse(message.data));
    } catch {
      // A malformed frame is dropped; the stream keeps going.
    }
  };
}

// Hourly provider attempts, drawn from server-rendered buckets (UTC); the select picks how many hours to show.
function providerAttemptScale(buckets) {
  const max = Math.max(0, ...buckets.map((bucket) => bucket.ok + bucket.failed));
  const axisMax = Math.max(18, Math.ceil(max / 3) * 3);
  const step = axisMax / 3;
  return { axis: [axisMax, step * 2, step, 0], heights: buckets.map(({ ok, failed }) => ({ ok: (ok / axisMax) * 100, failed: (failed / axisMax) * 100 })) };
}

function traffic() {
  const root = document.getElementById("traffic-bars");
  const select = document.getElementById("chart-period");
  const summary = document.getElementById("traffic-summary");
  let all = [];
  try {
    all = JSON.parse(root.dataset.buckets || "[]");
  } catch {
    // Server-rendered buckets are the only source; a bad payload just draws nothing.
  }
  const draw = () => {
    const buckets = all.slice(-Number(select.dataset.value));
    const total = buckets.reduce((n, b) => n + b.ok + b.failed, 0);
    const failed = buckets.reduce((n, b) => n + b.failed, 0);
    summary.textContent = total ? `${total} attempts · ${failed} failed · UTC` : "No attempts in this period";
    const { axis: ticks, heights } = providerAttemptScale(buckets);
    const axis = el("div", { className: "traffic-axis mono" }, ...ticks.map((v) => el("span", { textContent: String(v) })));
    axis.setAttribute("aria-hidden", "true");
    // 24 columns are too narrow for a label each; keep at most eight so 390px stays legible.
    const labelEvery = Math.ceil(buckets.length / 8);
    const columns = el("div", { className: "traffic-columns" }, ...buckets.map((b, i) => {
      const stack = el("div", { className: "traffic-stack" });
      stack.append(el("i", { style: `height:${heights[i].ok}%` }), el("i", { className: "failed", style: `height:${heights[i].failed}%` }));
      const label = i % labelEvery === 0 ? b.hour : "";
      return el("div", { className: "traffic-bucket", title: `${b.hour} UTC · ${b.ok} succeeded · ${b.failed} failed` }, stack, el("time", { textContent: label }));
    }));
    const plot = el("div", { className: "traffic-plot" }, axis, columns);
    plot.setAttribute("aria-hidden", "true");
    const table = el("table", {},
      el("thead", {}, el("tr", {}, ...["Hour (UTC)", "Succeeded", "Failed"].map((t) => el("th", { scope: "col", textContent: t })))),
      el("tbody", {}, ...buckets.map((b) => el("tr", {}, el("td", { textContent: b.hour }), el("td", { textContent: String(b.ok) }), el("td", { textContent: String(b.failed) })))));
    table.setAttribute("aria-label", "Provider attempts by hour");
    const open = root.querySelector("details")?.open;
    root.replaceChildren(plot, el("details", { open }, el("summary", { textContent: "View hourly counts" }), table));
  };
  select.addEventListener("change", draw);
  draw();
}
