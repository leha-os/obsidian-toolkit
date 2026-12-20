const { Plugin, PluginSettingTab, Setting, Notice, Modal, TFile } = require("obsidian");

const DEFAULT_SETTINGS = {
  alwaysCollapseAll: true,
  autoCollapseThreshold: 0,
  collapseEscapedBlocks: true,
  collapseUnclosedBlocks: true,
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
 * Parse an opening code fence line.
 * Supports:
 *   - Standard backticks / tildes: ```lang, ~~~~lang
 *   - Escaped fences: \`\`\`lang, \~\~\~lang
 *   - Triple single quotes with language/attrs: '''javascript
 *   - Metadata: badge="...", title="...", note="...", lang:Title, lang [Title]
 */
function parseFenceLine(rawLine) {
  if (typeof rawLine !== "string" || !rawLine) return null;

  const prefixMatch = rawLine.match(PREFIX_REGEX);
  const prefix = prefixMatch ? prefixMatch[1] : "";
  const rest = rawLine.slice(prefix.length);

  // Match backticks, tildes (optionally backslash-escaped), or triple single quotes
  const fenceMatch = rest.match(/^((?:\\?`){3,}|(?:\\?~){3,}|'{3,})(.*)$/);
  if (!fenceMatch) return null;

  const rawFence = fenceMatch[1];
  const fence = rawFence.replace(/\\/g, "");
  let info = (fenceMatch[2] || "").trim();

  // For triple single quotes ('''), require a language or attribute to avoid matching prose
  if (fence[0] === "'" && !/^[a-zA-Z0-9_+#.-]+/.test(info)) {
    return null;
  }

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

/**
 * Check if a line closes the currently open fence.
 * Also handles commented closing fences (e.g., // ```, /* ``` * /, # ```).
 */
function isClosingFenceLine(rawLine, fenceChar, fenceLen) {
  if (typeof rawLine !== "string") return false;
  let cleaned = rawLine.replace(PREFIX_REGEX, "").trim();
  cleaned = cleaned.replace(/^(?:\/\/|#|\/\*|<!--)\s*/, "").replace(/\s*(?:\*\/|-->)$/, "").trim();
  const escapedChar = fenceChar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const closeRegex = new RegExp(`^(?:\\\\?${escapedChar}){${fenceLen},}\\s*$`);
  return closeRegex.test(cleaned);
}

function escapeAttrValue(val) {
  return (val || "")
    .replace(/\r?\n/g, " | ")
    .replace(/"/g, "'")
    .trim();
}

function buildFenceLine(parsed, updates) {
  const prefix = parsed?.prefix || "";
  const fence = parsed?.fence && parsed.fence[0] !== "'" ? parsed.fence : "```";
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
      .setDesc(`Custom badge text (defaults to ${(this.currentMeta.lang || "CODE").toUpperCase()}).`)
      .addText((text) => {
        text.setValue(badgeVal).onChange((v) => (badgeVal = v));
        text.inputEl.style.width = "100%";
      });

    new Setting(contentEl)
      .setName("Title")
      .setDesc("Short title displayed next to the badge.")
      .addText((text) => {
        text.setValue(titleVal).onChange((v) => (titleVal = v));
        text.inputEl.style.width = "100%";
      });

    new Setting(contentEl)
      .setName("Note (1-2 lines)")
      .setDesc("Optional muted note below the header row. Press Enter for a second line.")
      .addTextArea((text) => {
        text.setValue(noteVal).onChange((v) => (noteVal = v));
        text.inputEl.rows = 3;
        text.inputEl.style.width = "100%";
      });

    const btnRow = contentEl.createDiv({ cls: "ccb-modal-actions" });
    const cancelBtn = btnRow.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = btnRow.createEl("button", { text: "Save", cls: "mod-cta" });
    saveBtn.addEventListener("click", () => {
      this.onSave({ badge: badgeVal.trim(), title: titleVal.trim(), note: noteVal.trim() });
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

  const badgeText = badge || (lang ? lang.toUpperCase() : "CODE");
  if (settings.showLanguageBadge && badgeText) {
    const langBadge = document.createElement("span");
    langBadge.className = "ccb-lang-badge" + (badge ? " is-custom-badge" : "");
    langBadge.textContent = badgeText;
    langBadge.title = badge ? `${badge} (${lang || "code"})` : badgeText;
    left.appendChild(langBadge);
  }

  const showTitleText =
    title || (!badge ? (settings.defaultTitleFallback || "") : "");
  if (showTitleText) {
    const titleEl = document.createElement("span");
    titleEl.className = "ccb-title";
    titleEl.textContent = showTitleText;
    titleEl.title = showTitleText;
    if (!title) titleEl.classList.add("ccb-title-muted");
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
    const formatted = note.replace(/\s*\|\s*/g, "\n");
    noteEl.textContent = formatted;
    noteEl.title = formatted;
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

function shouldAutoCollapse(lineCount, settings, isSpecialBlock = false) {
  if (settings.alwaysCollapseAll) return true;
  const threshold = settings.autoCollapseThreshold;
  if (threshold < 0) return false;
  if (threshold === 0) return true;
  if (lineCount >= threshold) return true;
  if (isSpecialBlock && settings.collapseEscapedBlocks) return true;
  return false;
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
        this.block.from === other.block.from &&
        this.block.to === other.block.to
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
          const sel = view.state.selection.main;
          const willCollapse = !this.collapsed;
          const cursorInside = sel.from > this.block.from && sel.from < this.block.to;
          const trSpec = { effects: toggleBlockEffect.of(this.block.from) };
          if (willCollapse && cursorInside) {
            trSpec.selection = { anchor: Math.max(0, this.block.from - 1) };
          }
          view.dispatch(trSpec);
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
              view.dispatch({ changes: { from: line.from, to: line.to, insert: newLine } });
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
        if (isClosingFenceLine(text, fenceChar, fenceLen)) {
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
            rawCode: codeLines.join("\n"),
            unclosed: false
          });
          inBlock = false;
        } else {
          codeLines.push(text);
        }
      }
    }

    // Handle unclosed fenced blocks extending to EOF (e.g., Excalidraw scripts)
    if (inBlock && plugin.settings.collapseUnclosedBlocks && doc.lines >= startLineNum) {
      const lastLine = doc.line(doc.lines);
      blocks.push({
        from: startFrom,
        to: lastLine.to,
        startLine: startLineNum,
        endLine: doc.lines,
        lang: parsedStart.lang,
        badge: parsedStart.badge,
        title: parsedStart.title,
        note: parsedStart.note,
        lineCount: codeLines.length,
        rawCode: codeLines.join("\n"),
        unclosed: true
      });
    }

    return blocks;
  }

  function buildDecorations(state, blocks, collapsedMap) {
    if (!plugin.settings.enableLivePreview) return Decoration.none;

    const builder = new RangeSetBuilder();
    const sel = state.selection.main;

    for (const block of blocks) {
      const isCollapsed = collapsedMap.get(block.from) === true;
      const cursorStrictlyInside = sel.from > block.from && sel.from < block.to;

      if (isCollapsed && !cursorStrictlyInside) {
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
        collapsedMap.set(b.from, shouldAutoCollapse(b.lineCount, plugin.settings, b.unclosed));
      }
      return { blocks, collapsedMap, decorations: buildDecorations(state, blocks, collapsedMap) };
    },
    update(value, tr) {
      let blocks = value.blocks;
      let collapsedMap = new Map();

      for (const [pos, isCollapsed] of value.collapsedMap.entries()) {
        collapsedMap.set(tr.changes.mapPos(pos, 1), isCollapsed);
      }

      if (tr.docChanged) {
        blocks = scanCodeBlocks(tr.state.doc);
        const nextMap = new Map();
        for (const b of blocks) {
          nextMap.set(
            b.from,
            collapsedMap.has(b.from)
              ? collapsedMap.get(b.from)
              : shouldAutoCollapse(b.lineCount, plugin.settings, b.unclosed)
          );
        }
        collapsedMap = nextMap;
      }

      let effectTriggered = false;
      for (const effect of tr.effects) {
        if (effect.is(toggleBlockEffect)) {
          collapsedMap.set(effect.value, !(collapsedMap.get(effect.value) === true));
          effectTriggered = true;
        } else if (effect.is(setAllBlocksEffect)) {
          for (const b of blocks) collapsedMap.set(b.from, effect.value);
          effectTriggered = true;
        }
      }

      if (tr.docChanged || tr.selection || effectTriggered) {
        return { blocks, collapsedMap, decorations: buildDecorations(tr.state, blocks, collapsedMap) };
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f, (val) => val.decorations)
  });

  return { extension: codeBlockStateField, setAllBlocksEffect };
}

class CollapsibleTitledCodePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.applyBodyClasses();

    this.registerMarkdownPostProcessor((el, ctx) => {
      // 1. All rendered <pre> elements (fenced, unclosed-to-EOF, indented, callout, blockquote, raw HTML <pre>)
      const preNodes = Array.from(el.querySelectorAll("pre"));
      if (preNodes.length) {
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
            } else if (isClosingFenceLine(line, fenceChar, fenceLen)) {
              inBlock = false;
            }
          }
        }

        let fenceCursor = 0;
        preNodes.forEach((preEl) => {
          if (preEl.classList.contains("ccb-processed") || preEl.closest(".ccb-container")) return;
          const codeEl = preEl.querySelector("code");
          if (codeEl && codeEl.classList.contains("language-mermaid")) return;
          if (preEl.classList.contains("frontmatter")) return;

          preEl.classList.add("ccb-processed");

          const textSource = codeEl ? codeEl.textContent : preEl.textContent;
          const rawCode = (textSource || "").replace(/\n$/, "");
          const lineCount = rawCode ? rawCode.split("\n").length : 0;

          let lang = "";
          if (codeEl) {
            for (const cls of Array.from(codeEl.classList)) {
              if (cls.startsWith("language-")) {
                lang = cls.replace("language-", "");
                break;
              }
            }
          }

          const fenceEntry = parsedFences[fenceCursor++];
          let badge = "";
          let title = "";
          let note = "";
          if (fenceEntry?.parsed) {
            if (fenceEntry.parsed.lang) lang = fenceEntry.parsed.lang;
            if (fenceEntry.parsed.badge) badge = fenceEntry.parsed.badge;
            if (fenceEntry.parsed.title) title = fenceEntry.parsed.title;
            if (fenceEntry.parsed.note) note = fenceEntry.parsed.note;
          }

          const initiallyCollapsed = shouldAutoCollapse(lineCount, this.settings, false);

          const container = document.createElement("div");
          container.className =
            "ccb-container" +
            (initiallyCollapsed ? " ccb-collapsed" : "") +
            (this.settings.halfWidthOnDesktop ? " ccb-half-desktop" : "");
          if (this.settings.showCopyButton) container.classList.add("ccb-hide-native-copy");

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
                  const modal = new EditCodeMetaModal(this.app, { lang, badge, title, note }, async (updates) => {
                    const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
                    if (!(file instanceof TFile)) return;
                    await this.app.vault.process(file, (data) => {
                      const lines = data.split("\n");
                      const idxLine = fenceEntry.lineNumber;
                      if (idxLine >= 0 && idxLine < lines.length) {
                        const parsed = parseFenceLine(lines[idxLine]);
                        if (parsed) lines[idxLine] = buildFenceLine(parsed, updates);
                      }
                      return lines.join("\n");
                    });
                  });
                  modal.open();
                }
              : null
          });

          preEl.parentNode.insertBefore(container, preEl);
          container.appendChild(header);
          container.appendChild(preEl);
        });
      }

      // 2. Fallback for escaped / triple-single-quote / broken fences rendered as plain <p>
      if (!this.settings.collapseEscapedBlocks) return;

      const paragraphs = Array.from(el.querySelectorAll("p"));
      for (const p of paragraphs) {
        if (!p.isConnected || p.classList.contains("ccb-escaped-processed") || p.closest(".ccb-container")) {
          continue;
        }
        const text = p.innerText || p.textContent || "";
        const lines = text.split("\n");
        const parsedOpen = parseFenceLine(lines[0]);
        if (!parsedOpen) continue;

        p.classList.add("ccb-escaped-processed");

        const collectedNodes = [p];
        let bodyLines = lines.slice(1);
        let closed = false;

        if (bodyLines.length > 0 && isClosingFenceLine(bodyLines[bodyLines.length - 1], parsedOpen.fence[0], parsedOpen.fence.length)) {
          bodyLines = bodyLines.slice(0, -1);
          closed = true;
        }

        if (!closed) {
          let sibling = p.nextElementSibling;
          while (sibling && sibling.tagName === "P") {
            const sibText = sibling.innerText || sibling.textContent || "";
            const sibLines = sibText.split("\n");
            sibling.classList.add("ccb-escaped-processed");
            collectedNodes.push(sibling);

            const lastSibLine = sibLines[sibLines.length - 1] || "";
            if (isClosingFenceLine(lastSibLine, parsedOpen.fence[0], parsedOpen.fence.length)) {
              bodyLines.push("", ...sibLines.slice(0, -1));
              closed = true;
              break;
            }
            bodyLines.push("", ...sibLines);
            sibling = sibling.nextElementSibling;
          }
        }

        const rawCode = bodyLines.join("\n").replace(/^\n+|\n+$/g, "");
        const lineCount = rawCode ? rawCode.split("\n").length : 0;
        if (lineCount === 0) continue;

        const initiallyCollapsed = shouldAutoCollapse(lineCount, this.settings, true);

        const container = document.createElement("div");
        container.className =
          "ccb-container ccb-escaped-block" +
          (initiallyCollapsed ? " ccb-collapsed" : "") +
          (this.settings.halfWidthOnDesktop ? " ccb-half-desktop" : "");

        const bodyBox = document.createElement("pre");
        bodyBox.className = "ccb-escaped-body";
        const codeNode = document.createElement("code");
        codeNode.textContent = rawCode;
        bodyBox.appendChild(codeNode);

        const header = buildHeaderElement({
          badge: parsedOpen.badge,
          title: parsedOpen.title,
          note: parsedOpen.note,
          lang: parsedOpen.lang || "CODE",
          lineCount,
          rawCode,
          collapsed: initiallyCollapsed,
          settings: this.settings,
          onToggle: () => {
            const isNowCollapsed = container.classList.toggle("ccb-collapsed");
            header.classList.toggle("is-collapsed", isNowCollapsed);
            header.setAttribute("aria-expanded", isNowCollapsed ? "false" : "true");
          },
          onEdit: null
        });

        p.parentNode.insertBefore(container, p);
        container.appendChild(header);
        container.appendChild(bodyBox);
        collectedNodes.forEach((n) => n.remove());
      }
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
        editor.setSelection({ line: cursor.line, ch: 21 }, { line: cursor.line, ch: 26 });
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

    view.containerEl.querySelectorAll(".ccb-container").forEach((container) => {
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
      } catch (_e) {}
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
      .setName("Always collapse all code blocks")
      .setDesc("Collapse every code block by default regardless of line count.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.alwaysCollapseAll).onChange(async (v) => {
          this.plugin.settings.alwaysCollapseAll = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Collapse unclosed code blocks (EOF)")
      .setDesc("Also collapse code blocks without a closing fence (such as Excalidraw scripts).")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.collapseUnclosedBlocks).onChange(async (v) => {
          this.plugin.settings.collapseUnclosedBlocks = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Collapse escaped / triple-quote fences")
      .setDesc("Also collapse blocks where fences were escaped or written with '''lang.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.collapseEscapedBlocks).onChange(async (v) => {
          this.plugin.settings.collapseEscapedBlocks = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Half-width desktop cards when collapsed")
      .setDesc("Render collapsed code blocks at ~50% width on desktop so two cards can sit side-by-side.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.halfWidthOnDesktop).onChange(async (v) => {
          this.plugin.settings.halfWidthOnDesktop = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Auto-collapse line threshold")
      .setDesc("Used only when 'Always collapse all code blocks' is turned off (0 = all, -1 = off).")
      .addText((text) =>
        text.setValue(String(this.plugin.settings.autoCollapseThreshold)).onChange(async (v) => {
          const num = parseInt(v, 10);
          if (!Number.isNaN(num)) {
            this.plugin.settings.autoCollapseThreshold = num;
            await this.plugin.saveSettings();
          }
        })
      );

    new Setting(containerEl)
      .setName("Show inline edit button")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showEditButton).onChange(async (v) => {
          this.plugin.settings.showEditButton = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show line count")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showLineCount).onChange(async (v) => {
          this.plugin.settings.showLineCount = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show badge")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showLanguageBadge).onChange(async (v) => {
          this.plugin.settings.showLanguageBadge = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show copy button")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showCopyButton).onChange(async (v) => {
          this.plugin.settings.showCopyButton = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Enable in Live Preview")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.enableLivePreview).onChange(async (v) => {
          this.plugin.settings.enableLivePreview = v;
          await this.plugin.saveSettings();
        })
      );
  }
}

module.exports = CollapsibleTitledCodePlugin;
