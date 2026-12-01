// Player-sheet settings: assists and tracking the player can switch on or off. Kept in this
// browser, for every character. Other modules read them with sheetSettings.get(name) and
// listen for "sheet-settings-change".
const sheetSettings = (() => {
  const KEY = "aurora-sheet-settings-v1";
  const DEFAULTS = {trackActions: true, trackActionsSolo: false, autoRollArea: false, concentrationReminder: true, autoAcceptOffers: false, rollDeathSaves: false, rollConcentration: false, turnChime: false};
  let values = {...DEFAULTS};
  try { Object.assign(values, JSON.parse(localStorage.getItem(KEY)) || {}); } catch {}
  const status = document.getElementById("sheet-settings-status");
  const inputs = [...document.querySelectorAll("[data-sheet-setting]")];
  function render() {
    for (const input of inputs) input.checked = Boolean(values[input.dataset.sheetSetting]);
  }
  for (const input of inputs) {
    input.addEventListener("change", () => {
      values[input.dataset.sheetSetting] = input.checked;
      try {
        localStorage.setItem(KEY, JSON.stringify(values));
        status.textContent = "Saved.";
      } catch {
        status.textContent = "Browser storage is unavailable. This applies to this tab.";
      }
      document.dispatchEvent(new Event("sheet-settings-change"));
      // Option availability depends on turn tracking, so redraw the sheet.
      document.dispatchEvent(new Event("preview-encounter-change"));
    });
  }
  // Choices (R103): a select whose value is kept as a string, such as the map outline colour.
  const choices = [...document.querySelectorAll("[data-sheet-choice]")];
  function swatch(select) {
    const box = select.parentElement.querySelector(".outline-swatch");
    if (box) { box.style.background = select.value || "transparent"; box.classList.toggle("is-auto", !select.value); }
  }
  for (const select of choices) {
    const name = select.dataset.sheetChoice;
    if (typeof values[name] === "string" && [...select.options].some(o => o.value === values[name])) select.value = values[name];
    swatch(select);
    select.addEventListener("change", () => {
      values[name] = select.value;
      swatch(select);
      try {
        localStorage.setItem(KEY, JSON.stringify(values));
        status.textContent = "Saved. It applies to templates you place from now on.";
      } catch {
        status.textContent = "Browser storage is unavailable. This applies to this tab.";
      }
      document.dispatchEvent(new Event("sheet-settings-change"));
    });
  }
  render();
  return {
    get: (name) => Boolean(values[name] ?? DEFAULTS[name]),
    choice: (name) => (typeof values[name] === "string" ? values[name] : ""),
  };
})();
