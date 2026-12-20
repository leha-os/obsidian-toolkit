const { Plugin, PluginSettingTab, Setting, Notice, Modal, TFile } = require("obsidian");

const DEFAULT_SETTINGS = {
  autoCollapseThreshold: 15,
  halfWidthOnDesktop: true,
  showLineCount: true,
  showLanguageBadge: true,
  showCopyButton: true,
  showEditButton: true,
  enableLivePreview: true,
  defaultTitleFallback: ""
};

const PREFIX_REGEX = /^(\s*(?:>\s*)+|\s*[-*+]\s+|\s*\d+\.\s+|\s*)/;

/**
 * Parse opening fence line to extract prefix, fence, lang, badge, title, and note.
 * Supported syntaxes:
 *   ```powershell badge="CLEANUP" title="Temp Remover" note="Run as Admin | Clear C: cache"
 *   ```python title="Script.py"
 *   ```python:Script.py
 *   ```python [Script.py]
 */
function parseFenceLine(rawLine) {
  if (typeof rawLine !== "string" || !rawLine) return null;

  const prefixMatch = rawLine.match(PREFIX_REGEX);
  const prefix = prefixMatch ? prefixMatch[1] : "";
  const rest = rawLine.slice(prefix.length);

  const fenceMatch = rest.match(/^(`{3,}|~{3,})(.*)$/);
  if (!fenceMatch) return null;

  const fence = fenceMatch[1];
  let info = (fenceMatch[2] || "").trim();
  let lang = "";
  let badge = "";
  let title = "";
  let note = "";

  const extractAttr = (str, keyPattern) => {
    const quotedRegex = new RegExp(`\\b(?:${keyPattern})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
    const qm = str.match(quotedRegex);
    if (qm) {
      const value = (qm[1] !== undefined ? qm[1] : qm[2]).trim();
      return { value, rest: str.replace(qm[0], " ").trim() };
    }
    const unquotedRegex = new RegExp(`\\b(?:${keyPattern})\\s*=\\s*([^\\s]+)`, "i");
    const um = str.match(unquotedRegex);
    if (um) {
      return { value: um[1].trim(), rest: str.replace(um[0], " ").trim() };
    }
    return { value: "", rest: str };
  };

  ({ value: badge, rest: info } = extractAttr(info, "badge|label|tag"));
  ({ value: note, rest: info } = extractAttr(info, "note|desc|sub"));
  ({ value: title, rest: info } = extractAttr(info, "title"));

  if (!title) {
    const bracketMatch = info.match(/^([a-zA-Z0-9_+#.-]*)\s*\[(.+?)\]/);
    if (bracketMatch) {
      lang = (bracketMatch[1] || "").trim();
      title = bracketMatch[2].trim();
      return { prefix, fence, lang, badge, title, note };
    }

    const colonMatch = info.match(/^([a-zA-Z0-9_+#.-]+)\s*:\s*(.+)$/);
    if (colonMatch) {
      lang = colonMatch[1].trim();
      title = colonMatch[2].trim();
      return { prefix, fence, lang, badge, title, note };
    }
  }

  lang = info.split(/\s+/)[0] || "";
  return { prefix, fence, lang, badge, title, note };
}

function escapeAttrValue(val) {
  return (val || "")
    .replace(/\r?\n/g, " | ")
    .replace(/"/g, "'")
    .trim();
}

function buildFenceLine(parsed, updates) {
  const prefix = parsed?.prefix || "";
  const fence = parsed?.fence || "```";
  const lang = (updates.lang !== undefined ? updates.lang : parsed?.lang) || "";
  const badge = escapeAttrValue(updates.badge);
  const title = escapeAttrValue(updates.title);
  const note = escapeAttrValue(updates.note);

  let line = `${prefix}${fence}${lang}`;
  if (badge) line += ` badge="${badge}"`;
  if (title) line += ` title="${title}"`;
  if (note) line += ` note="${note}"`;
  return line;
}

function createSvg(viewBox, width, height, strokeWidth, children) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const [tag, attrs] of children) {
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

const createChevronSvg = () =>
  createSvg("0 0 24 24", 15, 15, 2.2, [["polyline", { points: "6 9 12 15 18 9" }]]);

const createEditSvg = () =>
  createSvg("0 0 24 24", 13, 13, 2, [
    ["path", { d: "M12 20h9" }],
    ["path", { d: "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" }]
  ]);

const createCopySvg = () =>
  createSvg("0 0 24 24", 13, 13, 2, [
    ["rect", { x: "9", y: "9", width: "13", height: "13", rx: "2", ry: "2" }],
    ["path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }]
  ]);

const createCheckSvg = () =>
  createSvg("0 0 24 24", 13, 13, 2.5, [["polyline", { points: "20 6 9 17 4 12" }]]);

class EditCodeMetaModal extends Modal {
  constructor(app, currentMeta, onSave) {
    super(app);
    this.currentMeta = currentMeta;
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ccb-edit-modal");

    contentEl.createEl("h3", { text: "Edit Code Card Metadata" });

    let badgeVal = this.currentMeta.badge || "";
    let titleVal = this.currentMeta.title || "";
    let noteVal = (this.currentMeta.note || "").replace(/\s*\|\s*/g, "\n");

    new Setting(contentEl)
      .setName("Badge label")
      .setDesc(
        `Custom badge text (leave empty to default to ${(this.currentMeta.lang || "CODE").toUpperCase()}). Syntax highlighting remains unchanged.`
      )
      .addText((text) => {
        text
          .setPlaceholder(this.currentMeta.lang ? this.currentMeta.lang.toUpperCase() : "e.g. NET FIX")
          .setValue(badgeVal)
          .onChange((val) => {
            badgeVal = val;
          });
        text.inputEl.style.width = "100%";
      });

    new Setting(contentEl)
      .setName("Title")
      .setDesc("Short title displayed next to the badge.")
      .addText((text) => {
        text
          .setPlaceholder("e.g. Clear temp files")
          .setValue(titleVal)
          .onChange((val) => {
            titleVal = val;
          });
        text.inputEl.style.width = "100%";
      });

    new Setting(contentEl)
      .setName("Note (1–2 lines)")
      .setDesc("Optional muted note below the header row. Press Enter for a second line.")
      .addTextArea((text) => {
        text
          .setPlaceholder("e.g. Run as Administrator\nRemoves temporary cache folders")
          .setValue(noteVal)
          .onChange((val) => {
            noteVal = val;
          });
        text.inputEl.rows = 3;
        text.inputEl.style.width = "100%";
      });

    const btnRow = contentEl.createDiv({ cls: "ccb-modal-actions" });

    const cancelBtn = btnRow.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = btnRow.createEl("button", { text: "Save", cls: "mod-cta" });
    saveBtn.addEventListener("click", () => {
      this.onSave({
        badge: badgeVal.trim(),
        title: titleVal.trim(),
        note: noteVal.trim()
      });
      this.close();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

function buildHeaderElement({
  badge,
  title,
  note,
  lang,
  lineCount,
  rawCode,
  collapsed,
  settings,
  onToggle,
  onEdit
}) {
  const header = document.createElement("div");
  header.className = "ccb-header" + (collapsed ? " is-collapsed" : "");
  header.setAttribute("role", "button");
  header.setAttribute("tabindex", "0");
  header.setAttribute("aria-expanded", collapsed ? "false" : "true");

  const topRow = document.createElement("div");
  topRow.className = "ccb-header-top";

  const left = document.createElement("div");
  left.className = "ccb-header-left";

  const chevron = document.createElement("span");
  chevron.className = "ccb-chevron";
  chevron.appendChild(createChevronSvg());
  left.appendChild(chevron);

  const badgeText = badge || (lang ? lang.toUpperCase() : "");
  if (settings.showLanguageBadge && badgeText) {
    const langBadge = document.createElement("span");
    langBadge.className = "ccb-lang-badge" + (badge ? " is-custom-badge" : "");
    langBadge.textContent = badgeText;
    langBadge.title = badge ? `${badge} (${lang || "code"})` : badgeText;
    left.appendChild(langBadge);
  }

  const showTitleText =
    title || (!badge ? (settings.defaultTitleFallback || (!badgeText ? "Code" : "")) : "");
  if (showTitleText) {
    const titleEl = document.createElement("span");
    titleEl.className = "ccb-title";
    titleEl.textContent = showTitleText;
    titleEl.title = showTitleText;
    if (!title) {
      titleEl.classList.add("ccb-title-muted");
    }
    left.appendChild(titleEl);
  }

  const right = document.createElement("div");
  right.className = "ccb-header-right";

  if (settings.showLineCount) {
    const linesEl = document.createElement("span");
    linesEl.className = "ccb-line-count";
    linesEl.textContent = `${lineCount} ${lineCount === 1 ? "line" : "lines"}`;
    right.appendChild(linesEl);
  }

  if (settings.showEditButton && typeof onEdit === "function") {
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "ccb-icon-btn ccb-edit-btn";
    editBtn.setAttribute("aria-label", "Edit badge, title, and note");
    editBtn.title = "Edit badge, title, and note";
    editBtn.appendChild(createEditSvg());
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      onEdit();
    });
    right.appendChild(editBtn);
  }

  if (settings.showCopyButton) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "ccb-copy-btn";
    copyBtn.setAttribute("aria-label", "Copy code");
    copyBtn.title = "Copy code";
    copyBtn.appendChild(createCopySvg());
    const copyLabel = document.createElement("span");
    copyLabel.className = "ccb-copy-label";
    copyLabel.textContent = "Copy";
    copyBtn.appendChild(copyLabel);

    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      e.preventDefault();
      try {
        await navigator.clipboard.writeText(rawCode);
        copyBtn.classList.add("is-copied");
        copyBtn.replaceChildren(createCheckSvg());
        const doneLabel = document.createElement("span");
        doneLabel.className = "ccb-copy-label";
        doneLabel.textContent = "Copied";
        copyBtn.appendChild(doneLabel);
        setTimeout(() => {
          copyBtn.classList.remove("is-copied");
          copyBtn.replaceChildren(createCopySvg());
          const resetLabel = document.createElement("span");
          resetLabel.className = "ccb-copy-label";
          resetLabel.textContent = "Copy";
          copyBtn.appendChild(resetLabel);
        }, 1600);
      } catch (_err) {
        new Notice("Failed to copy code to clipboard.");
      }
    });
    right.appendChild(copyBtn);
  }

  topRow.appendChild(left);
  topRow.appendChild(right);
  header.appendChild(topRow);

  if (note) {
    const noteEl = document.createElement("div");
    noteEl.className = "ccb-note";
    const formattedNote = note.replace(/\s*\|\s*/g, "\n");
    noteEl.textContent = formattedNote;
    noteEl.title = formattedNote;
    header.appendChild(noteEl);
  }

  header.addEventListener("click", (e) => {
    if (e.target.closest(".ccb-copy-btn") || e.target.closest(".ccb-edit-btn")) return;
    e.preventDefault();
    onToggle();
  });

  header.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onToggle();
    }
  });

  return header;
}

function createLivePreviewExtension(plugin) {
  const { StateField, StateEffect, RangeSetBuilder } = require("@codemirror/state");
  const { Decoration, EditorView, WidgetType } = require("@codemirror/view");

  const toggleBlockEffect = StateEffect.define();
  const setAllBlocksEffect = StateEffect.define();

  class CodeHeaderWidget extends WidgetType {
    constructor(block, collapsed, pluginRef) {
      super();
      this.block = block;
      this.collapsed = collapsed;
      this.pluginRef = pluginRef;
    }

    eq(other) {
      return (
        this.collapsed === other.collapsed &&
        this.block.badge === other.block.badge &&
        this.block.title === other.block.title &&
        this.block.note === other.block.note &&
        this.block.lang === other.block.lang &&
        this.block.lineCount === other.block.lineCount &&
        this.block.from === other.block.from
      );
    }

    toDOM(view) {
      const wrapper = document.createElement("div");
      wrapper.className =
        "ccb-cm-wrapper" +
        (this.collapsed ? " ccb-collapsed" : "") +
        (this.pluginRef.settings.halfWidthOnDesktop ? " ccb-half-desktop" : "");

      const header = buildHeaderElement({
        badge: this.block.badge,
        title: this.block.title,
        note: this.block.note,
        lang: this.block.lang,
        lineCount: this.block.lineCount,
        rawCode: this.block.rawCode,
        collapsed: this.collapsed,
        settings: this.pluginRef.settings,
        onToggle: () => {
          view.dispatch({ effects: toggleBlockEffect.of(this.block.from) });
        },
        onEdit: () => {
          const modal = new EditCodeMetaModal(
            this.pluginRef.app,
            {
              lang: this.block.lang,
              badge: this.block.badge,
              title: this.block.title,
              note: this.block.note
            },
            (updates) => {
              const line = view.state.doc.lineAt(this.block.from);
              const parsed = parseFenceLine(line.text);
              if (!parsed) return;
              const newLine = buildFenceLine(parsed, updates);
              view.dispatch({
                changes: { from: line.from, to: line.to, insert: newLine }
              });
            }
          );
          modal.open();
        }
      });

      wrapper.appendChild(header);
      return wrapper;
    }

    ignoreEvent() {
      return true;
    }
  }

  function scanCodeBlocks(doc) {
    const blocks = [];
    let inBlock = false;
    let fenceChar = "";
    let fenceLen = 0;
    let startLineNum = 0;
    let startFrom = 0;
    let parsedStart = null;
    let codeLines = [];

    for (let i = 1; i <= doc.lines; i++) {
      const line = doc.line(i);
      const text = line.text;

      if (!inBlock) {
        const parsed = parseFenceLine(text);
        if (parsed) {
          inBlock = true;
          fenceChar = parsed.fence[0];
          fenceLen = parsed.fence.length;
          startLineNum = i;
          startFrom = line.from;
          parsedStart = parsed;
          codeLines = [];
        }
      } else {
        const cleaned = text.replace(PREFIX_REGEX, "");
        const closeRegex = new RegExp(`^${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
        if (closeRegex.test(cleaned)) {
          blocks.push({
            from: startFrom,
            to: line.to,
            startLine: startLineNum,
            endLine: i,
            lang: parsedStart.lang,
            badge: parsedStart.badge,
            title: parsedStart.title,
            note: parsedStart.note,
            lineCount: codeLines.length,
            rawCode: codeLines.join("\n")
          });
          inBlock = false;
        } else {
          codeLines.push(text);
        }
      }
    }
    return blocks;
  }

  function shouldAutoCollapse(lineCount, settings) {
    const threshold = settings.autoCollapseThreshold;
    if (threshold < 0) return false;
    if (threshold === 0) return true;
    return lineCount >= threshold;
  }

  function buildDecorations(state, blocks, collapsedMap) {
    if (!plugin.settings.enableLivePreview) {
      return Decoration.none;
    }

    const builder = new RangeSetBuilder();
    const sel = state.selection.main;

    for (const block of blocks) {
      const isCollapsed = collapsedMap.get(block.from) === true;
      const cursorInside = sel.from >= block.from && sel.to <= block.to;

      if (isCollapsed && !cursorInside) {
        builder.add(
          block.from,
          block.to,
          Decoration.replace({
            widget: new CodeHeaderWidget(block, true, plugin),
            block: true
          })
        );
      } else {
        builder.add(
          block.from,
          block.from,
          Decoration.widget({
            widget: new CodeHeaderWidget(block, false, plugin),
            block: true,
            side: -1
          })
        );
      }
    }

    return builder.finish();
  }

  const codeBlockStateField = StateField.define({
    create(state) {
      const blocks = scanCodeBlocks(state.doc);
      const collapsedMap = new Map();
      for (const b of blocks) {
        collapsedMap.set(b.from, shouldAutoCollapse(b.lineCount, plugin.settings));
      }
      return {
        blocks,
        collapsedMap,
        decorations: buildDecorations(state, blocks, collapsedMap)
      };
    },
    update(value, tr) {
      let blocks = value.blocks;
      let collapsedMap = new Map();

      for (const [pos, isCollapsed] of value.collapsedMap.entries()) {
        const mappedPos = tr.changes.mapPos(pos, 1);
        collapsedMap.set(mappedPos, isCollapsed);
      }

      if (tr.docChanged) {
        blocks = scanCodeBlocks(tr.state.doc);
        const nextMap = new Map();
        for (const b of blocks) {
          if (collapsedMap.has(b.from)) {
            nextMap.set(b.from, collapsedMap.get(b.from));
          } else {
            nextMap.set(b.from, shouldAutoCollapse(b.lineCount, plugin.settings));
          }
        }
        collapsedMap = nextMap;
      }

      let effectTriggered = false;
      for (const effect of tr.effects) {
        if (effect.is(toggleBlockEffect)) {
          const targetFrom = effect.value;
          const current = collapsedMap.get(targetFrom) === true;
          collapsedMap.set(targetFrom, !current);
          effectTriggered = true;
        } else if (effect.is(setAllBlocksEffect)) {
          const targetState = effect.value;
          for (const b of blocks) {
            collapsedMap.set(b.from, targetState);
          }
          effectTriggered = true;
        }
      }

      if (tr.docChanged || tr.selection || effectTriggered) {
        return {
          blocks,
          collapsedMap,
          decorations: buildDecorations(tr.state, blocks, collapsedMap)
        };
      }

      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (val) => val.decorations)
  });

  return {
    extension: codeBlockStateField,
    setAllBlocksEffect
  };
}

class CollapsibleTitledCodePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.applyBodyClasses();

    this.registerMarkdownPostProcessor((el, ctx) => {
      const codeBlocks = el.querySelectorAll("pre > code");
      if (!codeBlocks.length) return;

      const sectionInfo = ctx.getSectionInfo(el);
      const sectionLines = sectionInfo ? sectionInfo.text.split("\n") : null;

      const parsedFences = [];
      if (sectionLines && sectionInfo) {
        let inBlock = false;
        let fenceChar = "";
        let fenceLen = 0;
        for (let i = sectionInfo.lineStart; i <= sectionInfo.lineEnd && i < sectionLines.length; i++) {
          const line = sectionLines[i];
          if (!inBlock) {
            const parsed = parseFenceLine(line);
            if (parsed) {
              parsedFences.push({ parsed, lineNumber: i });
              inBlock = true;
              fenceChar = parsed.fence[0];
              fenceLen = parsed.fence.length;
            }
          } else {
            const cleaned = line.replace(PREFIX_REGEX, "");
            const closeRegex = new RegExp(`^${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
            if (closeRegex.test(cleaned)) {
              inBlock = false;
            }
          }
        }
      }

      codeBlocks.forEach((codeEl, idx) => {
        const preEl = codeEl.parentElement;
        if (!preEl || preEl.classList.contains("ccb-processed") || preEl.closest(".ccb-container")) {
          return;
        }
        if (codeEl.classList.contains("language-mermaid")) {
          return;
        }

        preEl.classList.add("ccb-processed");

        const rawCode = (codeEl.textContent || "").replace(/\n$/, "");
        const lineCount = rawCode ? rawCode.split("\n").length : 0;

        let lang = "";
        for (const cls of Array.from(codeEl.classList)) {
          if (cls.startsWith("language-")) {
            lang = cls.replace("language-", "");
            break;
          }
        }

        const fenceEntry = parsedFences[idx];
        let badge = "";
        let title = "";
        let note = "";
        if (fenceEntry && fenceEntry.parsed) {
          if (fenceEntry.parsed.lang) lang = fenceEntry.parsed.lang;
          if (fenceEntry.parsed.badge) badge = fenceEntry.parsed.badge;
          if (fenceEntry.parsed.title) title = fenceEntry.parsed.title;
          if (fenceEntry.parsed.note) note = fenceEntry.parsed.note;
        }

        const threshold = this.settings.autoCollapseThreshold;
        const initiallyCollapsed =
          threshold === 0 || (threshold > 0 && lineCount >= threshold);

        const container = document.createElement("div");
        container.className =
          "ccb-container" +
          (initiallyCollapsed ? " ccb-collapsed" : "") +
          (this.settings.halfWidthOnDesktop ? " ccb-half-desktop" : "");
        if (this.settings.showCopyButton) {
          container.classList.add("ccb-hide-native-copy");
        }

        const canEdit = Boolean(ctx.sourcePath && fenceEntry);
        const header = buildHeaderElement({
          badge,
          title,
          note,
          lang,
          lineCount,
          rawCode,
          collapsed: initiallyCollapsed,
          settings: this.settings,
          onToggle: () => {
            const isNowCollapsed = container.classList.toggle("ccb-collapsed");
            header.classList.toggle("is-collapsed", isNowCollapsed);
            header.setAttribute("aria-expanded", isNowCollapsed ? "false" : "true");
          },
          onEdit: canEdit
            ? () => {
                const modal = new EditCodeMetaModal(
                  this.app,
                  { lang, badge, title, note },
                  async (updates) => {
                    const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
                    if (!(file instanceof TFile)) return;
                    await this.app.vault.process(file, (data) => {
                      const lines = data.split("\n");
                      const targetIdx = fenceEntry.lineNumber;
                      if (targetIdx >= 0 && targetIdx < lines.length) {
                        const parsed = parseFenceLine(lines[targetIdx]);
                        if (parsed) {
                          lines[targetIdx] = buildFenceLine(parsed, updates);
                        }
                      }
                      return lines.join("\n");
                    });
                  }
                );
                modal.open();
              }
            : null
        });

        preEl.parentNode.insertBefore(container, preEl);
        container.appendChild(header);
        container.appendChild(preEl);
      });
    });

    this.cmSetAllEffect = null;
    try {
      const lp = createLivePreviewExtension(this);
      this.cmSetAllEffect = lp.setAllBlocksEffect;
      this.registerEditorExtension(lp.extension);
    } catch (err) {
      console.warn("Collapsible Titled Code: Live Preview extension fallback.", err);
    }

    this.addCommand({
      id: "insert-titled-code-block",
      name: "Insert titled code block",
      editorCallback: (editor) => {
        const template =
          '```powershell badge="BADGE" title="Title" note="Short note"\n# Code here\n```\n';
        const cursor = editor.getCursor();
        editor.replaceRange(template, cursor);
        editor.setSelection(
          { line: cursor.line, ch: 21 },
          { line: cursor.line, ch: 26 }
        );
      }
    });

    this.addCommand({
      id: "collapse-all-code-blocks",
      name: "Collapse all code blocks in current note",
      callback: () => this.toggleAllInActiveView(true)
    });

    this.addCommand({
      id: "expand-all-code-blocks",
      name: "Expand all code blocks in current note",
      callback: () => this.toggleAllInActiveView(false)
    });

    this.addSettingTab(new CollapsibleTitledCodeSettingTab(this.app, this));
  }

  onunload() {
    document.body.classList.remove("ccb-half-width-enabled");
  }

  applyBodyClasses() {
    document.body.classList.toggle("ccb-half-width-enabled", Boolean(this.settings.halfWidthOnDesktop));
  }

  toggleAllInActiveView(collapse) {
    const view = this.app.workspace.activeLeaf?.view;
    if (!view) return;

    const containers = view.containerEl.querySelectorAll(".ccb-container");
    containers.forEach((container) => {
      container.classList.toggle("ccb-collapsed", collapse);
      const header = container.querySelector(".ccb-header");
      if (header) {
        header.classList.toggle("is-collapsed", collapse);
        header.setAttribute("aria-expanded", collapse ? "false" : "true");
      }
    });

    if (this.cmSetAllEffect && view.editor && view.editor.cm) {
      try {
        view.editor.cm.dispatch({ effects: this.cmSetAllEffect.of(collapse) });
      } catch (_e) {
        // ignore non-CM6 views
      }
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.applyBodyClasses();
  }
}

class CollapsibleTitledCodeSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Collapsible Titled Code" });

    new Setting(containerEl)
      .setName("Half-width desktop cards when collapsed")
      .setDesc(
        "Render collapsed code blocks at ~50% width on desktop so two cards can sit side-by-side. Expanding restores full width."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.halfWidthOnDesktop)
          .onChange(async (value) => {
            this.plugin.settings.halfWidthOnDesktop = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Auto-collapse line threshold")
      .setDesc(
        "Automatically collapse code blocks with at least this many lines. Use 0 to collapse all, or -1 to disable."
      )
      .addText((text) =>
        text
          .setPlaceholder("15")
          .setValue(String(this.plugin.settings.autoCollapseThreshold))
          .onChange(async (value) => {
            const num = parseInt(value, 10);
            if (!Number.isNaN(num)) {
              this.plugin.settings.autoCollapseThreshold = num;
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName("Show inline edit button")
      .setDesc("Display an edit button on the header bar to update badge, title, and note.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showEditButton)
          .onChange(async (value) => {
            this.plugin.settings.showEditButton = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Show line count")
      .setDesc("Display the total line count on the header bar.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showLineCount)
          .onChange(async (value) => {
            this.plugin.settings.showLineCount = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Show badge")
      .setDesc("Display a customizable badge or language tag on the header bar.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showLanguageBadge)
          .onChange(async (value) => {
            this.plugin.settings.showLanguageBadge = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Show copy button")
      .setDesc("Allow copying code directly from the header bar, even while collapsed.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showCopyButton)
          .onChange(async (value) => {
            this.plugin.settings.showCopyButton = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Enable in Live Preview")
      .setDesc("Render headers and collapse controls in CodeMirror 6 Live Preview mode.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableLivePreview)
          .onChange(async (value) => {
            this.plugin.settings.enableLivePreview = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Fallback title")
      .setDesc("Optional title when no custom badge or title is specified.")
      .addText((text) =>
        text
          .setPlaceholder("Leave empty for compact view")
          .setValue(this.plugin.settings.defaultTitleFallback)
          .onChange(async (value) => {
            this.plugin.settings.defaultTitleFallback = value.trim();
            await this.plugin.saveSettings();
          })
      );
  }
}

module.exports = CollapsibleTitledCodePlugin;
