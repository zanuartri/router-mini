export function initSelects(root = document) {
  const close = (except) => root.querySelectorAll(".custom-select.open").forEach((item) => {
    if (item === except) return;
    item.classList.remove("open");
    item.querySelector(".select-menu")?.setAttribute("hidden", "");
    item.querySelector(".select-trigger")?.setAttribute("aria-expanded", "false");
  });
  root.querySelectorAll(".custom-select").forEach((select) => {
    if (select.dataset.initialized) return;
    select.dataset.initialized = "true";
    const trigger = select.querySelector(".select-trigger");
    const menu = select.querySelector(".select-menu");
    if (!trigger || !menu) return;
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
    trigger.addEventListener("keydown", (event) => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        if (!select.classList.contains("open")) trigger.click();
      }
    });
    menu.addEventListener("keydown", (event) => {
      const list = options();
      const index = list.indexOf(document.activeElement);
      if (event.key === "Escape") { event.preventDefault(); close(); trigger.focus(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); list[(index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus(); }
      else if (event.key === "Home") { event.preventDefault(); list[0]?.focus(); }
      else if (event.key === "End") { event.preventDefault(); list.at(-1)?.focus(); }
      else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(document.activeElement); }
    });
    menu.addEventListener("click", (event) => pick(event.target.closest('[role="option"]')));
    menu.querySelectorAll('[role="option"]').forEach((option) => { option.tabIndex = -1; });
    menu.addEventListener("mouseover", (event) => {
      const option = event.target.closest('[role="option"]');
      if (option && !option.disabled) option.focus();
    });
    const selected = [...menu.querySelectorAll('[role="option"]')].find((option) => option.dataset.value === value() && option.getAttribute("aria-selected") === "true");
    if (selected) trigger.textContent = selected.textContent;
    select.tabIndex = -1;
  });
  if (!document.__customSelectOutsideHandler) {
    document.__customSelectOutsideHandler = true;
    document.addEventListener("click", (event) => { if (!event.target.closest(".custom-select")) close(); });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
  }
}
