// Progressive enhancement for habicli.cc: command switcher and clipboard copy.
// The page remains fully readable and selectable with JavaScript disabled.
(function () {
  const COMMANDS = {
    curl: "curl -fsSL https://habicli.cc/install.sh | bash",
    source: "git clone https://github.com/joshuagemvicente/habi && cd habi && bun install && bun add -g .",
  };

  function wireCopyButton(button, getText) {
    let timer;
    button.addEventListener("click", async () => {
      const value = getText();
      try {
        await navigator.clipboard.writeText(value);
        button.textContent = "Copied";
        button.dataset.copied = "true";
        clearTimeout(timer);
        timer = setTimeout(() => {
          button.textContent = "Copy";
          button.dataset.copied = "false";
        }, 1800);
      } catch {
        // Fallback: select the command text for manual copy
        const target = button.parentElement?.querySelector(".cmd-text");
        if (target) {
          const range = document.createRange();
          range.selectNodeContents(target);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      }
    });
  }

  const heroCmd = document.getElementById("hero-cmd-value");
  const heroCopy = document.getElementById("hero-copy-btn");
  const tabButtons = document.querySelectorAll("[data-install-tab]");

  if (heroCmd && heroCopy) {
    let currentKey = "curl";
    tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-install-tab");
        if (!key || !(key in COMMANDS)) return;
        currentKey = key;
        heroCmd.textContent = COMMANDS[key];
        tabButtons.forEach((other) => {
          other.setAttribute("aria-pressed", String(other === btn));
        });
      });
    });
    wireCopyButton(heroCopy, () => COMMANDS[currentKey]);
  }

  document.querySelectorAll("[data-copy-value]").forEach((btn) => {
    wireCopyButton(btn, () => btn.getAttribute("data-copy-value") || "");
  });
})();
