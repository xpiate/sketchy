import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, CircleQuestionMark, Clapperboard, ClipboardPaste, Drama, ChevronDown, Copy, CopyPlus, Download, FileUp, GripVertical, ListOrdered, Menu, Plus, Redo2, RefreshCw, FilePlus2, Undo2, X, Bold, Italic, Strikethrough } from "lucide-react";
import "./styles.css";

// TODO: don't autofill anything besides character
// TODO: something wonky with enter and delete? check new build first
// Two characters talking at once, side by side. The line keeps both speeches
// in `dual`: { left, right }, each { name, text, styles? }. Switched to
// another type, the line keeps `dual` too, so switching back restores it.
const DUAL = "dual-dialogue";
// The boxes of a dual dialogue line, in the order Enter steps through them.
const DUAL_FIELDS = ["leftName", "leftText", "rightName", "rightText"];
const DUAL_PLACEHOLDERS = {
  leftName: "FIRST CHARACTER",
  leftText: "I said it first.",
  rightName: "SECOND CHARACTER",
  rightText: "No, I did.",
};
const TYPES = [
  {
    id: "character",
    label: "Character",
    next: "dialogue",
    placeholder: "CHARACTER NAME",
  },
  {
    id: "dialogue",
    label: "Dialogue",
    next: "character",
    placeholder: "I thought you were done with impossible things.",
  },
  {
    id: "scene-description",
    label: "Scene Description",
    next: "character",
    placeholder: "Rain needles against the windows.",
  },
  {
    id: "parenthetical",
    label: "Parenthetical",
    next: "dialogue",
    placeholder: "quietly",
  },
  {
    // Theater scripts only: "ACT ONE", centered, bold and underlined.
    id: "act-title",
    label: "Act Title",
    next: "scene-title",
    placeholder: "ACT ONE",
    theaterOnly: true,
  },
  {
    id: "scene-title",
    label: "Scene Title",
    next: "scene-description",
    placeholder: "INT. COFFEE SHOP - NIGHT",
    theaterPlaceholder: "(SCENE 1)",
  },
  {
    id: DUAL,
    label: "Dual Dialogue",
    next: "character",
    placeholder: "",
  },
];

const TYPE_BY_ID = Object.fromEntries(TYPES.map((type) => [type.id, type]));

// What a script is written for. Film is the default, and what every script
// saved before there was a choice is. Theater scripts add act titles and lay
// out scene titles and scene descriptions (stage directions) the stage way.
const FILM = "film";
const THEATER = "theater";

function scriptKind(script) {
  return script?.kind === THEATER ? THEATER : FILM;
}

// The line types a script of this kind offers, in Tab order.
function typesFor(kind) {
  return kind === THEATER ? TYPES : TYPES.filter((type) => !type.theaterOnly);
}

function placeholderFor(kind, type) {
  const entry = TYPE_BY_ID[type];
  return (kind === THEATER && entry.theaterPlaceholder) || entry.placeholder;
}

// Class that switches a page, and the line measurer, to a kind's layout.
function kindClass(kind) {
  return kind === THEATER ? "is-theater" : "is-film";
}
// Version 1 kept one script; it's read once to carry that script over.
const STORAGE_KEY = "sketchy-script-editor-v1";
// Every open script plus which one is showing: { activeScriptId, scripts }.
const SCRIPTS_KEY = "sketchy-scripts-v2";
// The last deleted script, for Restore Backup: { title, author, lines }.
const STORAGE_BACKUP_KEY = "sketchy-script-editor-v1-backup";
const UNTITLED = "Untitled Screenplay";
const UNTITLED_PLAY = "Untitled Play";
const FAVICON_VERSION = "5";

const initialLines = [];

const sceneHeadingPattern =
  /^(INT|EXT|INT\.\/EXT|EXT\.\/INT|I\/E|EST|INT-EXT|EXT-INT)\.?\s+/i;
const transitionPattern = /^(CUT TO|FADE OUT|FADE IN|DISSOLVE TO|SMASH CUT TO|MATCH CUT TO):?$/i;
// Page geometry in CSS px (96 per inch). The on-screen pages and the printed
// PDF share these numbers, so both lay out identically. Keep in sync with the
// .sheet rules in styles.css.
const PX_PER_INCH = 96;
const PAGE_CONTENT_HEIGHT = 9 * PX_PER_INCH; // 11in page minus 1in top and bottom margins
const LINE_HEIGHT = 16; // 12pt Courier: 6 lines per inch
const BLOCK_GAP = LINE_HEIGHT; // one blank line between screenplay elements
const HISTORY_LIMIT = 200;
const HISTORY_PAUSE_MS = 1000;
const HISTORY_BURST_MS = 3000;
const MODAL_COLORS = ["new", "download", "copy", "import", "restore"];
// Titles of the Theater / Film step, by the New Script choice that led to it.
const KIND_STEP_TITLES = { blank: "Blank Script", upload: "Upload File", paste: "Paste Text" };

// The How It Works list: keys to press, when (if it only applies sometimes),
// and what happens.
const HELP_TIPS = [
  {
    keys: ["Enter"],
    text: "Start a new line. Autocomplete a character name and jump to the dialogue.",
  },
  {
    keys: ["Tab"],
    text: "Cycle through text type: character, dialogue, scene description, parenthetical, act title (theater scripts), scene title or dual dialogue.",
  },
  {
    keys: ["⌥↑", "⌥↓"],
    when: "or drag the ⋮⋮ handle",
    text: "Move a line, or the selected lines, to a new place in the script.",
  },
  {
    keys: ["⌥↑", "⌥↓"],
    when: "in the scene list, or drag a scene there",
    text: "Move a whole scene (or act) in the script. Click a scene to jump to it.",
  },
  { keys: ["⌘B", "⌘I", "⌘⇧X"], text: "Bold, italic, strikethrough." },
  { keys: ["⌘Z", "⌘⇧Z"], text: "Undo and redo." },
];
const UPLOAD_EXTENSIONS = [".txt", ".text", ".md", ".fountain", ".pdf"];
const UPLOAD_ACCEPT = [...UPLOAD_EXTENSIONS, "text/plain", "application/pdf"].join(",");

// Line types that always show in capitals.
const UPPERCASE_TYPES = new Set(["scene-title", "character", "act-title"]);

// Lines whose text shows wrapped in "(" and ")" that the editor adds:
// parentheticals, and in a theater script scene descriptions (stage
// directions). Which kind of script is showing is set by App as it renders,
// so the text helpers below needn't be told.
let shownKind = FILM;
function setShownKind(kind) {
  shownKind = kind;
}

function isWrapped(type) {
  return type === "parenthetical" || (type === "scene-description" && shownKind === THEATER);
}

// Takes the parentheses off a stage direction that has them typed in: one
// pair around the whole text, or an unmatched "(" at the start or ")" at the
// end (a direction that ran over two paragraphs). Parentheses inside it stay.
function unwrapStageDirection(text) {
  const count = (pattern) => (text.match(pattern) ?? []).length;
  const opens = count(/\(/g);
  const closes = count(/\)/g);
  const startsOpen = /^\s*\(/.test(text);
  const endsClosed = /\)\s*$/.test(text);
  // Does the "(" at the start close only at the very end?
  const wrapsWhole = (() => {
    if (!startsOpen || !endsClosed) return false;
    const trimmed = text.trim();
    let depth = 0;
    for (let index = 0; index < trimmed.length; index += 1) {
      if (trimmed[index] === "(") depth += 1;
      if (trimmed[index] === ")") depth -= 1;
      if (depth === 0 && index < trimmed.length - 1) return false;
    }
    return depth === 0;
  })();
  let result = text;
  if (startsOpen && (wrapsWhole || opens > closes)) result = result.replace(/^(\s*)\(/, "$1");
  if (endsClosed && (wrapsWhole || closes > opens)) result = result.replace(/\)(\s*)$/, "$1");
  return result;
}

function cleanStoredText(type, text) {
  if (type === "parenthetical") return text.replace(/[()]/g, "");
  if (isWrapped(type)) return unwrapStageDirection(text);
  return text;
}

function editableText(line) {
  const cleaned = cleanStoredText(line.type, line.text);
  if (UPPERCASE_TYPES.has(line.type)) return cleaned.toUpperCase();
  return cleaned;
}

function parentheticalEditableText(line) {
  return `(${editableText(line)})`;
}

// Caret position at the end of a line's text: just inside the ")" for a
// parenthetical, since its input shows the text wrapped in parentheses.
function endCaret(type, text) {
  return boxOffsetShift(type) + cleanStoredText(type, text).length;
}

// Keeps a parenthetical's (or stage direction's) caret/selection between its "(" and ")".
function clampParentheticalSelection(element) {
  const max = Math.max(1, element.value.length - 1);
  const start = Math.min(Math.max(element.selectionStart, 1), max);
  const end = Math.min(Math.max(element.selectionEnd, 1), max);
  if (start !== element.selectionStart || end !== element.selectionEnd) {
    element.setSelectionRange(start, end);
  }
}

// The text inside a wrapped line's "(" and ")". A parenthetical keeps no
// parentheses of its own; a stage direction may have more inside.
function parseParentheticalInput(rawValue, type = "parenthetical") {
  let inner = rawValue;
  if (inner.startsWith("(")) inner = inner.slice(1);
  if (inner.endsWith(")")) inner = inner.slice(0, -1);
  return type === "parenthetical" ? inner.replace(/[()]/g, "") : inner;
}

// Which column and which part of it a dual dialogue box holds.
function dualField(field) {
  return { side: field.startsWith("left") ? "left" : "right", part: field.endsWith("Name") ? "name" : "text" };
}

function dualSides(line) {
  return {
    left: { name: "", text: "", ...line.dual?.left },
    right: { name: "", text: "", ...line.dual?.right },
  };
}

function dualValue(line, field) {
  const { side, part } = dualField(field);
  return dualSides(line)[side][part];
}

// Focus key of one box in a dual dialogue line (other lines use their id).
function dualKey(lineId, field) {
  return `${lineId}::${field}`;
}

function isDualEmpty(line) {
  const { left, right } = dualSides(line);
  return ![left.name, left.text, right.name, right.text].some((value) => value.trim());
}

// One column's speech, shaped like a dialogue line for the formatting helpers.
function dualSpeechLine(side) {
  return { type: "dialogue", text: side.text, styles: side.styles };
}

// A line switched into or out of dual dialogue. Out of it, a character line
// takes the first name and other types the first speech (whichever there is,
// if only one). Into it, the line's text becomes the first name (from a
// character line) or speech, unless it's already one of them, so Tab can
// cycle all the way around without losing either column.
function convertLineType(line, type) {
  const { left, right } = dualSides(line);
  if (type === DUAL) {
    const text = cleanStoredText(line.type, line.text);
    const known = [left.name, left.text].some((value) => value.trim().toUpperCase() === text.trim().toUpperCase());
    let nextLeft = left;
    if (text.trim() && !known) {
      nextLeft =
        line.type === "character"
          ? { ...left, name: text.toUpperCase() }
          : { ...left, text, styles: line.styles?.length ? line.styles : undefined };
    }
    return { ...line, type, text: "", styles: undefined, dual: { left: nextLeft, right } };
  }
  const fromName = type === "character" ? Boolean(left.name || !left.text) : !left.text && Boolean(left.name);
  const raw = fromName ? left.name : left.text;
  const text = cleanStoredText(type, raw);
  const styles = !fromName && type !== "character" ? adjustStylesForEdit(left.styles, raw, text) : undefined;
  return { ...line, type, text, styles: styles?.length ? styles : undefined };
}

// Fountain style: the first speech, a blank line, then the second speaker's
// name marked with ^ and their speech.
function dualPlainText(line) {
  const { left, right } = dualSides(line);
  const speech = (side, mark) =>
    [side.name.trim() ? `${side.name.trim().toUpperCase()}${mark}` : "", side.text].filter(Boolean).join("\n");
  return [speech(left, ""), speech(right, " ^")].filter(Boolean).join("\n\n");
}

// A new script opens on its first heading: a scene title, or for a play the
// first act's title.
function createBlankLines(kind = FILM) {
  return [{ id: crypto.randomUUID(), type: kind === THEATER ? "act-title" : "scene-title", text: "" }];
}

function untitledFor(kind) {
  return kind === THEATER ? UNTITLED_PLAY : UNTITLED;
}

function createScript(fields = {}) {
  const kind = scriptKind(fields);
  return { id: crypto.randomUUID(), title: untitledFor(kind), author: "", lines: createBlankLines(kind), ...fields, kind };
}

function isStoredScript(script) {
  return Boolean(script && typeof script.id === "string" && Array.isArray(script.lines) && script.lines.length);
}

function scriptName(script) {
  return script.title?.trim() || untitledFor(scriptKind(script));
}

// Saved scripts, newest format first: version 2's list, else version 1's
// single script, else one blank script.
function loadStoredScripts() {
  try {
    const stored = JSON.parse(localStorage.getItem(SCRIPTS_KEY));
    const scripts = Array.isArray(stored?.scripts) ? stored.scripts.filter(isStoredScript) : [];
    if (scripts.length) {
      const active = scripts.find((script) => script.id === stored.activeScriptId) ?? scripts[0];
      return { scripts, active };
    }
  } catch {
    // Fall through to the older format.
  }
  try {
    const legacy = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(legacy?.lines) && legacy.lines.length) {
      const script = createScript({
        title: legacy.title || UNTITLED,
        author: typeof legacy.author === "string" ? legacy.author : "",
        lines: legacy.lines,
      });
      return { scripts: [script], active: script };
    }
  } catch {
    // Nothing usable saved.
  }
  const script = createScript();
  return { scripts: [script], active: script };
}

// A play's front matter: the contact details on its title page, then the
// character breakdown, setting and time on pages of their own.
const CONTACT_FIELDS = [
  { id: "name", label: "Name" },
  { id: "address1", label: "Address" },
  { id: "address2", label: "Address continued" },
  { id: "phone", label: "Phone number" },
  { id: "email", label: "Email" },
];
const CAST_COLUMNS = [
  { id: "name", heading: "NAME", label: "Name" },
  { id: "age", heading: "AGE", label: "Age" },
  { id: "sex", heading: "SEX", label: "Sex" },
  { id: "details", heading: "DETAILS", label: "Details and relationships" },
];
const FRONT_HEADINGS = { characters: "CHARACTER BREAKDOWN", setting: "SETTING", time: "TIME" };
const FRONT_PLACEHOLDERS = { setting: "Where the play takes place", time: "When the play takes place" };

function createCharacter(fields = {}) {
  return { name: "", age: "", sex: "", details: "", ...fields, id: crypto.randomUUID() };
}

// Fills in whatever a stored script's front matter is missing. Scripts saved
// before there was any have none at all.
function normalizeFront(front) {
  return {
    contact: Object.fromEntries(CONTACT_FIELDS.map(({ id }) => [id, front?.contact?.[id] ?? ""])),
    characters: front?.characters?.length ? front.characters : [createCharacter()],
    setting: front?.setting ?? "",
    time: front?.time ?? "",
  };
}

function isCharacterBlank(character) {
  return CAST_COLUMNS.every(({ id }) => !character[id].trim());
}

function contactLines(front) {
  return CONTACT_FIELDS.map(({ id }) => front.contact[id].trim()).filter(Boolean);
}

function hasFrontPages(front) {
  return Boolean(front.setting.trim() || front.time.trim() || !front.characters.every(isCharacterBlank));
}

// Which box two versions of the front matter differ in, for undo steps.
function changedFrontField(before, after) {
  const contact = CONTACT_FIELDS.find(({ id }) => before.contact[id] !== after.contact[id]);
  if (contact) return `contact-${contact.id}`;
  for (const [index, character] of after.characters.entries()) {
    const previous = before.characters[index];
    const column = CAST_COLUMNS.find(({ id }) => character[id] !== previous?.[id]);
    if (column) return `${character.id}-${column.id}`;
  }
  return before.setting !== after.setting ? "setting" : "time";
}

// The front matter pages as a list of blocks, each measured and placed whole.
// `gap` is the space above a block that isn't first on its page.
function frontBlocks(front) {
  const heading = (field, gap) => ({ id: `front-heading-${field}`, type: "heading", field, gap, keepWithNext: true });
  return [
    heading("characters", 0),
    { id: "front-columns", type: "columns", gap: LINE_HEIGHT, keepWithNext: true },
    ...front.characters.map((character) => ({ id: `front-${character.id}`, type: "character", character, gap: LINE_HEIGHT })),
    heading("setting", 3 * LINE_HEIGHT),
    { id: "front-setting", type: "text", field: "setting", gap: LINE_HEIGHT },
    heading("time", 3 * LINE_HEIGHT),
    { id: "front-time", type: "text", field: "time", gap: LINE_HEIGHT },
  ];
}

// Splits the front matter into pages, each an array of { block, gap }.
function paginateFront(blocks, measuredHeights) {
  const heightOf = (block) => measuredHeights[block.id] ?? LINE_HEIGHT;
  const pages = [[]];
  let used = 0;
  blocks.forEach((block, index) => {
    let needed = heightOf(block);
    for (let next = index; blocks[next].keepWithNext; next += 1) {
      needed += blocks[next + 1].gap + heightOf(blocks[next + 1]);
    }
    if (pages.at(-1).length && used + block.gap + needed > PAGE_CONTENT_HEIGHT) {
      pages.push([]);
      used = 0;
    }
    const gap = pages.at(-1).length ? block.gap : 0;
    pages.at(-1).push({ block, gap });
    used += gap + heightOf(block);
  });
  return pages;
}

function romanNumeral(number) {
  let rest = number;
  let roman = "";
  for (const [value, digits] of [[100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]]) {
    for (; rest >= value; rest -= value) roman += digits;
  }
  return roman;
}

function freshHistory() {
  return { past: [], future: [], current: null, lastChange: 0, burstStart: 0, applying: false, lastTarget: null };
}

function displayText(line) {
  const cleaned = cleanStoredText(line.type, line.text);
  if (UPPERCASE_TYPES.has(line.type)) return cleaned.toUpperCase();
  if (isWrapped(line.type) && cleaned.trim()) return `(${cleaned})`;
  return cleaned;
}

// The exact text a line shows on the page (matches the editor's input value).
function sheetText(line) {
  if (isWrapped(line.type)) return parentheticalEditableText(line);
  return editableText(line);
}

// Rough height used only until a line has been measured in the DOM.
function estimateLineHeight(line) {
  if (line.type === DUAL) {
    const { left, right } = dualSides(line);
    const rows = Math.max(1, ...[left.text, right.text].map((text) => Math.ceil(text.length / 28)));
    return (rows + 1) * LINE_HEIGHT;
  }
  const charsPerRow = line.type === "dialogue" ? 40 : line.type === "parenthetical" ? 31 : 60;
  const rows = Math.max(1, Math.ceil(sheetText(line).length / charsPerRow));
  return rows * LINE_HEIGHT;
}

// Groups a character cue with the parentheticals/dialogue that follow it so a
// speech stays together across page breaks.
function groupBlocks(scriptLines) {
  const blocks = [];
  for (const line of scriptLines) {
    const continuesSpeech = line.type === "parenthetical" || line.type === "dialogue";
    const lastBlock = blocks[blocks.length - 1];
    if (continuesSpeech && lastBlock?.type === "speech") {
      lastBlock.lines.push(line);
    } else {
      blocks.push({ type: line.type === "character" ? "speech" : line.type, lines: [line] });
    }
  }
  return blocks;
}

const HEADING_TYPES = new Set(["act-title", "scene-title"]);

// The scene list: one entry per act title and scene title, in script order.
// A scene runs from its title up to the next heading; an act runs up to the
// next act title. `start` and `end` are line indexes, end exclusive, so
// moving an entry moves lines[start..end). Scenes are numbered from 1, and
// in a play from 1 again in each act.
function buildOutline(scriptLines) {
  const entries = [];
  let act = null;
  let sceneNumber = 0;
  scriptLines.forEach((line, index) => {
    if (!HEADING_TYPES.has(line.type)) return;
    if (line.type === "act-title") {
      act = { id: line.id, type: line.type, start: index, number: null, inAct: false };
      entries.push(act);
      sceneNumber = 0;
      return;
    }
    sceneNumber += 1;
    entries.push({ id: line.id, type: line.type, start: index, number: sceneNumber, inAct: Boolean(act) });
  });
  entries.forEach((entry, entryIndex) => {
    const later = entries.slice(entryIndex + 1);
    const stop = entry.type === "act-title" ? later.find((other) => other.type === "act-title") : later[0];
    entry.end = stop?.start ?? scriptLines.length;
  });
  return entries;
}

// Where an outline entry can land, as line indexes to go before: before any
// heading (or, for an act, any act title), or at the very end. Every entry
// covers the lines up to the next one, so landing before a scene title puts
// a scene between two scenes, and before an act title at the end of the act
// above.
function outlineDropSlots(outline, entry, lineCount) {
  const starts = outline
    .filter((other) => entry.type === "scene-title" || other.type === "act-title")
    .map((other) => other.start);
  return [...starts, lineCount];
}

// The nearest scrolling box around an element, else the window.
function scrollParent(element) {
  for (let node = element?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

// Splits lines into pages using measured line heights. Returns an array of
// pages, each an array of { line, gapBefore }.
function paginateLines(scriptLines, measuredHeights) {
  const heightOf = (line) => measuredHeights[line.id] ?? estimateLineHeight(line);
  const blocks = groupBlocks(scriptLines);
  const pages = [];
  let page = [];
  let used = 0;
  const capacity = PAGE_CONTENT_HEIGHT;

  function startNewPage() {
    pages.push(page);
    page = [];
    used = 0;
  }

  function place(line, gapBefore) {
    page.push({ line, gapBefore });
    used += (gapBefore ? BLOCK_GAP : 0) + heightOf(line);
  }

  blocks.forEach((block, blockIndex) => {
    let needed = block.lines.reduce((sum, line) => sum + heightOf(line), 0);

    // Keep a heading (an act title, a scene title, or both in a row) with
    // the start of whatever follows it.
    if (HEADING_TYPES.has(block.type)) {
      let after = blockIndex + 1;
      while (HEADING_TYPES.has(blocks[after]?.type)) {
        needed += BLOCK_GAP + blocks[after].lines.reduce((sum, line) => sum + heightOf(line), 0);
        after += 1;
      }
      if (blocks[after]) {
        needed += BLOCK_GAP + blocks[after].lines.slice(0, 2).reduce((sum, line) => sum + heightOf(line), 0);
      }
    }

    const gap = page.length > 0 ? BLOCK_GAP : 0;
    // Each act of a play starts on a new page.
    const startsAct = block.type === "act-title";
    if (page.length > 0 && (startsAct || (used + gap + needed > capacity && needed <= PAGE_CONTENT_HEIGHT))) {
      startNewPage();
    }

    // Normally the whole block fits now; a block longer than a page splits by line.
    block.lines.forEach((line, lineIndex) => {
      const lineGap = lineIndex === 0 && page.length > 0 ? BLOCK_GAP : 0;
      if (page.length > 0 && used + lineGap + heightOf(line) > capacity) {
        startNewPage();
        place(line, false);
      } else {
        place(line, lineGap > 0);
      }
    });
  });

  if (page.length > 0 || pages.length === 0) pages.push(page);
  return pages;
}

function sheetLineClass(line, gapBefore) {
  return `sheet-line sheet-line--${line.type}${gapBefore ? " has-gap" : ""}`;
}

// The top margin of a script page: "Title by Author" in light gray at the
// left and the page number at the right, on one line. The first page shows
// neither, like the title page.
function runningHeaderText(title, author) {
  const name = title.trim();
  const by = author.trim();
  return [name, by && `by ${by}`].filter(Boolean).join(" ");
}

function PageHeader({ pageIndex, title, author }) {
  if (pageIndex === 0) return null;
  return (
    <>
      <div className="sheet-running-header">{runningHeaderText(title, author)}</div>
      <div className="sheet-number">{pageIndex + 1}.</div>
    </>
  );
}

// One block of the front matter as plain text, for the PDF and for measuring.
function FrontBlockSheet({ block, front }) {
  if (block.type === "heading") return <div className="front-heading">{FRONT_HEADINGS[block.field]}</div>;
  // The extra space keeps a last, empty line as tall as it is in the editor.
  if (block.type === "text") return <div className="front-text">{`${front[block.field]} `}</div>;
  return (
    <div className={`cast-row${block.type === "columns" ? " front-heading" : ""}`}>
      {CAST_COLUMNS.map(({ id, heading }) => (
        <div className="cast-cell" key={id}>
          {block.type === "columns" ? heading : block.character[id] || " "}
        </div>
      ))}
    </div>
  );
}

// A text box in the front matter that grows to fit its text. Typing can push
// its block onto another page, which makes a new box: focusRef, the key and
// caret of the box being typed in, carries the focus over. Setting focusRef
// to a box that isn't there yet focuses it when it appears.
function FrontField({ fieldKey, value, label, placeholder = label, multiline = false, focusRef, onChange, onEnter }) {
  const ref = useRef(null);
  useLayoutEffect(() => fitTitleHeight(ref.current), [value]);
  useLayoutEffect(() => {
    const pending = focusRef.current;
    if (pending?.key !== fieldKey || document.activeElement === ref.current) return;
    ref.current.focus({ preventScroll: true });
    ref.current.setSelectionRange(pending.start, pending.end);
    ref.current.scrollIntoView({ block: "nearest" });
  }, []);
  const remember = ({ type, currentTarget }) => {
    // A new row waiting for the focus outranks the box it was added from.
    if (type !== "focus" && focusRef.current?.isNew && focusRef.current.key !== fieldKey) return;
    focusRef.current = { key: fieldKey, start: currentTarget.selectionStart, end: currentTarget.selectionEnd };
  };
  return (
    <textarea
      ref={ref}
      rows={1}
      className="front-field"
      data-front-field={fieldKey}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onFocus={remember}
      onSelect={remember}
      onBlur={() => {
        if (focusRef.current?.key === fieldKey) focusRef.current = null;
      }}
      onChange={(event) => {
        remember(event);
        onChange(multiline ? event.target.value : event.target.value.replace(/\s*\n\s*/g, " "));
      }}
      onKeyDown={(event) => {
        if (multiline || event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onEnter?.(event);
      }}
    />
  );
}

// Static, print-only copy of the on-screen pages. The editor's inputs don't
// print reliably, so the PDF is rendered from plain text using the exact same
// pagination and page geometry as the screen. A title page comes first:
// the title, "By" and the author, centered across and down the page.
function PrintScript({ title, author, front, frontPages, pages, kind }) {
  return (
    <div className="print-script" aria-hidden="true">
      <div className={`sheet print-sheet title-sheet ${kindClass(kind)}`}>
        <div className="title-page">
          <div className="title-page-title">{title.trim() || " "}</div>
          {author.trim() && (
            <>
              <div className="title-page-by">By</div>
              <div className="title-page-author">{author.trim()}</div>
            </>
          )}
        </div>
        {kind === THEATER && (
          <div className="title-page-contact">
            {contactLines(front).map((text, index) => (
              <div key={index}>{text}</div>
            ))}
          </div>
        )}
      </div>
      {frontPages.map((blocks, pageIndex) => (
        <div className={`sheet print-sheet ${kindClass(kind)}`} key={`print-front-${pageIndex}`}>
          <div className="sheet-number">{romanNumeral(pageIndex + 1)}.</div>
          {blocks.map(({ block, gap }) => (
            <div style={{ marginTop: gap }} key={block.id}>
              <FrontBlockSheet block={block} front={front} />
            </div>
          ))}
        </div>
      ))}
      {pages.map((pageLines, pageIndex) => (
        <div className={`sheet print-sheet ${kindClass(kind)}`} key={`print-page-${pageIndex}`}>
          <PageHeader pageIndex={pageIndex} title={title} author={author} />
          {pageLines.map(({ line, gapBefore }) => (
            <div className={sheetLineClass(line, gapBefore)} key={line.id}>
              {line.type === DUAL ? (
                <DualDialogueSheet line={line} />
              ) : sheetText(line) ? (
                <FormattedLineText line={line} />
              ) : (
                " "
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// Dual dialogue on a page: names side by side, then their speeches. The
// editor lays out its boxes in the same grid (.dual-dialogue-grid).
function DualDialogueSheet({ line }) {
  const sides = dualSides(line);
  return (
    <div className="dual-dialogue-grid">
      {DUAL_FIELDS.map((field) => {
        const { side, part } = dualField(field);
        const value = sides[side][part];
        return (
          <div className={`dual-cell dual-cell--${field}`} key={field}>
            {!value ? " " : part === "name" ? value.toUpperCase() : <FormattedLineText line={dualSpeechLine(sides[side])} />}
          </div>
        );
      })}
    </div>
  );
}

// Hidden copy of every line, and every front matter block, at page width,
// used to measure real heights.
function LineMeasurer({ lines, front, blocks, measureRef, kind }) {
  return (
    <div className={`line-measurer ${kindClass(kind)}`} ref={measureRef} aria-hidden="true">
      {lines.map((line) => (
        <div className={sheetLineClass(line, false)} data-line-id={line.id} key={line.id}>
          {line.type === DUAL ? <DualDialogueSheet line={line} /> : sheetText(line) || " "}
        </div>
      ))}
      {blocks.map((block) => (
        <div data-line-id={block.id} key={block.id}>
          <FrontBlockSheet block={block} front={front} />
        </div>
      ))}
    </div>
  );
}

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

// Plain-text copy in Fountain style: one element per line, a blank line
// between elements, none inside a speech. Pastes cleanly and re-imports.
// `front` is a play's front matter, null for film; takeFrontMatter reads it
// back. Pages of it with nothing filled in are left out.
function scriptToPlainText(scriptTitle, scriptAuthor, scriptLines, front = null) {
  const header = [scriptTitle.trim(), scriptAuthor.trim() ? `by ${scriptAuthor.trim()}` : ""].filter(Boolean);
  const body = groupBlocks(scriptLines).map((block) =>
    block.lines.map((line) => (line.type === DUAL ? dualPlainText(line) : displayText(line))).join("\n"),
  );
  const frontParts = [];
  if (front) {
    frontParts.push(contactLines(front).join("\n"));
    if (hasFrontPages(front)) {
      const rows = front.characters
        .filter((character) => !isCharacterBlank(character))
        .map((character) => CAST_COLUMNS.map(({ id }) => character[id].trim()).join(" | "));
      frontParts.push(
        FRONT_HEADINGS.characters,
        [CAST_COLUMNS.map(({ heading }) => heading).join(" | "), ...rows].join("\n"),
        `${FRONT_HEADINGS.setting}\n${front.setting.trim()}`.trim(),
        // No blank lines inside: the first one ends the front matter.
        `${FRONT_HEADINGS.time}\n${front.time.trim().replace(/\n\s*\n/g, "\n")}`.trim(),
      );
    }
  }
  return [header.join("\n"), ...frontParts, ...body].filter(Boolean).join("\n\n");
}

// Rich-text copy for word processors and docs: screenplay indents and spacing.
function scriptToHtml(scriptTitle, scriptAuthor, scriptLines, kind = FILM, front = null) {
  const font = "font-family:'Courier Prime','Courier New',Courier,monospace;font-size:12pt;line-height:1;";
  const typeStyle = {
    "scene-title": "",
    "scene-description": "",
    character: "text-align:center;",
    parenthetical: "margin-left:1.44in;margin-right:1.44in;",
    dialogue: "margin-left:1in;margin-right:1in;",
    ...(kind === THEATER && {
      "act-title": "text-align:center;font-weight:bold;text-decoration:underline;",
      "scene-title": "text-align:center;font-weight:bold;",
      "scene-description": "margin-left:1.625in;font-style:italic;",
      character: "margin-left:3in;",
      dialogue: "",
    }),
  };
  const paragraph = (html, style) => `<p style="margin:0;${font}${style}">${html || "&nbsp;"}</p>`;
  const parts = [];
  // The title page: title, By, author, then a page break.
  const titlePage = [scriptTitle.trim() && [scriptTitle.trim(), "font-weight:bold;"]];
  if (scriptAuthor.trim()) titlePage.push(["By", "margin-top:12pt;"], [scriptAuthor.trim(), "margin-top:12pt;"]);
  const contact = front ? contactLines(front) : [];
  contact.forEach((text, index) => titlePage.push([text, `text-align:right;${index === 0 ? "margin-top:48pt;" : ""}`]));
  titlePage.filter(Boolean).forEach(([text, style], index, all) => {
    const pageBreak = index === all.length - 1 ? "page-break-after:always;" : "";
    parts.push(paragraph(escapeHtml(text), `text-align:center;${style}${pageBreak}`));
  });
  if (front && hasFrontPages(front)) {
    const heading = (field) =>
      paragraph(`<b>${FRONT_HEADINGS[field]}</b>`, `font-weight:bold;${field === "characters" ? "" : "margin-top:36pt;"}`);
    const text = (field, style = "") =>
      paragraph(escapeHtml(front[field].trim()).replace(/\n/g, "<br>"), `margin-top:12pt;${style}`);
    const row = (cells, style = "") =>
      `<tr>${cells.map((cell) => `<td style="vertical-align:top;padding:0 0.2in 12pt 0;">${paragraph(cell, style)}</td>`).join("")}</tr>`;
    const rows = front.characters
      .filter((character) => !isCharacterBlank(character))
      .map((character) => row(CAST_COLUMNS.map(({ id }) => escapeHtml(character[id].trim()))));
    parts.push(
      heading("characters"),
      `<table style="width:100%;border-collapse:collapse;margin-top:12pt;">${row(
        CAST_COLUMNS.map((column) => `<b>${column.heading}</b>`),
        "font-weight:bold;",
      )}${rows.join("")}</table>`,
      heading("setting"),
      text("setting"),
      heading("time"),
      text("time", "page-break-after:always;"),
    );
  }
  groupBlocks(scriptLines).forEach((block, blockIndex) => {
    block.lines.forEach((line, lineIndex) => {
      // Each act starts a new page, as on screen.
      const actBreak = line.type === "act-title" && blockIndex > 0 ? "page-break-before:always;" : "";
      const gap = actBreak || (lineIndex === 0 && parts.length > 0) ? `margin-top:12pt;${actBreak}` : "";
      if (line.type === DUAL) {
        const columns = Object.values(dualSides(line)).map(
          (side) =>
            `<td style="width:50%;vertical-align:top;padding:0 0.12in;">${paragraph(
              escapeHtml(side.name.trim().toUpperCase()),
              "text-align:center;",
            )}${paragraph(formattedLineHtml(dualSpeechLine(side)), "")}</td>`,
        );
        parts.push(`<table style="width:100%;border-collapse:collapse;${gap}"><tr>${columns.join("")}</tr></table>`);
        return;
      }
      parts.push(paragraph(formattedLineHtml(line), `${typeStyle[line.type] ?? ""}${gap}`));
    });
  });
  return `<div>${parts.join("")}</div>`;
}

// Inline formatting. A line can carry `styles`: ranges over its stored text,
// each { start, end, type } with type "bold" | "italic" | "strike".
const FORMAT_TYPES = ["bold", "italic", "strike"];

// Merges overlapping/touching ranges of the same type and drops empty ones.
function normalizeStyles(styles) {
  const result = [];
  for (const type of FORMAT_TYPES) {
    const ranges = styles
      .filter((range) => range.type === type && range.end > range.start)
      .sort((a, b) => a.start - b.start);
    for (const range of ranges) {
      const last = result[result.length - 1];
      if (last && last.type === type && range.start <= last.end) {
        last.end = Math.max(last.end, range.end);
      } else {
        result.push({ start: range.start, end: range.end, type });
      }
    }
  }
  return result;
}

function isFormatted(styles, type, start, end) {
  return normalizeStyles(styles).some((range) => range.type === type && range.start <= start && range.end >= end);
}

// Turns `type` on for [start, end) if any of it is unformatted, else off.
function toggleStyleRange(styles, type, start, end) {
  if (!isFormatted(styles, type, start, end)) {
    return normalizeStyles([...styles, { start, end, type }]);
  }
  const result = [];
  for (const range of styles) {
    if (range.type !== type || range.end <= start || range.start >= end) {
      result.push(range);
      continue;
    }
    if (range.start < start) result.push({ ...range, end: start });
    if (range.end > end) result.push({ ...range, start: end });
  }
  return normalizeStyles(result);
}

// Moves style ranges to follow a text edit. Text typed right after formatted
// text continues the formatting, like a word processor.
function adjustStylesForEdit(styles, oldText, newText) {
  if (!styles?.length || oldText === newText) return styles;
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldText.length - prefix &&
    suffix < newText.length - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const removed = oldText.length - prefix - suffix;
  const inserted = newText.length - prefix - suffix;
  const removedEnd = prefix + removed;
  const delta = inserted - removed;

  const moved = styles.map((range) => {
    let start;
    if (range.start < prefix) start = range.start;
    else if (range.start >= removedEnd && !(range.start === prefix && removed === 0)) start = range.start + delta;
    else if (range.start === prefix && removed === 0) start = range.start + inserted;
    else start = prefix + inserted;

    let end;
    if (range.end < prefix) end = range.end;
    else if (range.end === prefix && removed === 0) end = range.end + inserted;
    else if (range.end >= removedEnd) end = range.end + delta;
    else end = prefix + inserted;

    return { ...range, start, end };
  });
  return normalizeStyles(moved);
}

// Splits text into runs with the formatting types active on each.
function styledRuns(text, styles) {
  if (!styles?.length) return [{ text, types: [] }];
  const points = new Set([0, text.length]);
  for (const range of styles) {
    points.add(Math.max(0, Math.min(text.length, range.start)));
    points.add(Math.max(0, Math.min(text.length, range.end)));
  }
  const sorted = [...points].sort((a, b) => a - b);
  const runs = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const [from, to] = [sorted[i], sorted[i + 1]];
    if (from === to) continue;
    const types = FORMAT_TYPES.filter((type) =>
      styles.some((range) => range.type === type && range.start <= from && range.end >= to),
    );
    runs.push({ text: text.slice(from, to), types });
  }
  return runs;
}

// A line's page text with its formatting, as React elements.
function FormattedLineText({ line }) {
  const runs = styledRuns(editableText(line), line.styles);
  const content = runs.map((run, index) =>
    run.types.length ? (
      <span key={index} className={run.types.map((type) => `fmt-${type}`).join(" ")}>
        {run.text}
      </span>
    ) : (
      run.text
    ),
  );
  if (isWrapped(line.type)) return <>({content})</>;
  return <>{content}</>;
}

// A line's display text with its formatting, as HTML (for rich-text copy).
function formattedLineHtml(line) {
  const tags = { bold: "strong", italic: "em", strike: "s" };
  const text = editableText(line);
  const html = styledRuns(text, line.styles)
    .map((run) =>
      run.types.reduce((inner, type) => `<${tags[type]}>${inner}</${tags[type]}>`, escapeHtml(run.text)),
    )
    .join("");
  return isWrapped(line.type) && text.trim() ? `(${html})` : html;
}

// The word around a caret, as [start, end), or null if the caret isn't in one.
function wordAt(text, caret) {
  let start = caret;
  let end = caret;
  while (start > 0 && /\S/.test(text[start - 1])) start -= 1;
  while (end < text.length && /\S/.test(text[end])) end += 1;
  return end > start ? [start, end] : null;
}

// Opens the line type menu below its toggle, or above it when the bottom of
// the window (or the script tabs pinned there) would cut it off. The desk grows
// with the pages, so scrolling can't bring a menu that hangs past them into
// view. If neither side has room it takes the roomier one and scrolls inside.
const MENU_GAP = 4;
const MENU_EDGE_MARGIN = 8;
function placeLineTypeMenu(menu) {
  if (!menu) return;
  delete menu.dataset.placement;
  menu.style.maxHeight = "";

  const anchor = menu.parentElement.getBoundingClientRect();
  const height = menu.offsetHeight;
  const tabs = document.querySelector(".script-tabs")?.getBoundingClientRect();
  const bottomEdge = Math.min(window.innerHeight, tabs?.height ? tabs.top : Infinity) - MENU_EDGE_MARGIN;
  const spaceBelow = bottomEdge - (anchor.bottom + MENU_GAP);
  const spaceAbove = anchor.top - MENU_GAP - MENU_EDGE_MARGIN;
  if (height <= spaceBelow) return;

  const opensAbove = height <= spaceAbove || spaceAbove > spaceBelow;
  if (opensAbove) menu.dataset.placement = "above";
  const space = opensAbove ? spaceAbove : spaceBelow;
  if (height > space) menu.style.maxHeight = `${Math.max(space, 0)}px`;
}

// Width of text in the screenplay font, for placing the ghost name suggestion.
const SCRIPT_FONT = `${LINE_HEIGHT}px "Courier Prime", "Courier New", Courier, monospace`;
let textMeasureContext = null;
function scriptTextWidth(text) {
  if (!text) return 0;
  textMeasureContext ??= document.createElement("canvas").getContext("2d");
  textMeasureContext.font = SCRIPT_FONT;
  return textMeasureContext.measureText(text).width;
}

// Character names ranked for suggesting on the character line at `index`.
// The most likely next speaker comes first: in a back-and-forth that's the
// person who spoke before the last speaker. Then everyone else by how
// recently they spoke, then names that only appear later in the script.
// Who speaks in a line, in the order they speak: a character line's name, or
// both names of a dual dialogue line.
function speakerNames(line) {
  const names =
    line.type === "character" ? [line.text] : line.type === DUAL ? Object.values(dualSides(line)).map((side) => side.name) : [];
  return names.map((name) => name.trim().toUpperCase()).filter(Boolean);
}

function rankCharacterNames(scriptLines, index) {
  const recent = [];
  for (let i = index - 1; i >= 0; i -= 1) {
    for (const name of speakerNames(scriptLines[i]).reverse()) {
      if (!recent.includes(name)) recent.push(name);
    }
  }
  const later = [];
  for (let i = index + 1; i < scriptLines.length; i += 1) {
    for (const name of speakerNames(scriptLines[i])) {
      if (!recent.includes(name) && !later.includes(name)) later.push(name);
    }
  }
  const [lastSpeaker, ...others] = recent;
  return { lastSpeaker, ranked: [...others, ...(lastSpeaker ? [lastSpeaker] : []), ...later] };
}

// The name to suggest for a character line, or null. With nothing typed yet it
// never suggests the person who just spoke.
function suggestCharacterName(scriptLines, line) {
  const index = scriptLines.findIndex((candidate) => candidate.id === line.id);
  if (index < 0) return null;
  const typed = line.text.trim().toUpperCase();
  const { lastSpeaker, ranked } = rankCharacterNames(scriptLines, index);
  const match = ranked.find(
    (name) => name.startsWith(typed) && name !== typed && (typed || name !== lastSpeaker),
  );
  return match ?? null;
}

// The name to suggest for a name box in dual dialogue, or null. With nothing
// typed, the first box skips whoever just spoke and the second skips the first.
function suggestDualName(scriptLines, line, field) {
  const index = scriptLines.findIndex((candidate) => candidate.id === line.id);
  if (index < 0) return null;
  const typed = dualValue(line, field).trim().toUpperCase();
  const { lastSpeaker, ranked } = rankCharacterNames(scriptLines, index);
  const avoid = field === "rightName" ? dualSides(line).left.name.trim().toUpperCase() : lastSpeaker;
  return ranked.find((name) => name.startsWith(typed) && name !== typed && (typed || name !== avoid)) ?? null;
}

// Which visual row the caret is on in a wrapping textarea, and how many rows it has.
function caretRowInfo(element, caret = element.selectionStart) {
  if (element.tagName !== "TEXTAREA") return { row: 0, rows: 1 };
  const style = getComputedStyle(element);
  const mirror = document.createElement("div");
  for (const prop of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textTransform"]) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    width: `${element.clientWidth}px`,
    left: "-10000px",
    top: "0",
  });
  mirror.textContent = element.value.slice(0, caret);
  const marker = document.createElement("span");
  marker.textContent = element.value.slice(caret) || ".";
  mirror.append(marker);
  document.body.append(mirror);
  const lineHeight = parseFloat(style.lineHeight) || LINE_HEIGHT;
  const row = Math.round(marker.offsetTop / lineHeight);
  const rows = Math.max(1, Math.round(mirror.scrollHeight / lineHeight));
  mirror.remove();
  return { row, rows };
}

// A parenthetical's text box shows "(" and ")" around the stored text, so its
// box positions are one more than positions in the text.
function boxOffsetShift(type) {
  return isWrapped(type) ? 1 : 0;
}

function toTextOffset(line, boxOffset) {
  const length = cleanStoredText(line.type, line.text).length;
  return Math.min(Math.max(boxOffset - boxOffsetShift(line.type), 0), length);
}

function toBoxOffset(line, textOffset) {
  return textOffset + boxOffsetShift(line.type);
}

// Which character in a line's text box is nearest a point on screen. Lays an
// invisible copy of the box's text over it and asks the browser which
// character is under the point (text boxes don't answer that themselves).
function boxOffsetAtPoint(element, x, y) {
  const host = element.offsetParent ?? element.parentElement;
  const style = getComputedStyle(element);
  const mirror = document.createElement("div");
  for (const prop of [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "textTransform",
    "textAlign",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "boxSizing",
  ]) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, {
    position: "absolute",
    left: `${element.offsetLeft}px`,
    top: `${element.offsetTop}px`,
    width: `${element.offsetWidth}px`,
    height: `${element.offsetHeight}px`,
    margin: "0",
    whiteSpace: element.tagName === "TEXTAREA" ? "pre-wrap" : "pre",
    overflowWrap: "break-word",
    color: "transparent",
    zIndex: "9999",
  });
  mirror.textContent = element.value;
  host.append(mirror);
  const rect = mirror.getBoundingClientRect();
  let offset = null;
  if (y < rect.top) offset = 0;
  else if (y > rect.bottom) offset = element.value.length;
  else if (mirror.firstChild) {
    const pointX = Math.min(Math.max(x, rect.left + 1), rect.right - 1);
    const pointY = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
    const text = mirror.firstChild;
    const position = document.caretPositionFromPoint?.(pointX, pointY);
    if (position?.offsetNode === text) offset = position.offset;
    if (offset === null) {
      const range = document.caretRangeFromPoint?.(pointX, pointY);
      if (range?.startContainer === text) offset = range.startOffset;
    }
  }
  mirror.remove();
  return offset ?? (x < rect.left + rect.width / 2 ? 0 : element.value.length);
}

// Styles for text[from, to) of a line, moved to start at `at`.
function sliceStyles(styles, from, to, at) {
  return (styles ?? [])
    .map((range) => ({ ...range, start: Math.max(range.start, from), end: Math.min(range.end, to) }))
    .filter((range) => range.end > range.start)
    .map((range) => ({ ...range, start: range.start - from + at, end: range.end - from + at }));
}

function looksUppercase(text) {
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length > 0 && letters === letters.toUpperCase();
}

// Play headings: "ACT TWO", "ACT 2", and "(SCENE 1)" or "SCENE 1".
const actTitlePattern = /^ACT\s+(?:[A-Z]+|\d+)\b.{0,30}$/i;
const theaterScenePattern = /^\(?\s*SCENE\s+(?:[A-Z]+|\d+)\b.{0,30}?\)?$/i;

function classifyLine(text, previousType, kind = FILM) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (kind === THEATER && looksUppercase(trimmed)) {
    if (actTitlePattern.test(trimmed)) return "act-title";
    if (theaterScenePattern.test(trimmed)) return "scene-title";
  }
  if (sceneHeadingPattern.test(trimmed)) return "scene-title";
  // In a play, a "(...)" outside a speech is a stage direction, and so is
  // one that opens here and closes on a later line.
  const inSpeech = previousType === "character" || previousType === "parenthetical";
  if (kind === THEATER && !inSpeech && trimmed.startsWith("(")) return "scene-description";
  if (/^\(.+\)$/.test(trimmed)) return "parenthetical";
  if (previousType === "character" || previousType === "parenthetical") return "dialogue";
  if (transitionPattern.test(trimmed)) return "scene-title";
  if (looksUppercase(trimmed) && trimmed.length <= 32 && !/[.!?]$/.test(trimmed)) return "character";
  return "scene-description";
}

// "BLACKOUT", "Blackout.", "(Slow blackout.)": always a stage direction,
// even right under a speech.
function isBlackout(text) {
  const trimmed = text.trim();
  if (/^\(?\s*black\s+out[.!]?\s*\)?$/i.test(trimmed)) return true;
  return /\bblack-?out\b/i.test(trimmed) && trimmed.split(/\s+/).length <= 5;
}

// Short lines on their own that are directions, never a speaker's name.
const notSpeakerNames = new Set([
  "BEAT", "PAUSE", "SILENCE", "CURTAIN", "END", "THE END", "END OF PLAY", "END OF SCENE",
  "LIGHTS UP", "LIGHTS DOWN", "LIGHTS OUT", "INTERMISSION", "LATER", "CONTINUOUS",
]);

// The name a line would be if it were a speaker's cue on its own line:
// "Mom", "MRS. HALE", "Dad:", "Jo (O.S.)". Null when it can't be one.
function speakerKey(text) {
  const name = text.trim().replace(/\s*:$/, "").replace(/\s*\([^()]*\)$/, "").trim();
  if (!name || name.length > 32 || name.split(/\s+/).length > 4) return null;
  if (!/^[A-Z]/.test(name) || /[.!?,;:"]$/.test(name) || /[,;!?"()]/.test(name)) return null;
  if (sceneHeadingPattern.test(name) || transitionPattern.test(name) || actTitlePattern.test(name) || theaterScenePattern.test(name)) return null;
  const key = name.toUpperCase().replace(/\s+/g, " ");
  if (notSpeakerNames.has(key) || isBlackout(name)) return null;
  return key;
}

// Old scripts typed flush left mark a speech only by the speaker's name on a
// line of its own, the speech on the line under it. A short name line that
// keeps coming back is a speaker. Returns the set of those names.
function findSpeakers(entries) {
  const keys = entries.map(({ text }) => speakerKey(text));
  const repeated = (counts) => new Set([...counts].filter(([, count]) => count >= 2).map(([key]) => key));

  // Every short line that turns up twice, with something under it.
  const firstCounts = new Map();
  keys.forEach((key, index) => {
    if (key && index + 1 < keys.length) firstCounts.set(key, (firstCounts.get(key) ?? 0) + 1);
  });
  const candidates = repeated(firstCounts);

  // Read through again: the line under a name is its speech, not a name,
  // so a repeated short reply ("Yes") doesn't count as a speaker.
  const counts = new Map();
  for (let index = 0; index < keys.length - 1; index += 1) {
    if (!candidates.has(keys[index])) continue;
    counts.set(keys[index], (counts.get(keys[index]) ?? 0) + 1);
    index += 1;
  }
  return repeated(counts);
}

const authorLinePattern = /^(?:written\s+)?by(?:\s+(.+))?$/i;

// Pulls a title and author off the top of imported text: Sketchy's own
// "Title / by Author" header (PDF or copied text), or a Fountain title page
// ("Title: ...", "Author: ..."). Returns the lines that remain.
function takeTitleHeader(entries) {
  const header = { title: "", author: "" };
  if (!entries.length) return { ...header, entries };

  // Fountain title page: "Key: value" lines up to the first blank line.
  if (/^title\s*:/i.test(entries[0].text)) {
    let end = 1;
    while (end < entries.length && entries[end].continues) end += 1;
    for (const { text } of entries.slice(0, end)) {
      const [, key, value] = text.match(/^([A-Za-z ]+?)\s*:\s*(.*)$/) ?? [];
      if (/^title$/i.test(key ?? "")) header.title = value;
      if (/^(authors?|written by)$/i.test(key ?? "")) header.author = value;
    }
    return { ...header, entries: entries.slice(end) };
  }

  const isShort = (text) => text.length <= 80 && !/[.!?]$/.test(text);
  const authorAt = (index) => {
    const match = entries[index]?.text.match(authorLinePattern);
    if (!match || !isShort(entries[index].text)) return null;
    // "Written by" on its own line, the name on the next.
    if (!match[1]) return entries[index + 1] && isShort(entries[index + 1].text) ? { name: entries[index + 1].text, end: index + 2 } : null;
    return { name: match[1], end: index + 1 };
  };

  const [first] = entries;
  const byFirst = authorAt(0);
  if (byFirst) return { title: "", author: byFirst.name, entries: entries.slice(byFirst.end) };

  const bySecond = !sceneHeadingPattern.test(first.text) && isShort(first.text) ? authorAt(1) : null;
  if (bySecond) return { title: first.text, author: bySecond.name, entries: entries.slice(bySecond.end) };

  return { ...header, entries };
}

const castHeaderPattern = /^NAME[\s|]+AGE[\s|]+SEX[\s|]+DETAILS$/;

// Pulls Sketchy's own front matter (from a copied play or its PDF) off the
// top of imported text, after the title header: contact lines, then the
// character breakdown with its columns split by "|", the setting and the
// time. Returns null when the text has none.
function takeFrontMatter(header, joinWrappedLines) {
  const { entries } = header;
  const start = entries.findIndex(({ text }) => text === FRONT_HEADINGS.characters);
  // At most a title and the contact lines come first.
  if (start < 0 || start > CONTACT_FIELDS.length + 1 || !castHeaderPattern.test(entries[start + 1]?.text ?? "")) return null;
  const settingAt = entries.findIndex(({ text }, index) => index > start && text === FRONT_HEADINGS.setting);
  const timeAt = entries.findIndex(({ text }, index) => index > settingAt && text === FRONT_HEADINGS.time);
  if (settingAt < 0 || timeAt < 0) return null;

  const before = entries.slice(0, start).map(({ text }) => text);
  // With no author under it, the title is still the first line.
  const title = header.title || header.author ? header.title : (before.shift() ?? "");
  const contact = {};
  const address = [];
  before.forEach((text, index) => {
    if (/\S@\S/.test(text)) contact.email = text;
    else if (/^[+(]?\d[\d\s().+-]{5,}(?:(?:x|ext\.?)\s*\d+)?$/i.test(text)) contact.phone = text;
    else if (index === 0 && !/^\d/.test(text)) contact.name = text;
    else address.push(text);
  });
  [contact.address1, contact.address2] = [address[0], address.slice(1).join(", ")];

  const characters = entries.slice(start + 2, settingAt).map(({ text }) => {
    const [name = "", age = "", sex = "", ...details] = text.split("|").map((cell) => cell.trim());
    return createCharacter({ name, age, sex, details: details.join(" | ") });
  });

  const joinText = (textEntries) =>
    textEntries.reduce((text, entry, index) => {
      if (index === 0) return entry.text;
      if (!entry.continues) return `${text}\n\n${entry.text}`;
      return joinWrappedLines ? joinWrapped(text, entry.text) : `${text}\n${entry.text}`;
    }, "");

  // The time runs to the next blank line. A PDF also has one under the heading.
  let end = timeAt + 1;
  const first = entries[end];
  if (joinWrappedLines && first && !actTitlePattern.test(first.text) && !theaterScenePattern.test(first.text)) end += 1;
  while (entries[end]?.continues) end += 1;

  return {
    title,
    author: header.author,
    front: normalizeFront({
      contact,
      characters,
      setting: joinText(entries.slice(settingAt + 1, timeAt)),
      time: joinText(entries.slice(timeAt + 1, end)),
    }),
    entries: entries.slice(end),
  };
}

// Joins a printed line that wrapped onto the line before it. A line broken
// at a hyphen or dash rejoins without a space.
function joinWrapped(text, more) {
  return /[^\s-]-$|—$/.test(text) ? `${text}${more}` : `${text} ${more}`;
}

// In a PDF a long element wraps over several printed lines, with no blank
// line between them. Says whether `sourceLine` carries on `previous`.
function continuesWrappedLine(previous, sourceLine) {
  if (sceneHeadingPattern.test(sourceLine) || transitionPattern.test(sourceLine)) return false;
  if (previous.type === "scene-description") return true;
  if (previous.type === "dialogue") {
    const openParenthetical = previous.text.startsWith("(") && !previous.text.includes(")");
    return openParenthetical || !sourceLine.startsWith("(");
  }
  return false;
}

// Turns imported text into script lines. Blank lines separate elements.
// With `joinWrappedLines` (PDFs), lines inside one paragraph that continue
// the same element are joined back into it instead of becoming new lines.
function parseScriptText(rawText, { joinWrappedLines = false, kind = FILM } = {}) {
  const cleaned = rawText
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) return { title: "", author: "", lines: [] };

  // Each line, and whether it follows on from the line above (no blank between).
  const allEntries = cleaned.split(/\n\s*\n/).flatMap((paragraph) =>
    paragraph
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text, index) => ({ text, continues: index > 0 })),
  );
  const header = takeTitleHeader(allEntries);
  const { title, author, front, entries } = (kind === THEATER && takeFrontMatter(header, joinWrappedLines)) || header;
  const speakers = findSpeakers(entries);

  const parsed = [];
  // A dual dialogue line still taking the second speaker's lines.
  let collectingRight = null;
  for (const [index, { text: sourceLine, continues }] of entries.entries()) {
    if (collectingRight && parsed.at(-1) === collectingRight) {
      const right = collectingRight.dual.right;
      // Lines right under the second speech (no blank line) are still part of it.
      const type = classifyLine(sourceLine, continues || !right.text ? "character" : "dialogue", kind);
      if (type === "dialogue" || type === "parenthetical") {
        right.text = !right.text ? sourceLine : joinWrappedLines ? joinWrapped(right.text, sourceLine) : `${right.text} ${sourceLine}`;
        continue;
      }
    }
    collectingRight = null;

    // Fountain marks the second of two speeches at once with "NAME ^".
    const dualName = sourceLine.match(/^(.*?)\s*\^$/)?.[1].trim();
    if (dualName) {
      let start = parsed.length;
      while (start > 0 && ["dialogue", "parenthetical"].includes(parsed[start - 1].type)) start -= 1;
      const cue = parsed[start - 1];
      if (cue?.type === "character") {
        collectingRight = {
          id: cue.id,
          type: DUAL,
          text: "",
          dual: {
            left: { name: cue.text.toUpperCase(), text: parsed.slice(start).map(displayText).join(" ") },
            right: { name: dualName.toUpperCase(), text: "" },
          },
        };
        parsed.splice(start - 1, parsed.length, collectingRight);
        continue;
      }
    }

    const previous = parsed.at(-1);
    // Right under a name (and any parenthetical after it) comes the speech.
    const expectsSpeech =
      previous?.type === "character" || (previous?.type === "parenthetical" && parsed.at(-2)?.type === "character");
    // A known speaker's name. Once the script is known to mark speeches this
    // way, a name-like line right after a speech (or one ending in ":") is a
    // speaker too, even one who only speaks once.
    const key = speakerKey(sourceLine);
    const isSpeakerCue =
      !expectsSpeech &&
      Boolean(key) &&
      (speakers.has(key) ||
        (speakers.size > 0 && index + 1 < entries.length && (previous?.type === "dialogue" || /:$/.test(sourceLine))));
    const blackout = isBlackout(sourceLine);

    if (
      joinWrappedLines &&
      continues &&
      previous &&
      previous.type !== DUAL &&
      !isSpeakerCue &&
      !blackout &&
      continuesWrappedLine(previous, sourceLine)
    ) {
      previous.text = joinWrapped(previous.text, sourceLine);
      // A parenthetical that wrapped reads as dialogue until its ")" arrives.
      if (previous.type === "dialogue" && /^\(.+\)$/.test(previous.text)) {
        previous.type = "parenthetical";
        previous.text = cleanStoredText("parenthetical", previous.text);
      }
      continue;
    }

    // Still inside a speech (no blank line yet): more dialogue, or a
    // parenthetical, belongs to the speech, not to new description.
    const insideSpeech = continues && ["dialogue", "parenthetical"].includes(previous?.type);
    let type = classifyLine(sourceLine, insideSpeech ? "character" : previous?.type, kind);
    if (!type) continue;
    if (isSpeakerCue) type = "character";
    else if (blackout) type = "scene-description";
    // The opening line sets the scene: it isn't a name unless that name
    // speaks again later.
    else if (index === 0 && type === "character") type = "scene-description";
    const text = type === "character" ? sourceLine.replace(/\s*:$/, "") : sourceLine;
    parsed.push({
      id: crypto.randomUUID(),
      type,
      text: cleanStoredText(type, text),
    });
  }

  // A play's stage directions are stored without their parentheses; the
  // editor shows them around each one.
  if (kind === THEATER) {
    for (const line of parsed) {
      if (line.type === "scene-description") line.text = unwrapStageDirection(line.text);
    }
  }

  return { title, author, front, lines: parsed };
}

// A page number printed in a page's top or bottom margin: "2.", "2", "Page 2 of 9".
const pageNumberPattern = /^(?:page\s+)?\d+\.?(?:\s+of\s+\d+)?$/i;
// A play's front matter pages: "i.", "ii."
const romanPageNumberPattern = /^[ivxlc]+\.$/;

// Splits one printed row (its pieces sorted left to right) into the runs of
// text a wide gap separates, as the two columns of dual dialogue are. Inside
// a run, pieces only get a space between them where the page shows a gap, so
// a word split into two pieces stays whole.
function rowSegments(items) {
  const segments = [];
  items.forEach((item, index) => {
    const before = items[index - 1];
    const gap = before ? item.x - (before.x + before.width) : 0;
    const segment = segments.at(-1);
    if (!before || gap > item.size * 1.5) {
      segments.push({ x: item.x, end: item.x + item.width, text: item.text });
      return;
    }
    segment.text += gap > item.size * 0.2 ? ` ${item.text}` : item.text;
    segment.end = item.x + item.width;
  });
  return segments
    .map((segment) => ({ ...segment, text: segment.text.replace(/\s+/g, " ").trim() }))
    .filter((segment) => segment.text);
}

// Dual dialogue prints as two names side by side, then each speech in its
// own column. Reads one starting at `index` into Fountain's form (the second
// name marked "^"), which the parser already turns into a dual dialogue line.
function readDualDialogue(pageRows, index, wrapsFrom) {
  const names = pageRows[index].segments;
  if (names.length !== 2 || !names.every((name) => looksUppercase(name.text))) return null;

  // Halfway between the two centered names is the line between the columns.
  const middle = names.reduce((sum, name) => sum + (name.x + name.end) / 2, 0) / 2;
  const left = [names[0].text];
  const right = [`${names[1].text} ^`];
  let end = index + 1;
  while (end < pageRows.length && wrapsFrom(end)) {
    for (const segment of pageRows[end].segments) (segment.x < middle ? left : right).push(segment.text);
    end += 1;
  }
  return { text: `${left.join("\n")}\n\n${right.join("\n")}`, end };
}

// Where the character breakdown's columns start, if this row is its headings.
function castColumnStarts(row) {
  if (!castHeaderPattern.test(row.text)) return null;
  const starts = CAST_COLUMNS.map(({ heading }) => row.items.find((item) => item.text.trim() === heading)?.x);
  return starts.every((x) => x !== undefined) ? starts : null;
}

// One character of the breakdown, over every row its cells wrap onto, as
// "name | age | sex | details".
function readCastRow(pageRows, index, wrapsFrom, columnStarts) {
  const cells = columnStarts.map(() => "");
  let end = index;
  do {
    const rowCells = columnStarts.map(() => []);
    for (const item of pageRows[end].items) {
      rowCells[Math.max(0, columnStarts.findLastIndex((x) => x <= item.x + 2))].push(item);
    }
    rowCells.forEach((items, column) => {
      const text = rowSegments(items).map((segment) => segment.text).join(" ");
      if (text) cells[column] = cells[column] ? joinWrapped(cells[column], text) : text;
    });
    end += 1;
  } while (end < pageRows.length && wrapsFrom(end));
  return { text: cells.join(" | "), end };
}

async function extractPdfText(file) {
  const pdfjsLib = await import("pdfjs-dist");
  const pdfWorker = await import("pdfjs-dist/build/pdf.worker.mjs?url");
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker.default;

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  const pages = [];
  // Set while reading a play's character breakdown, which can span pages.
  let castColumns = null;

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const items = content.items
      .filter((item) => item.str?.trim())
      .map((item) => ({
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width ?? 0,
        size: Math.abs(item.transform[3]) || 12,
      }))
      .sort((a, b) => b.y - a.y || a.x - b.x);

    const rows = [];
    for (const item of items) {
      const row = rows.find((candidate) => Math.abs(candidate.y - item.y) < 4);
      if (row) row.items.push(item);
      else rows.push({ y: item.y, items: [item] });
    }

    const pageRows = rows
      .map((row) => {
        const segments = rowSegments(row.items.sort((a, b) => a.x - b.x));
        const text = segments.map((segment) => segment.text).join(" ");
        return { y: row.y, size: Math.max(...row.items.map((item) => item.size)), segments, text, items: row.items };
      })
      .filter((row) => row.text);

    // Page numbers sit above or below the text, alone or at the end of a
    // running header ("Title by Author ... 2."); the editor adds its own.
    const isPageNumberRow = (row) =>
      romanPageNumberPattern.test(row.text) ||
      pageNumberPattern.test(row.text) || (row.segments.length > 1 && pageNumberPattern.test(row.segments.at(-1).text));
    if (pageRows.length && isPageNumberRow(pageRows[0])) pageRows.shift();
    if (pageRows.length && isPageNumberRow(pageRows.at(-1))) pageRows.pop();

    // One line apart is a wrapped element; more than that means a blank line
    // between elements, which the parser needs to tell them apart.
    const wrapsFrom = (index) => index > 0 && pageRows[index - 1].y - pageRows[index].y <= pageRows[index].size * 1.5;
    const parts = [];
    for (let index = 0; index < pageRows.length; ) {
      const separator = index === 0 ? "" : wrapsFrom(index) ? "\n" : "\n\n";
      if (pageRows[index].text === FRONT_HEADINGS.setting) castColumns = null;
      const block = castColumns
        ? readCastRow(pageRows, index, wrapsFrom, castColumns)
        : readDualDialogue(pageRows, index, wrapsFrom);
      castColumns ??= castColumnStarts(pageRows[index]);
      parts.push(`${separator}${block ? block.text : pageRows[index].text}`);
      index = block ? block.end : index + 1;
    }
    pages.push(parts.join(""));
  }

  return pages.join("\n\n");
}

// Sketchy's mascot: a see-through script page with a face, arms and legs,
// waving every few seconds. Colors come from CSS (.sketchy-mascot) so it
// suits both themes.
function SketchyMascot({ className = "" }) {
  const glassId = useId();
  return (
    <svg className={`sketchy-mascot ${className}`} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={glassId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="sketchy-mascot-glass-light" />
          <stop offset="1" className="sketchy-mascot-glass-dark" />
        </linearGradient>
      </defs>
      <g className="sketchy-mascot-figure">
        {/* Legs and feet */}
        <path className="sketchy-mascot-limb" d="M27 45 V55 M39 45 V55" />
        <path className="sketchy-mascot-foot" d="M23.5 56 H28 M38 56 H42.5" />
        {/* Resting arm */}
        <path className="sketchy-mascot-limb" d="M20 30 Q13 33 12.5 40" />
        <circle className="sketchy-mascot-hand" cx="12.5" cy="41" r="2" />
        {/* Waving arm */}
        <g className="sketchy-mascot-wave">
          <path className="sketchy-mascot-limb" d="M46 29 Q53 25 55 16" />
          <circle className="sketchy-mascot-hand" cx="55.3" cy="14.5" r="2.3" />
        </g>
        {/* The see-through page; a drop shadow (CSS) gives it depth */}
        <path
          className="sketchy-mascot-page"
          fill={`url(#${glassId})`}
          d="M20 8 H38 L46 16 V44 Q46 46 44 46 H22 Q20 46 20 44 Z"
        />
        <path className="sketchy-mascot-shine" d="M23 12 V30" />
        <path className="sketchy-mascot-fold" d="M38 8 V16 H46" />
        {/* Lines of script */}
        <path className="sketchy-mascot-text" d="M25 36 H41 M25 40 H35" />
        {/* Face */}
        <g className="sketchy-mascot-eyes">
          <circle cx="28.5" cy="21.5" r="1.8" />
          <circle cx="37" cy="21.5" r="1.8" />
        </g>
        <circle className="sketchy-mascot-cheek" cx="25.5" cy="25.5" r="1.7" />
        <circle className="sketchy-mascot-cheek" cx="40" cy="25.5" r="1.7" />
        <path className="sketchy-mascot-mouth" d="M29.5 26 Q32.75 29.5 36 26" />
      </g>
    </svg>
  );
}

// Grows the title page's title box to fit every line its title wraps onto.
function fitTitleHeight(element) {
  if (!element) return;
  const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || LINE_HEIGHT;
  element.style.height = "0px";
  const rows = Math.max(1, Math.round(element.scrollHeight / lineHeight));
  element.style.height = `${rows * lineHeight}px`;
}

function App() {
  const [title, setTitle] = useState(UNTITLED);
  const [author, setAuthor] = useState("");
  // A play's contact details, character breakdown, setting and time. Film
  // scripts carry it blank and never show it.
  const [front, setFront] = useState(() => normalizeFront());
  const [lines, setLines] = useState(initialLines);
  const [activeId, setActiveId] = useState(initialLines[0]?.id ?? null);
  const [importText, setImportText] = useState("");
  const [status, setStatus] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  // Which modal is open: null | "help" | "delete-script" | "new-script" | "script-kind" | "import-paste".
  const [modal, setModal] = useState(null);
  // What the Theater / Film step leads to: "blank" | "upload" | "paste".
  const [kindStep, setKindStep] = useState("blank");
  // Theater or film, for the script being pasted or uploaded.
  const [importKind, setImportKind] = useState(FILM);
  // Each modal that opens takes the next theme button color, in sidebar order.
  const [modalColorIndex, setModalColorIndex] = useState(-1);
  const [isStorageHydrated, setIsStorageHydrated] = useState(false);
  const [theme, setTheme] = useState("fun");
  const [openLineTypeMenuId, setOpenLineTypeMenuId] = useState(null);
  const [lineHeights, setLineHeights] = useState({});
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  // Every open script. The showing one's title, author and lines live in the
  // editor state above; its entry here is only brought up to date when you
  // switch away. Use liveScripts for the current version of all of them.
  const [scripts, setScripts] = useState([]);
  const [activeScriptId, setActiveScriptId] = useState(null);
  const [pendingDeleteScriptId, setPendingDeleteScriptId] = useState(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  // Text selected across two or more lines (one text box can't select into
  // the next, so the editor tracks it): { anchor, focus }, each { id, offset }
  // with offset a position in that line's stored text. Null when the
  // selection, if any, is inside one line.
  const [lineRange, setLineRange] = useState(null);
  // Lines being dragged to a new place: { ids, dropIndex }, where dropIndex is
  // the line index they'd land before (null while that would change nothing).
  const [lineDrag, setLineDrag] = useState(null);
  // A scene (or act) being dragged in the scene list: { ids, dropIndex }, as
  // lineDrag, with ids every line it takes along.
  const [sceneDrag, setSceneDrag] = useState(null);
  // The tablet header's scene list dropdown.
  const [isSceneMenuOpen, setIsSceneMenuOpen] = useState(false);
  // The focused box of a dual dialogue line, as dualKey() gives it, or null.
  const [activeDualField, setActiveDualField] = useState(null);
  const inputRefs = useRef({});
  const editorSelectionRef = useRef(null);
  const composingLineIdRef = useRef(null);
  const measureRef = useRef(null);
  const fileInputRef = useRef(null);
  const deskRef = useRef(null);
  const statusTimerRef = useRef(null);
  const historyRef = useRef(freshHistory());
  // Undo history of each script you've switched away from, by script id.
  const historiesRef = useRef(new Map());

  function flashStatus(message) {
    setStatus(message);
    clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => setStatus(""), 4000);
  }

  function openModal(name) {
    setModalColorIndex((index) => index + 1);
    setModal(name);
  }

  function closeModal() {
    setModal(null);
  }

  function captureEditorSelection(lineId, target) {
    composingLineIdRef.current = lineId;
    editorSelectionRef.current = {
      id: lineId,
      start: target.selectionStart,
      end: target.selectionEnd,
    };
  }

  function restoreEditorFocus(lineId, element) {
    if (!element || composingLineIdRef.current !== lineId) return;
    // A line that moves to another page gets a new text box. A restore queued
    // for the old, removed box must not use up the saved caret, or the new box
    // gets focus with its caret at the start.
    if (!element.isConnected || inputRefs.current[lineId] !== element) return;

    const pending = editorSelectionRef.current;
    const shouldFocus = document.activeElement !== element;

    if (shouldFocus) {
      element.focus({ preventScroll: true });
    }

    if (pending?.id === lineId) {
      const length = element.value.length;
      const start = Math.min(pending.start, length);
      const end = Math.min(pending.end ?? start, length);
      element.setSelectionRange(start, end);
      editorSelectionRef.current = null;
    }

    element.scrollIntoView({ block: "center", behavior: "auto" });
  }

  function assignInputRef(lineId, element, resize = false) {
    inputRefs.current[lineId] = element;
    if (!element) return;

    if (resize) {
      // Snap to whole lines so the editor matches the measured page layout.
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || LINE_HEIGHT;
      element.style.height = "0px";
      const rows = Math.max(1, Math.round(element.scrollHeight / lineHeight));
      element.style.height = `${rows * lineHeight}px`;
    }

    if (composingLineIdRef.current === lineId) {
      queueMicrotask(() => restoreEditorFocus(lineId, element));
    }
  }

  function handleLineFocus(lineId) {
    if (composingLineIdRef.current !== lineId) {
      editorSelectionRef.current = null;
    }
    setActiveId(lineId);
    composingLineIdRef.current = lineId;
  }

  function handleLineBlur(event, lineId) {
    const nextFocus = event.relatedTarget;
    if (nextFocus?.closest?.(".script-line")) return;
    setLineRange(null);
    if (composingLineIdRef.current === lineId) {
      composingLineIdRef.current = null;
      editorSelectionRef.current = null;
    }
  }

  function handleLineChange(event, line) {
    captureEditorSelection(line.id, event.target);
    updateLine(line.id, { text: event.target.value });
  }

  useEffect(() => {
    const faviconHref = `${import.meta.env.BASE_URL}favicon-32.png?v=${FAVICON_VERSION}`;
    document.querySelectorAll("link[rel~='icon'], link[rel='shortcut icon']").forEach((link) => {
      link.remove();
    });

    const favicon = document.createElement("link");
    favicon.rel = "icon";
    favicon.type = "image/png";
    favicon.sizes = "32x32";
    favicon.href = faviconHref;
    document.head.append(favicon);
  }, []);

  // Film or theater: fixed when the script is made, so it lives only on the
  // script's entry in `scripts`.
  const kind = scriptKind(scripts.find((script) => script.id === activeScriptId));
  const lineTypes = typesFor(kind);
  setShownKind(kind);

  const liveScripts = useMemo(
    () => scripts.map((script) => (script.id === activeScriptId ? { ...script, title, author, front, lines } : script)),
    [scripts, activeScriptId, title, author, front, lines],
  );

  useEffect(() => {
    const { scripts: stored, active } = loadStoredScripts();
    setScripts(stored);
    showScript(active);
    setIsStorageHydrated(true);
  }, []);

  useEffect(() => {
    if (!isStorageHydrated) return;
    localStorage.setItem(SCRIPTS_KEY, JSON.stringify({ activeScriptId, scripts: liveScripts }));
  }, [liveScripts, activeScriptId, isStorageHydrated]);

  // Puts a script in the editor, with its own undo history if it has one.
  function showScript(script, { focus = false } = {}) {
    setLineRange(null);
    const savedHistory = historiesRef.current.get(script.id);
    if (savedHistory) savedHistory.applying = true;
    historyRef.current = savedHistory ?? freshHistory();
    setActiveScriptId(script.id);
    setTitle(script.title);
    setAuthor(script.author);
    setFront(normalizeFront(script.front));
    setLines(script.lines);
    setActiveId(script.lines[0]?.id ?? null);
    setOpenLineTypeMenuId(null);
    composingLineIdRef.current = focus ? script.lines[0]?.id ?? null : null;
    editorSelectionRef.current = focus && script.lines[0] ? { id: script.lines[0].id, start: 0, end: 0 } : null;
    setHistoryState({
      canUndo: Boolean(savedHistory?.past.length),
      canRedo: Boolean(savedHistory?.future.length),
    });
    window.scrollTo(0, 0);
    deskRef.current?.scrollTo(0, 0);
  }

  function stashCurrentHistory() {
    if (activeScriptId) historiesRef.current.set(activeScriptId, historyRef.current);
  }

  function switchToScript(id) {
    setIsMenuOpen(false);
    if (id === activeScriptId) return;
    const target = liveScripts.find((script) => script.id === id);
    if (!target) return;
    stashCurrentHistory();
    setScripts(liveScripts);
    showScript(target);
  }

  // Adds a script as a new tab, after the current one or at the end, and shows it.
  function openNewScript(fields, { afterCurrent = false, focus = !fields } = {}) {
    const script = createScript(fields);
    const index = liveScripts.findIndex((candidate) => candidate.id === activeScriptId);
    const next = [...liveScripts];
    next.splice(afterCurrent && index >= 0 ? index + 1 : next.length, 0, script);
    stashCurrentHistory();
    setScripts(next);
    showScript(script, { focus });
    setIsMenuOpen(false);
    return script;
  }

  // A copy of the current draft, next to it, to try a different version.
  function duplicateScript() {
    openNewScript(
      {
        title: `${title.trim() || untitledFor(kind)} (Copy)`,
        author,
        front,
        kind,
        lines: lines.map((line) => ({ ...line, id: crypto.randomUUID() })),
      },
      { afterCurrent: true },
    );
    flashStatus("Duplicated the script.");
  }

  function askToDeleteScript(id) {
    setIsMenuOpen(false);
    setPendingDeleteScriptId(id);
    openModal("delete-script");
  }

  // Deletes a script, keeping it as the backup. Deleting the last one leaves a
  // blank script so there's always something to write in.
  function deleteScript(id) {
    const index = liveScripts.findIndex((script) => script.id === id);
    if (index < 0) return;
    const doomed = liveScripts[index];
    localStorage.setItem(
      STORAGE_BACKUP_KEY,
      JSON.stringify({ title: doomed.title, author: doomed.author, front: doomed.front, lines: doomed.lines, kind: scriptKind(doomed) }),
    );
    historiesRef.current.delete(id);
    const remaining = liveScripts.filter((script) => script.id !== id);
    if (!remaining.length) {
      const blank = createScript();
      setScripts([blank]);
      showScript(blank);
    } else {
      setScripts(remaining);
      if (id === activeScriptId) showScript(remaining[Math.max(0, index - 1)]);
    }
    flashStatus(`Deleted "${scriptName(doomed)}". Restore Backup brings it back.`);
  }

  // Opens the last deleted script again, in a new tab.
  function restoreBackupScript() {
    setIsMenuOpen(false);
    const backup = localStorage.getItem(STORAGE_BACKUP_KEY);
    if (!backup) {
      flashStatus("No backup found in this browser.");
      return;
    }

    try {
      const parsed = JSON.parse(backup);
      if (!Array.isArray(parsed.lines) || !parsed.lines.length) {
        flashStatus("No lines found in backup.");
        return;
      }
      const script = openNewScript({
        title: parsed.title ?? untitledFor(scriptKind(parsed)),
        author: parsed.author ?? "",
        front: parsed.front,
        lines: parsed.lines,
        kind: scriptKind(parsed),
      });
      flashStatus(`Restored "${scriptName(script)}" in a new tab.`);
    } catch {
      flashStatus("Backup data is corrupted.");
    }
  }

  const activeLine = useMemo(
    () => lines.find((line) => line.id === activeId) ?? lines[0] ?? null,
    [activeId, lines],
  );
  const pages = useMemo(() => paginateLines(lines, lineHeights), [lines, lineHeights]);
  const frontMatter = useMemo(() => (kind === THEATER ? frontBlocks(front) : []), [front, kind]);
  const frontPages = useMemo(
    () => (frontMatter.length ? paginateFront(frontMatter, lineHeights) : []),
    [frontMatter, lineHeights],
  );

  // Measure each line at page width before paint, then paginate with real heights.
  function measureLineHeights() {
    const container = measureRef.current;
    if (!container) return;
    const next = {};
    for (const element of container.children) {
      next[element.dataset.lineId] = element.offsetHeight;
    }
    setLineHeights((current) => {
      const currentKeys = Object.keys(current);
      const changed =
        currentKeys.length !== Object.keys(next).length || currentKeys.some((id) => current[id] !== next[id]);
      return changed ? next : current;
    });
  }

  useLayoutEffect(measureLineHeights, [lines, frontMatter]);
  // Refit the title box whenever the title, or the page it sits on, changes.
  const titleInputRef = useRef(null);
  useLayoutEffect(() => fitTitleHeight(titleInputRef.current), [title, kind, activeScriptId]);

  useEffect(() => {
    document.fonts?.ready.then(measureLineHeights);
  }, []);

  // Undo history: snapshots of { title, author, front, lines }. Quick runs of typing
  // collapse into one step; adding or removing a line is always its own step.
  useEffect(() => {
    if (!isStorageHydrated) return;
    const history = historyRef.current;
    const snapshot = { title, author, front, lines };

    if (history.applying || !history.current) {
      history.applying = false;
      history.current = snapshot;
      return;
    }

    // What was edited: the title, the author, a front matter box or the first
    // line that changed.
    // Typing moves on to something else: that starts its own step too, so one
    // undo never takes back edits in two places.
    const previous = history.current;
    const target =
      title !== previous.title
        ? "title"
        : author !== previous.author
          ? "author"
          : front !== previous.front
            ? changedFrontField(previous.front, front)
            : (lines.find((line, index) => line !== previous.lines[index])?.id ??
            (lines.length !== previous.lines.length ? "lines" : null));
    if (target === null && !history.isolateNext) {
      history.current = snapshot;
      return;
    }

    const now = Date.now();
    // Adding/removing/moving a line or changing formatting is always its own step.
    const structural = lines.length !== previous.lines.length || history.isolateNext;
    history.isolateNext = false;
    const startsNewStep =
      structural ||
      target !== history.lastTarget ||
      now - history.lastChange > HISTORY_PAUSE_MS ||
      now - history.burstStart > HISTORY_BURST_MS;
    history.lastTarget = structural ? null : target;

    if (startsNewStep) {
      history.past.push(history.current);
      if (history.past.length > HISTORY_LIMIT) history.past.shift();
      history.burstStart = now;
    }
    history.current = snapshot;
    history.future = [];
    // Typing right after adding/removing a line starts its own undo step.
    history.lastChange = structural ? 0 : now;
    setHistoryState({ canUndo: history.past.length > 0, canRedo: false });
    // activeId is stored for focus only; it doesn't create history steps.
  }, [title, author, front, lines, isStorageHydrated]);

  // The first line that differs between two snapshots: where the caret goes.
  function changedLine(fromLines, toLines) {
    const index = toLines.findIndex((line, lineIndex) => line !== fromLines[lineIndex]);
    if (index === -1) return toLines[Math.min(fromLines.length, toLines.length) - 1] ?? null;
    // A line went away: return to the line above where it was.
    if (toLines.length < fromLines.length && index > 0) return toLines[index - 1];
    return toLines[index];
  }

  function applySnapshot(snapshot) {
    setLineRange(null);
    const history = historyRef.current;
    // Undoing an edit to the title page or front matter leaves the caret alone.
    const focusLine = snapshot.lines === history.current.lines ? null : changedLine(history.current.lines, snapshot.lines);
    history.applying = true;
    history.current = snapshot;
    history.lastChange = 0;
    history.lastTarget = null;
    setTitle(snapshot.title);
    setAuthor(snapshot.author);
    setFront(snapshot.front);
    setLines(snapshot.lines);
    if (focusLine) {
      aimCaretAtEnd(focusLine);
      setActiveId(focusLine.id);
    }
    setHistoryState({ canUndo: history.past.length > 0, canRedo: history.future.length > 0 });
  }

  const frontFocusRef = useRef(null);

  function updateContact(field, text) {
    setFront((current) => ({ ...current, contact: { ...current.contact, [field]: text } }));
  }

  function updateCharacter(id, field, text) {
    setFront((current) => ({
      ...current,
      characters: current.characters.map((character) => (character.id === id ? { ...character, [field]: text } : character)),
    }));
  }

  // Adds a blank character under the given one, ready to type a name in.
  function addCharacter(afterId) {
    const character = createCharacter();
    historyRef.current.isolateNext = true;
    frontFocusRef.current = { key: `${character.id}-name`, start: 0, end: 0, isNew: true };
    setFront((current) => {
      const index = current.characters.findIndex((candidate) => candidate.id === afterId);
      return { ...current, characters: current.characters.toSpliced(index + 1, 0, character) };
    });
  }

  function deleteCharacter(id) {
    historyRef.current.isolateNext = true;
    setFront((current) => ({ ...current, characters: current.characters.filter((character) => character.id !== id) }));
  }

  // Moves from one title page or front matter box to the next (or previous).
  function focusFrontField(step, from = null) {
    const fields = [...document.querySelectorAll(".page-stack [data-front-field]")];
    const target = fields[from ? fields.indexOf(from) + step : 0] ?? document.getElementById("script-author");
    target?.focus();
    target?.setSelectionRange(target.value.length, target.value.length);
  }

  function undo() {
    const history = historyRef.current;
    if (!history.past.length) return;
    history.future.push(history.current);
    applySnapshot(history.past.pop());
  }

  function redo() {
    const history = historyRef.current;
    if (!history.future.length) return;
    history.past.push(history.current);
    applySnapshot(history.future.pop());
  }

  // Bold/italic/strikethrough for the selected text in the focused line. With
  // no selection it formats the word around the caret.
  function toggleFormat(type) {
    const line = lines.find((candidate) => candidate.id === activeId);
    if (line?.type === DUAL) {
      toggleDualFormat(line, type);
      return;
    }
    const element = line && inputRefs.current[line.id];
    if (!line || !element || line.type === "character" || document.activeElement !== element) return;
    const offset = boxOffsetShift(line.type);
    const text = cleanStoredText(line.type, line.text);
    const toTextIndex = (position) => Math.min(Math.max(position - offset, 0), text.length);
    let start = toTextIndex(element.selectionStart);
    let end = toTextIndex(element.selectionEnd);
    if (start === end) {
      const word = wordAt(text, start);
      if (!word) return;
      [start, end] = word;
    }
    const styles = toggleStyleRange(line.styles ?? [], type, start, end);
    historyRef.current.isolateNext = true;
    composingLineIdRef.current = line.id;
    editorSelectionRef.current = { id: line.id, start: element.selectionStart, end: element.selectionEnd };
    setLines((current) =>
      current.map((candidate) =>
        candidate.id === line.id ? { ...candidate, styles: styles.length ? styles : undefined } : candidate,
      ),
    );
  }

  // Formatting in a dual dialogue line works on the focused speech box.
  function toggleDualFormat(line, type) {
    const element = document.activeElement;
    const field = element?.dataset?.dualField;
    if (!field?.endsWith("Text") || element.closest(".script-line")?.dataset.lineId !== line.id) return;
    const { side } = dualField(field);
    const sides = dualSides(line);
    let start = element.selectionStart;
    let end = element.selectionEnd;
    if (start === end) {
      const word = wordAt(sides[side].text, start);
      if (!word) return;
      [start, end] = word;
    }
    const styles = toggleStyleRange(sides[side].styles ?? [], type, start, end);
    const key = dualKey(line.id, field);
    historyRef.current.isolateNext = true;
    composingLineIdRef.current = key;
    editorSelectionRef.current = { id: key, start: element.selectionStart, end: element.selectionEnd };
    setLines((current) =>
      current.map((candidate) => {
        if (candidate.id !== line.id) return candidate;
        const currentSides = dualSides(candidate);
        const nextSide = { ...currentSides[side], styles: styles.length ? styles : undefined };
        return { ...candidate, dual: { ...candidate.dual, ...currentSides, [side]: nextSide } };
      }),
    );
  }

  const shortcutActionsRef = useRef({ undo, redo, toggleFormat });
  shortcutActionsRef.current = { undo, redo, toggleFormat };

  // Keyboard shortcuts: Cmd/Ctrl+Z undo, Cmd/Ctrl+Shift+Z or Ctrl+Y redo,
  // Cmd/Ctrl+B bold, Cmd/Ctrl+I italic, Cmd/Ctrl+Shift+X strikethrough.
  // The formatting keys are always claimed so the browser's own shortcuts
  // (Safari's Cmd+I emails the page) never fire. Inside a modal, text boxes
  // keep their native undo and nothing gets formatted.
  useEffect(() => {
    function handleShortcut(event) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const format =
        key === "b" && !event.shiftKey ? "bold" : key === "i" && !event.shiftKey ? "italic" : key === "x" && event.shiftKey ? "strike" : null;
      const inModal = Boolean(event.target.closest?.(".modal-root"));
      if (format) {
        event.preventDefault();
        if (!inModal) shortcutActionsRef.current.toggleFormat(format);
        return;
      }
      if (inModal) return;
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        shortcutActionsRef.current.undo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        shortcutActionsRef.current.redo();
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
  // How far a Letter page must shrink to fit across the desk. The tablet
  // layout zooms the pages by this (styles.css); zoom leaves offsetHeight,
  // clientWidth and scrollHeight in page units, so pagination is unaffected.
  useEffect(() => {
    const desk = deskRef.current;
    if (!desk) return undefined;
    const pageWidth = 8.5 * 96;
    const fit = () => {
      const style = getComputedStyle(desk);
      const available = desk.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      desk.style.setProperty("--page-zoom", String(Math.min(1, available / pageWidth)));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(desk);
    return () => observer.disconnect();
  }, []);

  // Ghost-text suggestion for the active character line.
  const activeCharacterCompletion = useMemo(() => {
    if (!activeLine || activeLine.type !== "character") return null;
    const full = suggestCharacterName(lines, activeLine);
    if (!full) return null;
    const typed = activeLine.text.trim().toUpperCase();
    return { full, suffix: full.slice(typed.length) };
  }, [activeLine, lines]);

  // Ghost-text suggestion for the focused name box of a dual dialogue line.
  const activeDualCompletion = useMemo(() => {
    if (!activeDualField) return null;
    const [lineId, field] = activeDualField.split("::");
    const line = lines.find((candidate) => candidate.id === lineId);
    if (!line || line.type !== DUAL || !field?.endsWith("Name")) return null;
    const full = suggestDualName(lines, line, field);
    if (!full) return null;
    const typed = dualValue(line, field).trim().toUpperCase();
    return { key: activeDualField, full, suffix: full.slice(typed.length) };
  }, [activeDualField, lines]);

  useEffect(() => {
    const targetId = editorSelectionRef.current?.id ?? composingLineIdRef.current ?? activeId;
    const element = inputRefs.current[targetId];
    if (!element) return;

    requestAnimationFrame(() => {
      restoreEditorFocus(targetId, inputRefs.current[targetId]);
    });
  }, [lines, pages, activeId]);

  function updateLine(id, patch) {
    setLines((current) =>
      current.map((line) => {
        if (line.id !== id) return line;
        const next = { ...line, ...patch };
        const text = cleanStoredText(next.type, next.text);
        const styles = adjustStylesForEdit(line.styles, cleanStoredText(line.type, line.text), text);
        return styles?.length ? { ...next, text, styles } : { ...next, text, styles: undefined };
      }),
    );
  }

  function addLine(afterId, forcedType) {
    setLines((current) => {
      const index = current.findIndex((line) => line.id === afterId);
      const currentLine = current[index] ?? current[current.length - 1];
      const type = forcedType ?? (currentLine ? TYPE_BY_ID[currentLine.type].next : "scene-description");
      const newLine = { id: crypto.randomUUID(), type, text: "" };
      const next = [...current];
      next.splice(index + 1, 0, newLine);
      composingLineIdRef.current = newLine.id;
      const caret = boxOffsetShift(type);
      editorSelectionRef.current = { id: newLine.id, start: caret, end: caret };
      setActiveId(newLine.id);
      return next;
    });
  }

  // Enter at the very start of a line with text: a new, empty line of the same
  // type goes in above it, and the caret stays at the start of the text, like
  // a word processor.
  function insertLineAbove(line, type = line.type) {
    const blank = { id: crypto.randomUUID(), type, text: "" };
    const caret = toBoxOffset(line, 0);
    composingLineIdRef.current = line.id;
    editorSelectionRef.current = { id: line.id, start: caret, end: caret };
    setOpenLineTypeMenuId(null);
    setLines((current) => {
      const index = current.findIndex((candidate) => candidate.id === line.id);
      const next = [...current];
      next.splice(Math.max(index, 0), 0, blank);
      return next;
    });
    setActiveId(line.id);
  }

  // Enter inside a line's text (or over a selection in it) splits the line:
  // the text after the caret moves to a new line of the same type below, and
  // the caret goes with it. A selection is replaced by the break.
  function splitLine(line, boxStart, boxEnd) {
    const text = cleanStoredText(line.type, line.text);
    const start = toTextOffset(line, boxStart);
    const end = toTextOffset(line, boxEnd);
    const firstStyles = normalizeStyles(sliceStyles(line.styles, 0, start, 0));
    const secondStyles = normalizeStyles(sliceStyles(line.styles, end, text.length, 0));
    const newLine = { id: crypto.randomUUID(), type: line.type, text: text.slice(end) };
    if (secondStyles.length) newLine.styles = secondStyles;
    const caret = toBoxOffset(newLine, 0);
    composingLineIdRef.current = newLine.id;
    editorSelectionRef.current = { id: newLine.id, start: caret, end: caret };
    setOpenLineTypeMenuId(null);
    setLines((current) => {
      const index = current.findIndex((candidate) => candidate.id === line.id);
      if (index < 0) return current;
      const next = [...current];
      next[index] = { ...current[index], text: text.slice(0, start), styles: firstStyles.length ? firstStyles : undefined };
      next.splice(index + 1, 0, newLine);
      return next;
    });
    setActiveId(newLine.id);
  }

  // Whether Enter should split this line: there's text after the caret, or a
  // selection to replace.
  function shouldSplitOnEnter(event, line) {
    const element = event.target;
    const length = cleanStoredText(line.type, line.text).length;
    const start = toTextOffset(line, element.selectionStart);
    const end = toTextOffset(line, element.selectionEnd);
    return length > 0 && (start !== end || end < length);
  }

  function isCaretAtTextStart(event, line) {
    const element = event.target;
    return (
      element.selectionStart === element.selectionEnd &&
      toTextOffset(line, element.selectionStart) === 0 &&
      element.selectionStart <= boxOffsetShift(line.type) &&
      cleanStoredText(line.type, line.text).length > 0
    );
  }

  function removeLine(id) {
    if (lines.length === 1) return;
    setLines((current) => {
      const index = current.findIndex((line) => line.id === id);
      const next = current.filter((line) => line.id !== id);
      setActiveId(next[Math.max(0, index - 1)].id);
      return next;
    });
  }

  // The selection across lines in script order, or null.
  const orderedRange = useMemo(() => {
    if (!lineRange) return null;
    const anchorIndex = lines.findIndex((line) => line.id === lineRange.anchor.id);
    const focusIndex = lines.findIndex((line) => line.id === lineRange.focus.id);
    if (anchorIndex < 0 || focusIndex < 0 || anchorIndex === focusIndex) return null;
    return anchorIndex < focusIndex
      ? { start: lineRange.anchor, end: lineRange.focus, startIndex: anchorIndex, endIndex: focusIndex }
      : { start: lineRange.focus, end: lineRange.anchor, startIndex: focusIndex, endIndex: anchorIndex };
  }, [lineRange, lines]);

  // The selected part [from, to) of each line in the selection, by line id.
  const selectedSpans = useMemo(() => {
    const spans = new Map();
    if (!orderedRange) return spans;
    for (let index = orderedRange.startIndex; index <= orderedRange.endIndex; index += 1) {
      const line = lines[index];
      const length = cleanStoredText(line.type, line.text).length;
      const from = index === orderedRange.startIndex ? Math.min(orderedRange.start.offset, length) : 0;
      const to = index === orderedRange.endIndex ? Math.min(orderedRange.end.offset, length) : length;
      spans.set(line.id, [from, to]);
    }
    return spans;
  }, [orderedRange, lines]);

  function selectedRangeText() {
    if (!orderedRange) return "";
    return lines
      .slice(orderedRange.startIndex, orderedRange.endIndex + 1)
      .map((line) => {
        if (line.type === DUAL) return dualPlainText(line);
        const [from, to] = selectedSpans.get(line.id);
        return cleanStoredText(line.type, line.text).slice(from, to);
      })
      .join("\n");
  }

  // Puts the caret in a line at a text position, moving focus there.
  function placeCaret(position, end = position.offset) {
    const line = lines.find((candidate) => candidate.id === position.id);
    if (!line) return;
    composingLineIdRef.current = line.id;
    editorSelectionRef.current = {
      id: line.id,
      start: toBoxOffset(line, Math.min(position.offset, end)),
      end: toBoxOffset(line, Math.max(position.offset, end)),
    };
    setOpenLineTypeMenuId(null);
    setActiveId(line.id);
    const element = inputRefs.current[line.id];
    if (!element) return;
    if (document.activeElement !== element) element.focus({ preventScroll: true });
    element.setSelectionRange(editorSelectionRef.current.start, editorSelectionRef.current.end);
  }

  // Sets the selection's moving end. Back in the anchor's line it becomes an
  // ordinary selection inside that line.
  function selectTo(anchor, focus) {
    if (focus.id === anchor.id) {
      setLineRange(null);
      placeCaret(anchor, focus.offset);
      return;
    }
    setLineRange({ anchor, focus });
    placeCaret(focus);
  }

  // Replaces the text selected across lines with `insert` (nothing, to
  // delete it). What's left of the first and last lines joins into one line,
  // keeping the first line's type, like deleting across lines in a text editor.
  function replaceSelectedRange(insert = "") {
    if (!orderedRange) return;
    const { startIndex, endIndex } = orderedRange;
    const first = lines[startIndex];
    const last = lines[endIndex];
    const [from] = selectedSpans.get(first.id);
    const [, to] = selectedSpans.get(last.id);
    const firstText = cleanStoredText(first.type, first.text);
    const lastText = cleanStoredText(last.type, last.text);
    if (first.type === DUAL || last.type === DUAL) {
      replaceRangeKeepingDual(first, from, last, to, insert);
      return;
    }
    const text = cleanStoredText(first.type, firstText.slice(0, from) + insert + lastText.slice(to));
    const styles = normalizeStyles([
      ...sliceStyles(first.styles, 0, from, 0),
      ...sliceStyles(last.styles, to, lastText.length, from + insert.length),
    ]);
    const caret = toBoxOffset(first, from + insert.length);
    composingLineIdRef.current = first.id;
    editorSelectionRef.current = { id: first.id, start: caret, end: caret };
    historyRef.current.isolateNext = true;
    setLineRange(null);
    setOpenLineTypeMenuId(null);
    setLines((current) => [
      ...current.slice(0, startIndex),
      { ...first, text, styles: styles.length ? styles : undefined },
      ...current.slice(endIndex + 1),
    ]);
    setActiveId(first.id);
  }

  // A dual dialogue line at either end of a selection stays whole (its boxes
  // can't join onto another line); the lines between go, and the other end
  // keeps its unselected text, taking what was typed.
  function replaceRangeKeepingDual(first, from, last, to, insert) {
    const { startIndex, endIndex } = orderedRange;
    const kept = [];
    let caret = null;
    if (first.type === DUAL) {
      kept.push(first);
    } else {
      const firstText = cleanStoredText(first.type, first.text);
      const styles = normalizeStyles(sliceStyles(first.styles, 0, from, 0));
      const text = cleanStoredText(first.type, firstText.slice(0, from) + insert);
      kept.push({ ...first, text, styles: styles.length ? styles : undefined });
      caret = { line: first, offset: from + insert.length };
    }
    if (last.type === DUAL) {
      kept.push(last);
    } else {
      const lastText = cleanStoredText(last.type, last.text);
      const added = caret ? "" : insert;
      const styles = normalizeStyles(sliceStyles(last.styles, to, lastText.length, added.length));
      kept.push({ ...last, text: cleanStoredText(last.type, added + lastText.slice(to)), styles: styles.length ? styles : undefined });
      caret ??= { line: last, offset: added.length };
    }
    if (caret) {
      const position = toBoxOffset(caret.line, caret.offset);
      composingLineIdRef.current = caret.line.id;
      editorSelectionRef.current = { id: caret.line.id, start: position, end: position };
    } else {
      aimCaretAtEnd(first);
    }
    historyRef.current.isolateNext = true;
    setLineRange(null);
    setOpenLineTypeMenuId(null);
    setLines((current) => [...current.slice(0, startIndex), ...kept, ...current.slice(endIndex + 1)]);
    setActiveId((caret?.line ?? first).id);
  }

  // Sets where the caret goes once a line renders: the end of its text, or
  // the end of the second speech in a dual dialogue line.
  function aimCaretAtEnd(target) {
    if (target.type === DUAL) {
      const key = dualKey(target.id, "rightText");
      const position = dualValue(target, "rightText").length;
      composingLineIdRef.current = key;
      editorSelectionRef.current = { id: key, start: position, end: position };
      return;
    }
    const caret = endCaret(target.type, target.text);
    composingLineIdRef.current = target.id;
    editorSelectionRef.current = { id: target.id, start: caret, end: caret };
  }

  // The X with a selection across lines deletes every line it touches.
  function deleteSelectedLines() {
    const { startIndex, endIndex } = orderedRange;
    setLineRange(null);
    setOpenLineTypeMenuId(null);
    const remaining = [...lines.slice(0, startIndex), ...lines.slice(endIndex + 1)];
    if (!remaining.length) {
      const blank = { ...lines[startIndex], text: "", styles: undefined, dual: undefined };
      aimCaretAtEnd(blank);
      setLines([blank]);
      setActiveId(blank.id);
      return;
    }
    const target = remaining[Math.max(0, startIndex - 1)];
    aimCaretAtEnd(target);
    setLines(remaining);
    setActiveId(target.id);
  }

  // The line whose text box is at (or nearest above or below) a point.
  function lineAtPoint(x, y) {
    let nearest = null;
    for (const element of document.querySelectorAll(".page-stack .script-line[data-line-id]")) {
      const field = element.querySelector("textarea, .line-input");
      if (!field) continue;
      const rect = (element.querySelector(".dual-dialogue-grid") ?? field).getBoundingClientRect();
      const distance = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      if (!nearest || distance < nearest.distance) nearest = { id: element.dataset.lineId, field, distance };
      if (distance === 0) break;
    }
    return nearest;
  }

  // Mouse selection across lines: drag from one line into others, or
  // Shift+click another line. Inside one line the browser selects as usual.
  function handleEditorMouseDown(event) {
    if (event.button !== 0 || event.target.closest?.("button")) return;
    const field = event.target.closest?.(".script-line textarea, .script-line .line-input");
    const lineElement = field?.closest(".script-line[data-line-id]");
    if (!lineElement) {
      setLineRange(null);
      return;
    }
    const line = lines.find((candidate) => candidate.id === lineElement.dataset.lineId);
    if (!line) return;
    // Inside dual dialogue the browser selects within the box as usual.
    if (line.type === DUAL && !event.shiftKey) {
      setLineRange(null);
      return;
    }
    const pointOffset = toTextOffset(line, boxOffsetAtPoint(field, event.clientX, event.clientY));

    if (event.shiftKey) {
      let anchor = lineRange?.anchor ?? null;
      const activeElement = activeId && inputRefs.current[activeId];
      const activeLineNow = lines.find((candidate) => candidate.id === activeId);
      if (!anchor && activeElement && activeLineNow && document.activeElement === activeElement) {
        const boxAnchor =
          activeElement.selectionDirection === "backward" ? activeElement.selectionEnd : activeElement.selectionStart;
        anchor = { id: activeLineNow.id, offset: toTextOffset(activeLineNow, boxAnchor) };
      }
      if (anchor && (anchor.id !== line.id || lineRange)) {
        event.preventDefault();
        selectTo(anchor, { id: line.id, offset: pointOffset });
      }
      return;
    }

    setLineRange(null);
    const anchor = { id: line.id, offset: pointOffset };
    let focus = null;
    const handleMove = (moveEvent) => {
      const target = lineAtPoint(moveEvent.clientX, moveEvent.clientY);
      if (!target) return;
      if (target.id === anchor.id) {
        if (focus) {
          focus = null;
          setLineRange(null);
        }
        return;
      }
      const targetLine = lines.find((candidate) => candidate.id === target.id);
      if (!targetLine) return;
      focus = {
        id: target.id,
        offset: toTextOffset(targetLine, boxOffsetAtPoint(target.field, moveEvent.clientX, moveEvent.clientY)),
      };
      setLineRange({ anchor, focus });
    };
    const handleUp = () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      if (!focus) return;
      field.setSelectionRange(field.selectionStart, field.selectionStart);
      placeCaret(focus);
    };
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  }

  // Keys while text is selected across lines. Returns true when handled.
  function handleRangeKeyDown(event) {
    const { key } = event;
    if (key === "Shift" || key === "Meta" || key === "Control" || key === "Alt") return true;
    if (event.metaKey || event.ctrlKey) return false;
    if (key === "Backspace" || key === "Delete" || key === "Enter") {
      event.preventDefault();
      replaceSelectedRange();
      return true;
    }
    if (key === "Escape") {
      event.preventDefault();
      setLineRange(null);
      placeCaret(lineRange.focus);
      return true;
    }
    if (event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
      event.preventDefault();
      const index = lines.findIndex((line) => line.id === lineRange.focus.id);
      const next = lines[index + (key === "ArrowUp" ? -1 : 1)];
      if (next) {
        const length = cleanStoredText(next.type, next.text).length;
        selectTo(lineRange.anchor, { id: next.id, offset: Math.min(lineRange.focus.offset, length) });
      }
      return true;
    }
    if (key.length === 1) {
      event.preventDefault();
      replaceSelectedRange(key);
      return true;
    }
    // Anything else (arrows, Home, End, Tab...) drops the selection and acts
    // as usual from the caret.
    setLineRange(null);
    return false;
  }

  // Shift+Up/Down on the first/last row of a line starts a selection into
  // the line above/below.
  function extendSelectionToAdjacentLine(event, line) {
    const isUp = event.key === "ArrowUp";
    if (!event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    const element = event.target;
    const backward = element.selectionDirection === "backward";
    const boxFocus = backward ? element.selectionStart : element.selectionEnd;
    const boxAnchor = backward ? element.selectionEnd : element.selectionStart;
    const { row, rows } = caretRowInfo(element, boxFocus);
    if (isUp ? row > 0 : row < rows - 1) return false;
    const index = lines.findIndex((candidate) => candidate.id === line.id);
    const next = lines[index + (isUp ? -1 : 1)];
    if (!next) return false;
    event.preventDefault();
    const length = cleanStoredText(next.type, next.text).length;
    selectTo(
      { id: line.id, offset: toTextOffset(line, boxAnchor) },
      { id: next.id, offset: Math.min(toTextOffset(line, boxFocus), length) },
    );
    return true;
  }

  function handleRangeClipboard(event, { cut = false } = {}) {
    if (!orderedRange) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", selectedRangeText());
    if (cut) replaceSelectedRange();
  }

  // Typing or deleting that doesn't come as a key press (phone keyboards,
  // dictation, emoji pickers) still replaces a selection across lines.
  const pageStackRef = useRef(null);
  const rangeInputRef = useRef(null);
  rangeInputRef.current = (event) => {
    if (!orderedRange) return;
    if (event.inputType === "insertText" || event.inputType === "insertReplacementText") {
      event.preventDefault();
      replaceSelectedRange(event.data ?? "");
    } else if (event.inputType.startsWith("delete") || event.inputType === "insertLineBreak") {
      event.preventDefault();
      replaceSelectedRange();
    }
  };
  useEffect(() => {
    const element = pageStackRef.current;
    if (!element) return undefined;
    const handleBeforeInput = (event) => rangeInputRef.current(event);
    element.addEventListener("beforeinput", handleBeforeInput);
    return () => element.removeEventListener("beforeinput", handleBeforeInput);
  }, []);

  // The lines the copy button takes: the whole selection across lines if
  // `line` is in it; for a line of a speech, the whole speech (character name,
  // parentheticals and dialogue); otherwise just `line`.
  function linesToCopy(line) {
    const index = lines.findIndex((candidate) => candidate.id === line.id);
    if (orderedRange && index >= orderedRange.startIndex && index <= orderedRange.endIndex) {
      return lines.slice(orderedRange.startIndex, orderedRange.endIndex + 1);
    }
    const isSpeechPart = (candidate) => candidate?.type === "parenthetical" || candidate?.type === "dialogue";
    if (line.type !== "character" && !isSpeechPart(line)) return [line];
    let start = index;
    while (line.type !== "character" && isSpeechPart(lines[start - 1])) start -= 1;
    if (lines[start - 1]?.type === "character" && line.type !== "character") start -= 1;
    let end = index;
    while (isSpeechPart(lines[end + 1])) end += 1;
    return lines.slice(start, end + 1);
  }

  // The copy button: puts the block on the clipboard as text (and screenplay
  // rich text), and remembers its lines so pasting that text back into the
  // script brings back the same lines, types and formatting included.
  const copiedBlockRef = useRef(null);
  async function copyBlock(line) {
    setOpenLineTypeMenuId(null);
    const block = linesToCopy(line).map((candidate) => structuredClone(candidate));
    const text = scriptToPlainText("", "", block);
    const html = scriptToHtml("", "", block, kind);
    copiedBlockRef.current = { text, lines: block };
    let copied = false;
    try {
      if (window.ClipboardItem && navigator.clipboard.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([text], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      copied = true;
    } catch {
      copied = copyWithCommand(text, html);
    }
    if (copied) {
      flashStatus(block.length === 1 ? "Copied line." : `Copied ${block.length} lines.`);
    } else {
      copiedBlockRef.current = null;
      flashStatus("Could not copy to clipboard.");
    }
  }

  // Fallback where the Clipboard API is refused: the browser's copy command,
  // with the data set in its copy event. Runs ahead of the editor's own copy
  // handler, which would otherwise copy the selected text instead.
  function copyWithCommand(text, html) {
    let wrote = false;
    const handleCopy = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.clipboardData.setData("text/plain", text);
      event.clipboardData.setData("text/html", html);
      wrote = true;
    };
    document.addEventListener("copy", handleCopy, { capture: true, once: true });
    try {
      document.execCommand("copy");
    } catch {
      // Treated as not copied below.
    }
    document.removeEventListener("copy", handleCopy, { capture: true });
    return wrote;
  }

  // Pasting a block from the copy button: its lines go in after the line being
  // edited (or in place of it, if it's empty), as one undo step.
  function pasteCopiedBlock(event) {
    const copied = copiedBlockRef.current;
    const pasted = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    // Only into a script line, not the title page.
    if (!copied || pasted !== copied.text || !event.target.closest?.(".script-line")) return false;
    const index = lines.findIndex((line) => line.id === activeId);
    if (index < 0) return false;
    event.preventDefault();
    const allowed = new Set(lineTypes.map((type) => type.id));
    const block = copied.lines.map((line) => ({
      ...structuredClone(line),
      id: crypto.randomUUID(),
      type: allowed.has(line.type) ? line.type : "scene-description",
    }));
    const current = lines[index];
    const replaces = current.type !== DUAL && !current.text;
    const last = block[block.length - 1];
    historyRef.current.isolateNext = true;
    setOpenLineTypeMenuId(null);
    aimCaretAtEnd(last);
    setLines((existing) => {
      const at = existing.findIndex((line) => line.id === current.id);
      if (at < 0) return existing;
      const next = [...existing];
      next.splice(replaces ? at : at + 1, replaces ? 1 : 0, ...block);
      return next;
    });
    setActiveId(last.id);
    return true;
  }

  function handleRangePaste(event) {
    if (!orderedRange) {
      pasteCopiedBlock(event);
      return;
    }
    event.preventDefault();
    replaceSelectedRange(event.clipboardData.getData("text/plain").replace(/\s*\n\s*/g, " "));
  }

  // The lines a move takes: the whole selection across lines if `line` is in
  // it, otherwise just `line`.
  function linesToMove(line) {
    const index = lines.findIndex((candidate) => candidate.id === line.id);
    if (orderedRange && index >= orderedRange.startIndex && index <= orderedRange.endIndex) {
      return lines.slice(orderedRange.startIndex, orderedRange.endIndex + 1);
    }
    return [line];
  }

  // Moves lines (in order, as one block) to land before lines[dropIndex].
  // The caret and any selection stay put, without scrolling unless `reveal`.
  function moveLines(ids, dropIndex, { reveal = false } = {}) {
    const moving = lines.filter((line) => ids.includes(line.id));
    const next = [
      ...lines.slice(0, dropIndex).filter((line) => !ids.includes(line.id)),
      ...moving,
      ...lines.slice(dropIndex).filter((line) => !ids.includes(line.id)),
    ];
    if (next.every((line, index) => line === lines[index])) return;

    const focused = document.activeElement;
    const focusedId = focused?.closest?.(".page-stack .script-line[data-line-id]")?.dataset.lineId;
    const focusedKey = focused?.dataset?.focusKey ?? focusedId;
    const selection = focusedId ? [focused.selectionStart, focused.selectionEnd] : null;
    const range = lineRange;
    composingLineIdRef.current = null;
    editorSelectionRef.current = null;
    historyRef.current.isolateNext = true;
    setOpenLineTypeMenuId(null);
    setLines(next);
    if (!focusedId) setActiveId(ids[0]);
    // Moving a text box can drop its focus; put it back once it's in place.
    requestAnimationFrame(() => {
      setLineRange(range);
      const element = focusedKey && inputRefs.current[focusedKey];
      if (!element) return;
      if (document.activeElement !== element) element.focus({ preventScroll: true });
      element.setSelectionRange(selection[0], selection[1]);
      if (reveal) element.scrollIntoView({ block: "nearest" });
    });
  }

  // Option+Up/Down moves the line (or the selected lines) one line up/down.
  function moveLinesByKey(event, line) {
    const isUp = event.key === "ArrowUp";
    if (!event.altKey || event.metaKey || event.ctrlKey || (!isUp && event.key !== "ArrowDown")) return false;
    event.preventDefault();
    const block = linesToMove(line);
    const first = lines.findIndex((candidate) => candidate.id === block[0].id);
    const last = first + block.length - 1;
    if (isUp ? first === 0 : last === lines.length - 1) return true;
    moveLines(
      block.map((candidate) => candidate.id),
      isUp ? first - 1 : last + 2,
      { reveal: true },
    );
    return true;
  }

  // Dragging a line's handle: a bar shows where it will land, the page
  // scrolls near the top and bottom edges, Escape cancels.
  function startLineDrag(event, line) {
    if (event.button !== 0) return;
    event.preventDefault();
    const ids = linesToMove(line).map((candidate) => candidate.id);
    const first = lines.findIndex((candidate) => candidate.id === ids[0]);
    const last = first + ids.length - 1;
    let pointerY = event.clientY;
    let dropIndex = null;
    setLineDrag({ ids, dropIndex: null });

    const findDropIndex = () => {
      let index = lines.length;
      for (const element of document.querySelectorAll(".page-stack .script-line[data-line-id]")) {
        const rect = element.getBoundingClientRect();
        if (pointerY < rect.top + rect.height / 2) {
          index = lines.findIndex((candidate) => candidate.id === element.dataset.lineId);
          break;
        }
      }
      dropIndex = index >= first && index <= last + 1 ? null : index;
      setLineDrag((current) => (current && current.dropIndex !== dropIndex ? { ...current, dropIndex } : current));
    };
    const scrollTimer = setInterval(() => {
      const step = pointerY < 80 ? -14 : pointerY > window.innerHeight - 90 ? 14 : 0;
      if (!step) return;
      window.scrollBy(0, step);
      deskRef.current?.scrollBy(0, step);
      findDropIndex();
    }, 16);
    const handleMove = (moveEvent) => {
      pointerY = moveEvent.clientY;
      findDropIndex();
    };
    const finish = (drop) => {
      clearInterval(scrollTimer);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("keydown", handleKey, true);
      setLineDrag(null);
      if (drop && dropIndex !== null) moveLines(ids, dropIndex);
    };
    const handleUp = () => finish(true);
    const handleCancel = () => finish(false);
    const handleKey = (keyEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("keydown", handleKey, true);
  }

  // The scene list: the headings with where each scene starts and ends.
  const outline = useMemo(() => buildOutline(lines), [lines]);

  // The page each heading is on, for the scene list (the title page isn't
  // counted, as on the pages themselves).
  const pageOfLine = useMemo(() => {
    const result = new Map();
    pages.forEach((pageLines, pageIndex) => {
      pageLines.forEach(({ line }) => {
        if (HEADING_TYPES.has(line.type)) result.set(line.id, pageIndex + 1);
      });
    });
    return result;
  }, [pages]);

  // The scene (and act) the caret is in, to highlight in the list.
  const currentOutlineIds = useMemo(() => {
    const index = lines.findIndex((line) => line.id === activeId);
    const ids = new Set();
    if (index < 0) return ids;
    const containing = outline.filter((entry) => entry.start <= index && index < entry.end);
    containing.forEach((entry) => ids.add(entry.id));
    return ids;
  }, [outline, lines, activeId]);

  // Moves a scene or act to land before lines[dropIndex], as one undo step.
  function moveOutlineEntry(entry, dropIndex) {
    if (dropIndex === null || (dropIndex >= entry.start && dropIndex <= entry.end)) return;
    moveLines(
      lines.slice(entry.start, entry.end).map((line) => line.id),
      dropIndex,
    );
    // Show where it went, without taking focus from the list.
    requestAnimationFrame(() => {
      inputRefs.current[entry.id]?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }

  // Scrolls the script to a scene. With `focus`, the caret goes to the end
  // of its title; phones only scroll, so the keyboard stays down.
  function jumpToLine(lineId, { focus = true } = {}) {
    const line = lines.find((candidate) => candidate.id === lineId);
    if (!line) return;
    setLineRange(null);
    setOpenLineTypeMenuId(null);
    setActiveId(line.id);
    const element = inputRefs.current[line.id];
    if (focus) {
      aimCaretAtEnd(line);
      if (element) restoreEditorFocus(line.id, element);
      return;
    }
    composingLineIdRef.current = null;
    editorSelectionRef.current = null;
    if (document.activeElement?.closest?.(".script-line")) document.activeElement.blur();
    element?.scrollIntoView({ block: "center" });
  }

  // A click that ends a drag in the scene list mustn't also jump to the scene.
  const sceneClickBlockedRef = useRef(false);

  function handleSceneClick(entry, place) {
    if (sceneClickBlockedRef.current) {
      sceneClickBlockedRef.current = false;
      return;
    }
    const isTouch = window.matchMedia?.("(pointer: coarse)").matches;
    setIsSceneMenuOpen(false);
    setIsMenuOpen(false);
    jumpToLine(entry.id, { focus: place === "panel" && !isTouch });
  }

  // Option+Up/Down on a scene in the list moves it past the scene above or
  // below (an act past the act above or below).
  function handleSceneKeyDown(event, entry) {
    const isUp = event.key === "ArrowUp";
    if (!event.altKey || event.metaKey || event.ctrlKey || (!isUp && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const slots = outlineDropSlots(outline, entry, lines.length);
    const dropIndex = isUp
      ? slots.filter((slot) => slot < entry.start).at(-1)
      : slots.find((slot) => slot > entry.end);
    if (dropIndex === undefined) return;
    const list = event.currentTarget.closest(".scene-list");
    moveOutlineEntry(entry, dropIndex);
    // Reordering the list can drop the button's focus; keep it.
    requestAnimationFrame(() => {
      list?.querySelector(`[data-entry-id="${entry.id}"] .scene-item-button`)?.focus({ preventScroll: true });
    });
  }

  // Dragging a scene in the list. With a mouse the whole row drags once it
  // moves a few pixels (a plain click jumps to the scene); on a touch screen
  // the grip drags and the rest of the row scrolls the list. The nearest gap
  // between scenes shows a bar, the list scrolls near its edges, and Escape
  // cancels.
  function startSceneDrag(event, entry) {
    if (event.button !== 0) return;
    const onGrip = Boolean(event.target.closest?.(".scene-grip"));
    if (event.pointerType !== "mouse" && !onGrip) return;
    const list = event.currentTarget.closest(".scene-list");
    const scroller = scrollParent(list);
    const ids = lines.slice(entry.start, entry.end).map((line) => line.id);
    const slots = outlineDropSlots(outline, entry, lines.length);
    const startX = event.clientX;
    const startY = event.clientY;
    let pointerY = event.clientY;
    let dragging = false;
    let dropIndex = null;
    let scrollTimer = null;

    const findDropIndex = () => {
      const rows = [...list.querySelectorAll(".scene-item[data-start]")];
      let best = null;
      for (const slot of slots) {
        const row = rows.find((candidate) => Number(candidate.dataset.start) === slot);
        const last = rows[rows.length - 1];
        const y = row ? row.getBoundingClientRect().top : slot === lines.length && last ? last.getBoundingClientRect().bottom : null;
        if (y === null) continue;
        const distance = Math.abs(pointerY - y);
        if (!best || distance < best.distance) best = { slot, distance };
      }
      dropIndex = best && (best.slot < entry.start || best.slot > entry.end) ? best.slot : null;
      setSceneDrag((current) => (current && current.dropIndex !== dropIndex ? { ...current, dropIndex } : current));
    };
    const begin = () => {
      dragging = true;
      setSceneDrag({ ids, dropIndex: null });
      scrollTimer = setInterval(() => {
        const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
        const step = pointerY < box.top + 36 ? -10 : pointerY > box.bottom - 36 ? 10 : 0;
        if (!step) return;
        (scroller ?? window).scrollBy(0, step);
        findDropIndex();
      }, 16);
    };
    const handleMove = (moveEvent) => {
      pointerY = moveEvent.clientY;
      if (!dragging) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5) return;
        begin();
      }
      moveEvent.preventDefault();
      findDropIndex();
    };
    const finish = (drop) => {
      clearInterval(scrollTimer);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("keydown", handleKey, true);
      if (!dragging) return;
      sceneClickBlockedRef.current = true;
      // The click that follows pointerup (if any) comes right away.
      setTimeout(() => {
        sceneClickBlockedRef.current = false;
      }, 0);
      setSceneDrag(null);
      if (drop) moveOutlineEntry(entry, dropIndex);
    };
    const handleUp = () => finish(true);
    const handleCancel = () => finish(false);
    const handleKey = (keyEvent) => {
      if (keyEvent.key !== "Escape" || !dragging) return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finish(false);
    };
    if (onGrip) {
      // The grip drags straight away (on touch, before the page can scroll).
      event.preventDefault();
      begin();
    }
    window.addEventListener("pointermove", handleMove, { passive: false });
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("keydown", handleKey, true);
  }

  // Escape closes the tablet scene dropdown (unless a drag is using Escape).
  useEffect(() => {
    if (!isSceneMenuOpen) return undefined;
    const handleKey = (event) => {
      if (event.key === "Escape" && !event.defaultPrevented) setIsSceneMenuOpen(false);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isSceneMenuOpen]);

  // The X beside the active line deletes the whole line and puts the caret at
  // the end of the line above (or the one below, for the first line). The only
  // line left in a script is cleared instead.
  function deleteLine(line) {
    if (orderedRange) {
      deleteSelectedLines();
      return;
    }
    const index = lines.findIndex((candidate) => candidate.id === line.id);
    if (index < 0) return;
    setOpenLineTypeMenuId(null);
    if (lines.length === 1) {
      const blank = { ...line, text: "", styles: undefined, dual: undefined };
      aimCaretAtEnd(blank);
      setLines([blank]);
      return;
    }
    const target = lines[index > 0 ? index - 1 : 1];
    aimCaretAtEnd(target);
    setLines((current) => current.filter((candidate) => candidate.id !== line.id));
    setActiveId(target.id);
  }

  // Backspace at the very start of a line joins it onto the end of the line
  // above (an empty line just goes away), like a text editor. The caret lands
  // where the two lines meet, so holding Backspace keeps deleting upward.
  function mergeIntoPreviousLine(line) {
    const index = lines.findIndex((candidate) => candidate.id === line.id);
    if (index === 0) {
      if (!line.text && lines.length > 1) removeLine(line.id);
      return;
    }
    if (index < 0) return;

    const previous = lines[index - 1];
    // Text can't join onto dual dialogue: an empty line goes away, and either
    // way the caret moves up to the end of the second speech.
    if (previous.type === DUAL) {
      setOpenLineTypeMenuId(null);
      aimCaretAtEnd(previous);
      if (!cleanStoredText(line.type, line.text)) {
        setLines((current) => current.filter((candidate) => candidate.id !== line.id));
      }
      setActiveId(previous.id);
      return;
    }
    const previousText = cleanStoredText(previous.type, previous.text);
    const caret = boxOffsetShift(previous.type) + previousText.length;
    const mergedText = cleanStoredText(previous.type, previousText + cleanStoredText(line.type, line.text));

    composingLineIdRef.current = previous.id;
    editorSelectionRef.current = { id: previous.id, start: caret, end: caret };
    setOpenLineTypeMenuId(null);
    setLines((current) =>
      current
        .filter((candidate) => candidate.id !== line.id)
        .map((candidate) => {
          if (candidate.id !== previous.id) return candidate;
          const styles = normalizeStyles([
            ...(previous.styles ?? []),
            ...(line.styles ?? []).map((range) => ({
              ...range,
              start: range.start + previousText.length,
              end: range.end + previousText.length,
            })),
          ]);
          return { ...candidate, text: mergedText, styles: styles.length ? styles : undefined };
        }),
    );
    setActiveId(previous.id);
  }

  function cycleType(line) {
    const index = lineTypes.findIndex((type) => type.id === line.type);
    changeLineType(line, lineTypes[(index + 1) % lineTypes.length].id);
  }

  // Changes a line's type, from Tab or the line type menu, keeping the caret
  // at the end of its text.
  function changeLineType(line, type) {
    setOpenLineTypeMenuId(null);
    setActiveId(line.id);
    if (type !== DUAL && line.type !== DUAL) {
      if (type === line.type) return;
      composingLineIdRef.current = line.id;
      const caret = endCaret(type, line.text);
      editorSelectionRef.current = { id: line.id, start: caret, end: caret };
      // A type change is its own undo step, apart from the typing before it.
      historyRef.current.isolateNext = true;
      updateLine(line.id, { type });
      return;
    }
    if (type === line.type) return;
    const converted = convertLineType(line, type);
    if (type === DUAL) {
      // The first empty box, to carry on writing.
      const field = DUAL_FIELDS.find((candidate) => !dualValue(converted, candidate)) ?? "rightText";
      const key = dualKey(line.id, field);
      const position = dualValue(converted, field).length;
      composingLineIdRef.current = key;
      editorSelectionRef.current = { id: key, start: position, end: position };
    } else {
      aimCaretAtEnd(converted);
    }
    historyRef.current.isolateNext = true;
    setLines((current) => current.map((candidate) => (candidate.id === line.id ? convertLineType(candidate, type) : candidate)));
  }

  // Puts the caret in one box of a dual dialogue line, at `caret` or the end.
  function focusDualField(line, field, caret = "end") {
    const key = dualKey(line.id, field);
    const position = caret === "end" ? dualValue(line, field).length : caret;
    composingLineIdRef.current = key;
    editorSelectionRef.current = { id: key, start: position, end: position };
    setOpenLineTypeMenuId(null);
    setActiveId(line.id);
    const element = inputRefs.current[key];
    if (!element) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(position, position);
  }

  function handleDualFocus(line, field) {
    const key = dualKey(line.id, field);
    if (composingLineIdRef.current !== key) editorSelectionRef.current = null;
    setActiveId(line.id);
    composingLineIdRef.current = key;
    setActiveDualField(key);
  }

  function handleDualBlur(event, key) {
    handleLineBlur(event, key);
    // Moving to another box sets the new one on focus. Changing state here
    // would re-render before focus moves and pull it back to this box.
    if (event.relatedTarget?.closest?.(".script-line")) return;
    setActiveDualField((current) => (current === key ? null : current));
  }

  // A click in a box's blank space (under the shorter speech, or around a
  // name) puts the caret at the end of that box.
  function handleDualCellMouseDown(event, line, field) {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    event.preventDefault();
    focusDualField(line, field);
  }

  function setDualValue(lineId, field, value) {
    const { side, part } = dualField(field);
    setLines((current) =>
      current.map((candidate) => {
        if (candidate.id !== lineId) return candidate;
        const sides = dualSides(candidate);
        const nextSide = { ...sides[side], [part]: part === "name" ? value.toUpperCase() : value };
        if (part === "text") {
          const styles = adjustStylesForEdit(sides[side].styles, sides[side].text, value);
          nextSide.styles = styles?.length ? styles : undefined;
        }
        return { ...candidate, dual: { ...candidate.dual, ...sides, [side]: nextSide } };
      }),
    );
  }

  function handleDualChange(event, line, field) {
    captureEditorSelection(dualKey(line.id, field), event.target);
    setDualValue(line.id, field, event.target.value);
  }

  // Keys in a dual dialogue box. Enter steps name, speech, second name,
  // second speech, then starts a new line; Up/Down and Backspace move between
  // the boxes and on to the lines around; Tab changes the type as usual.
  function handleDualKeyDown(event, line, field) {
    if (moveLinesByKey(event, line)) return;
    if (orderedRange && handleRangeKeyDown(event)) return;
    const element = event.target;
    const collapsed = element.selectionStart === element.selectionEnd;
    const atStart = collapsed && element.selectionStart === 0;
    const index = DUAL_FIELDS.indexOf(field);
    const { part } = dualField(field);

    if (event.key === "Tab") {
      event.preventDefault();
      cycleType(line);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (field === "leftName" && atStart && !isDualEmpty(line)) {
        insertLineAbove(line, "character");
        return;
      }
      const key = dualKey(line.id, field);
      if (part === "name" && !event.shiftKey && activeDualCompletion?.key === key) {
        setDualValue(line.id, field, activeDualCompletion.full);
      }
      if (field === "rightText") addLine(line.id);
      else focusDualField(line, DUAL_FIELDS[index + 1]);
      return;
    }
    if (event.key === "Backspace" && atStart) {
      if (index > 0) {
        event.preventDefault();
        focusDualField(line, DUAL_FIELDS[index - 1]);
      } else if (isDualEmpty(line)) {
        event.preventDefault();
        deleteLine(line);
      }
      return;
    }
    const isUp = event.key === "ArrowUp";
    if ((isUp || event.key === "ArrowDown") && collapsed && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const { row, rows } = caretRowInfo(element);
      if (isUp ? row > 0 : row < rows - 1) return;
      event.preventDefault();
      const { side } = dualField(field);
      if (part === "name" && !isUp) focusDualField(line, `${side}Text`, 0);
      else if (part === "text" && isUp) focusDualField(line, `${side}Name`);
      else {
        const target = lines[lines.findIndex((candidate) => candidate.id === line.id) + (isUp ? -1 : 1)];
        if (target) enterLine(target, !isUp);
      }
    }
  }

  function focusNextScriptInput() {
    const targetLine = activeLine ?? lines[0];
    if (targetLine) {
      setActiveId(targetLine.id);
      const targetElement = inputRefs.current[targetLine.id];
      if (targetElement) {
        targetElement.focus({ preventScroll: true });
        const value = targetElement.value ?? "";
        const start = value.length;
        targetElement.setSelectionRange(start, start);
        return true;
      }
    }

    if (lines.length > 0) {
      addLine(lines[lines.length - 1].id);
      return true;
    }

    addLine(null, "scene-title");
    return true;
  }

  function handleParentheticalChange(event, line) {
    const rawValue = event.target.value;
    const cursor = event.target.selectionStart;
    const inner = parseParentheticalInput(rawValue, line.type);
    // Keep the caret right after what was typed: count the text before it,
    // ignoring the parentheses that come off, then step past the "(".
    const before = rawValue.slice(0, cursor);
    const textBeforeCursor =
      line.type === "parenthetical" ? before.replace(/[()]/g, "") : before.replace(/^\(/, "");
    const nextCursor = 1 + Math.min(textBeforeCursor.length, inner.length);

    composingLineIdRef.current = line.id;
    editorSelectionRef.current = { id: line.id, start: nextCursor, end: nextCursor };
    updateLine(line.id, { text: inner });
  }

  function handleParentheticalKeyDown(event, line) {
    if (moveLinesByKey(event, line)) return;
    if (orderedRange && handleRangeKeyDown(event)) return;
    const element = event.target;
    const pos = element.selectionStart;
    const end = element.selectionEnd;
    const length = element.value.length;

    if (pos === end) {
      if (event.key === "Backspace" && pos <= 1) {
        event.preventDefault();
        mergeIntoPreviousLine(line);
        return;
      }
      if (event.key === "Delete" && pos >= length - 1) {
        event.preventDefault();
        return;
      }
      if (event.key === "ArrowLeft" && pos <= 1) {
        event.preventDefault();
        return;
      }
      if (event.key === "ArrowRight" && pos >= length - 1) {
        event.preventDefault();
        return;
      }
    }

    if (event.key === "Enter") {
      event.preventDefault();
      if (isCaretAtTextStart(event, line)) insertLineAbove(line);
      else if (shouldSplitOnEnter(event, line)) splitLine(line, pos, end);
      else addLine(line.id);
      return;
    }

    handleKeyDown(event, line);
  }

  // Up/Down on the first/last visual row of a line moves to the previous/next
  // line, like moving between lines in a text editor.
  function moveToAdjacentLine(event, line) {
    const isUp = event.key === "ArrowUp";
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    const element = event.target;
    if (element.selectionStart !== element.selectionEnd) return false;

    const { row, rows } = caretRowInfo(element);
    if (isUp ? row > 0 : row < rows - 1) return false;

    const index = lines.findIndex((candidate) => candidate.id === line.id);
    const target = lines[index + (isUp ? -1 : 1)];
    if (!target) return false;

    event.preventDefault();
    enterLine(target, !isUp);
    return true;
  }

  // Moves the caret into a line from the one above (to its start) or below
  // (to its end). Dual dialogue is entered at the first name from above and
  // the end of the first speech from below.
  function enterLine(target, fromAbove) {
    if (target.type === DUAL) {
      focusDualField(target, fromAbove ? "leftName" : "leftText", fromAbove ? 0 : "end");
      return;
    }
    const targetText = sheetText(target);
    const wrapped = boxOffsetShift(target.type);
    const caret = fromAbove ? wrapped : targetText.length - wrapped;
    composingLineIdRef.current = target.id;
    editorSelectionRef.current = { id: target.id, start: caret, end: caret };
    setOpenLineTypeMenuId(null);
    setActiveId(target.id);
  }

  // Fills in the character name and moves to that character's dialogue: the
  // next line if it's an empty dialogue or parenthetical, else a new dialogue
  // line (Tab changes its type).
  function acceptCharacterName(line, name) {
    updateLine(line.id, { text: name });
    const index = lines.findIndex((candidate) => candidate.id === line.id);
    const next = lines[index + 1];
    const speechFollows = next && (next.type === "dialogue" || next.type === "parenthetical");
    if (speechFollows && !cleanStoredText(next.type, next.text).trim()) {
      const caret = boxOffsetShift(next.type);
      composingLineIdRef.current = next.id;
      editorSelectionRef.current = { id: next.id, start: caret, end: caret };
      setActiveId(next.id);
    } else {
      addLine(line.id, "dialogue");
    }
  }

  function handleKeyDown(event, line) {
    if (moveLinesByKey(event, line)) return;
    if (orderedRange && handleRangeKeyDown(event)) return;
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && extendSelectionToAdjacentLine(event, line)) {
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && moveToAdjacentLine(event, line)) {
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      cycleType(line);
      return;
    }
    if (event.key === "Enter" && !isWrapped(line.type)) {
      event.preventDefault();
      if (!event.shiftKey && isCaretAtTextStart(event, line)) {
        insertLineAbove(line);
        return;
      }
      // Character lines keep Enter for filling in the name (below).
      if (line.type !== "character" && shouldSplitOnEnter(event, line)) {
        splitLine(line, event.target.selectionStart, event.target.selectionEnd);
        return;
      }
      // On a character line Enter takes the suggested name (or what was typed)
      // and moves on to that character's dialogue.
      if (line.type === "character" && !event.shiftKey) {
        const suggestion = line.id === activeId ? activeCharacterCompletion?.full : null;
        if (suggestion || line.text.trim()) {
          acceptCharacterName(line, suggestion ?? line.text.trim());
          return;
        }
      }
      addLine(line.id);
      return;
    }
    const element = event.target;
    if (event.key === "Backspace" && element.selectionStart === 0 && element.selectionEnd === 0) {
      event.preventDefault();
      mergeIntoPreviousLine(line);
    }
  }

  function downloadPdf() {
    setOpenLineTypeMenuId(null);
    setIsMenuOpen(false);
    document.title = `${title || "screenplay"}.pdf`;
    window.print();
    document.title = "Script Editor";
  }

  // Copies rich text (screenplay layout for docs and word processors) plus a
  // plain-text version with one element per line for everything else.
  async function copyScriptToClipboard() {
    setIsMenuOpen(false);
    const text = scriptToPlainText(title, author, lines, kind === THEATER ? front : null);
    const html = scriptToHtml(title, author, lines, kind, kind === THEATER ? front : null);

    try {
      if (window.ClipboardItem && navigator.clipboard.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([text], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      flashStatus("Copied script to clipboard.");
    } catch {
      flashStatus("Could not copy to clipboard.");
    }
  }

  // Imported scripts open in a new tab, named after the script's own title
  // header if it has one, else the file.
  function applyImportedText(rawText, label = "text", importTitle, parseOptions = {}) {
    const kindChoice = parseOptions.kind ?? FILM;
    const parsed = parseScriptText(rawText, { ...parseOptions, kind: kindChoice });
    if (!parsed.lines.length) {
      flashStatus(`No editable text found in that ${label}.`);
      return false;
    }

    openNewScript({
      title: parsed.title || importTitle || untitledFor(kindChoice),
      author: parsed.author,
      front: parsed.front,
      lines: parsed.lines,
      kind: kindChoice,
    });
    setImportText("");
    flashStatus(`Imported ${parsed.lines.length} lines from ${label} into a new tab.`);
    return true;
  }

  // Each New Script choice first asks Theater or Film.
  function askScriptKind(step) {
    setKindStep(step);
    openModal("script-kind");
  }

  function chooseScriptKind(chosenKind) {
    if (kindStep === "blank") {
      closeModal();
      openNewScript({ kind: chosenKind }, { focus: true });
    } else if (kindStep === "upload") {
      setImportKind(chosenKind);
      closeModal();
      fileInputRef.current?.click();
    } else {
      setImportKind(chosenKind);
      openModal("import-paste");
    }
  }

  async function handleFileUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    flashStatus(`Reading ${file.name}...`);

    try {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      const rawText = isPdf ? await extractPdfText(file) : await file.text();
      applyImportedText(rawText, file.name, file.name.replace(/\.[^.]+$/, ""), { joinWrappedLines: isPdf, kind: importKind });
    } catch (error) {
      flashStatus(`Could not import ${file.name}. ${error.message}`);
    } finally {
      setIsImporting(false);
      event.target.value = "";
    }
  }

  const modalTone = MODAL_COLORS[((modalColorIndex % MODAL_COLORS.length) + MODAL_COLORS.length) % MODAL_COLORS.length];
  const modalStyle = { background: `var(--button-${modalTone}-bg)` };

  // The New Script choices wear sidebar button colors. One that would match
  // the dialog's own color (it changes each time) borrows a spare one.
  const choiceTones = (() => {
    const preferred = ["copy", "import", "new"];
    const spare = MODAL_COLORS.filter((tone) => tone !== modalTone && !preferred.includes(tone));
    return preferred.map((tone) => (tone === modalTone ? spare[0] : tone));
  })();
  const choiceStyle = (index) => ({ background: `var(--button-${choiceTones[index]}-bg)` });

  // One box of a dual dialogue line: a name (with the same ghost suggestion
  // as character lines) or a speech (with formatting drawn underneath).
  function renderDualField(line, field) {
    const key = dualKey(line.id, field);
    const { side, part } = dualField(field);
    const sides = dualSides(line);
    const props = {
      value: sides[side][part],
      "data-focus-key": key,
      "data-dual-field": field,
      onFocus: () => handleDualFocus(line, field),
      onBlur: (event) => handleDualBlur(event, key),
      onChange: (event) => handleDualChange(event, line, field),
      onKeyDown: (event) => handleDualKeyDown(event, line, field),
      "aria-label": `${side === "left" ? "First" : "Second"} character's ${part === "name" ? "name" : "dialogue"}`,
    };
    if (part === "name") {
      const completion = activeDualCompletion?.key === key ? activeDualCompletion : null;
      const typedWidth = completion ? scriptTextWidth(props.value) : 0;
      const suffixWidth = completion ? scriptTextWidth(completion.suffix) : 0;
      return (
        <div
          className={`dual-cell dual-cell--${field}`}
          key={field}
          onMouseDown={(event) => handleDualCellMouseDown(event, line, field)}
        >
          <input
            {...props}
            ref={(element) => {
              assignInputRef(key, element);
              // Moving into the line from elsewhere lands in the first name.
              if (field === "leftName") assignInputRef(line.id, element);
            }}
            className="line-input"
            type="text"
            placeholder={completion ? "" : DUAL_PLACEHOLDERS[field]}
            style={completion ? { paddingRight: `${suffixWidth}px` } : undefined}
            autoComplete="off"
          />
          {completion && (
            <span
              className="inline-completion-suffix"
              style={{ left: `calc(50% + ${(typedWidth - suffixWidth) / 2}px)` }}
              aria-hidden="true"
            >
              {completion.suffix}
            </span>
          )}
        </div>
      );
    }
    const formatted = sides[side].styles?.length;
    return (
      <div
        className={`dual-cell dual-cell--${field}`}
        key={field}
        onMouseDown={(event) => handleDualCellMouseDown(event, line, field)}
      >
        {formatted ? (
          <div className="formatted-mirror" aria-hidden="true">
            <FormattedLineText line={dualSpeechLine(sides[side])} />
          </div>
        ) : null}
        <textarea
          {...props}
          ref={(element) => assignInputRef(key, element, true)}
          className={formatted ? "is-formatted" : undefined}
          placeholder={DUAL_PLACEHOLDERS[field]}
          rows={1}
        />
      </div>
    );
  }

  function renderModal(labelId, children, { closeButton = false } = {}) {
    return (
      <div className="modal-root" role="presentation">
        <button type="button" className="modal-backdrop" aria-label="Close dialog" onClick={closeModal} />
        <div
          className={`modal-card ${closeButton ? "modal-card--closable" : ""}`}
          style={modalStyle}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelId}
        >
          {closeButton && (
            <button type="button" className="modal-close" onClick={closeModal} aria-label="Close">
              <X size={18} aria-hidden="true" />
            </button>
          )}
          {children}
        </div>
      </div>
    );
  }

  // The theme switch, in the top bar and in the phone menu. Each copy needs
  // its own radio group name.
  function renderThemeToggle(name) {
    return (
      <div className="theme-toggle" role="radiogroup" aria-label="Theme selection">
        {[
          { id: "fun", label: "Fun" },
          { id: "boring", label: "Focused" },
        ].map((option) => (
          <label key={option.id} className={`theme-option ${theme === option.id ? "is-active" : ""}`}>
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={theme === option.id}
              onChange={() => setTheme(option.id)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    );
  }

  // The scene list: in the right-hand panel (a header dropdown on tablets)
  // or in the phone menu. `place` is "panel" or "menu".
  function renderSceneList(place) {
    if (!outline.length) {
      return (
        <p className="scene-list-empty">
          {kind === THEATER ? "Act and scene titles show up here." : "Scene titles show up here."}
        </p>
      );
    }
    const last = outline[outline.length - 1];
    return (
      <ol className={`scene-list scene-list--${place}`} aria-label="Scenes">
        {outline.map((entry) => {
          const line = lines[entry.start];
          const name = cleanStoredText(line.type, line.text).trim().toUpperCase();
          const fallback = entry.type === "act-title" ? "Untitled act" : "Untitled scene";
          const page = pageOfLine.get(entry.id);
          return (
            <li
              key={entry.id}
              data-entry-id={entry.id}
              data-start={entry.start}
              className={[
                "scene-item",
                `scene-item--${entry.type}`,
                entry.inAct && "is-in-act",
                currentOutlineIds.has(entry.id) && "is-current",
                sceneDrag?.ids.includes(entry.id) && "is-being-moved",
                sceneDrag && sceneDrag.dropIndex === entry.start && "is-drop-before",
                sceneDrag && sceneDrag.dropIndex === lines.length && entry === last && "is-drop-after",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <button
                type="button"
                className="scene-item-button"
                onPointerDown={(event) => startSceneDrag(event, entry)}
                onClick={() => handleSceneClick(entry, place)}
                onKeyDown={(event) => handleSceneKeyDown(event, entry)}
                aria-current={currentOutlineIds.has(entry.id) && entry.type === "scene-title" ? "true" : undefined}
                title={`${name || fallback}. Drag, or press Option+Up/Down, to move it.`}
              >
                <span className="scene-grip" aria-hidden="true">
                  <GripVertical size={14} />
                </span>
                {entry.number !== null && <span className="scene-number">{entry.number}</span>}
                <span className={`scene-name ${name ? "" : "is-untitled"}`}>{name || fallback}</span>
                {page && <span className="scene-page">p. {page}</span>}
              </button>
            </li>
          );
        })}
      </ol>
    );
  }

  const sceneCount = outline.filter((entry) => entry.type === "scene-title").length;

  // Keeps focus (and the selection) in the script when a toolbar button is pressed.
  const keepEditorFocus = (event) => event.preventDefault();

  const formatButtons = [
    { type: "bold", label: "Bold", shortcut: "⌘B", Icon: Bold },
    { type: "italic", label: "Italic", shortcut: "⌘I", Icon: Italic },
    { type: "strike", label: "Strikethrough", shortcut: "⌘⇧X", Icon: Strikethrough },
  ];

  return (
    <main className={`app-shell theme-${theme} ${lineDrag || sceneDrag ? "is-moving-lines" : ""}`}>
      <aside className="sidebar" aria-label="Editor sidebar">
        <div className="brand">
          <SketchyMascot className="brand-mascot" />
          <div>
            <strong>Sketchy</strong>
            <span>Screenplay editor</span>
          </div>
        </div>

        <div className="sidebar-meta">
          <div className="sidebar-actions">
            <button
              type="button"
              className="new-script-button"
              onClick={() => openModal("new-script")}
              aria-label="New script"
              data-tooltip="New Script"
            >
              <Plus size={20} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="icon-action-button icon-action-button--download"
              onClick={downloadPdf}
              aria-label="download pdf"
              data-tooltip="Download PDF"
            >
              <Download size={18} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="icon-action-button icon-action-button--copy"
              onClick={copyScriptToClipboard}
              aria-label="copy script"
              data-tooltip="Copy Script"
            >
              <Copy size={18} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="icon-action-button icon-action-button--restore"
              onClick={restoreBackupScript}
              aria-label="restore backup"
              data-tooltip="Restore Backup"
            >
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

      </aside>

      <div className="top-bar">
        <div className="top-bar-tools">
          <div className="top-bar-group" role="group" aria-label="Text formatting">
            {formatButtons.map(({ type, label, shortcut, Icon }) => (
              <button
                key={type}
                type="button"
                className="icon-action-button icon-action-button--format"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggleFormat(type)}
                aria-label={label.toLowerCase()}
                data-tooltip={`${label} ${shortcut}`}
              >
                <Icon size={18} aria-hidden="true" />
              </button>
            ))}
          </div>

          <button
            type="button"
            className="icon-action-button icon-action-button--undo"
            onMouseDown={(event) => event.preventDefault()}
            onClick={undo}
            disabled={!historyState.canUndo}
            aria-label="undo"
            data-tooltip="Undo ⌘Z"
          >
            <Undo2 size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-action-button icon-action-button--redo"
            onMouseDown={(event) => event.preventDefault()}
            onClick={redo}
            disabled={!historyState.canRedo}
            aria-label="redo"
            data-tooltip="Redo ⌘⇧Z"
          >
            <Redo2 size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="top-bar-end">
          {/* Tablets: the scene list drops down from here. */}
          <button
            type="button"
            className={`icon-action-button icon-action-button--scenes ${isSceneMenuOpen ? "is-pressed" : ""}`}
            onMouseDown={keepEditorFocus}
            onClick={() => setIsSceneMenuOpen((open) => !open)}
            aria-label={isSceneMenuOpen ? "Close scenes" : "Open scenes"}
            aria-expanded={isSceneMenuOpen}
            aria-controls="scene-panel"
            data-tooltip="Scenes"
          >
            <ListOrdered size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-action-button icon-action-button--help"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openModal("help")}
            aria-label="How it works"
            data-tooltip="How It Works"
          >
            <CircleQuestionMark size={20} aria-hidden="true" />
          </button>
          {renderThemeToggle("theme")}
        </div>
      </div>

      {status && (
        <div className="desk-status-list" aria-live="polite">
          <div className="desk-status">{status}</div>
        </div>
      )}

      <input
        ref={fileInputRef}
        className="hidden-file-input"
        type="file"
        accept={UPLOAD_ACCEPT}
        onChange={handleFileUpload}
        disabled={isImporting}
        tabIndex={-1}
        aria-hidden="true"
      />

      <section className="desk" ref={deskRef}>
        {modal === "new-script" &&
          renderModal(
            "new-script-title",
            <>
              <h2 id="new-script-title" className="modal-title">
                New Script
              </h2>
              <p className="modal-copy">Bring in a script by pasting text or uploading a file, or start from a blank one. It opens in a new tab.</p>

              <div className="modal-choice-grid modal-choice-grid--three">
                <button type="button" className="modal-choice" style={choiceStyle(0)} onClick={() => askScriptKind("paste")}>
                  <ClipboardPaste size={22} aria-hidden="true" />
                  Paste Text
                </button>
                <button
                  type="button"
                  className="modal-choice"
                  style={choiceStyle(1)}
                  onClick={() => askScriptKind("upload")}
                  disabled={isImporting}
                >
                  <FileUp size={22} aria-hidden="true" />
                  Upload File
                  <span className="modal-choice-hint">(this must be a {UPLOAD_EXTENSIONS.join(", ")} file)</span>
                </button>
                <button type="button" className="modal-choice" style={choiceStyle(2)} onClick={() => askScriptKind("blank")}>
                  <FilePlus2 size={22} aria-hidden="true" />
                  Blank Script
                </button>
              </div>
            </>,
            { closeButton: true },
          )}

        {modal === "script-kind" &&
          renderModal(
            "script-kind-title",
            <>
              <h2 id="script-kind-title" className="modal-title">
                {KIND_STEP_TITLES[kindStep]}
              </h2>
              <p className="modal-copy">
                {kindStep === "blank" ? "Pick what you're writing." : "Pick what kind of script you're bringing in."} A
                theater script adds act titles and lays out scenes and stage directions the stage way.
              </p>

              <div className="modal-choice-grid">
                <button type="button" className="modal-choice" style={choiceStyle(0)} onClick={() => chooseScriptKind(THEATER)}>
                  <Drama size={22} aria-hidden="true" />
                  Theater
                </button>
                <button type="button" className="modal-choice" style={choiceStyle(1)} onClick={() => chooseScriptKind(FILM)}>
                  <Clapperboard size={22} aria-hidden="true" />
                  Film
                </button>
              </div>
              <div className="modal-actions">
                <button type="button" className="modal-button" onClick={() => openModal("new-script")}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  Back
                </button>
              </div>
            </>,
            { closeButton: true },
          )}

        {modal === "import-paste" &&
          renderModal(
            "import-paste-title",
            <>
              <h2 id="import-paste-title" className="modal-title">
                {importKind === THEATER ? "Paste Theater Script Text" : "Paste Film Script Text"}
              </h2>
              <textarea
                className="paste-box"
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                placeholder="Paste script text here..."
                aria-label="Paste script text"
                autoFocus
              />
              <div className="modal-actions">
                <button type="button" className="modal-button" onClick={() => askScriptKind("paste")}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  Back
                </button>
                <button
                  type="button"
                  className="modal-button modal-button-primary"
                  onClick={() => {
                    if (applyImportedText(importText, "pasted text", undefined, { kind: importKind })) closeModal();
                  }}
                  disabled={!importText.trim()}
                >
                  <ClipboardPaste size={16} aria-hidden="true" />
                  Parse And Paste
                </button>
              </div>
            </>,
          )}

        {modal === "help" &&
          renderModal(
            "help-title",
            <>
              <h2 id="help-title" className="modal-title">
                How Sketchy Works
              </h2>
              <dl className="help-list">
                {HELP_TIPS.map((tip, index) => (
                  <div className="help-tip" key={index}>
                    <dt>
                      <span className="help-keys">
                        {tip.keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </span>
                      {tip.when && <span className="help-when">{tip.when}</span>}
                    </dt>
                    <dd>{tip.text}</dd>
                  </div>
                ))}
              </dl>
              <p className="modal-copy help-footer">
                Your scripts save automatically in this browser. Keep several in the tabs at the bottom, and use
                Duplicate to try another version of one.
              </p>
            </>,
            { closeButton: true },
          )}

        {modal === "delete-script" &&
          renderModal(
            "delete-script-title",
            <>
              <h2 id="delete-script-title" className="modal-title">
                Delete This Script?
              </h2>
              <p className="modal-copy">
                "{scriptName(liveScripts.find((script) => script.id === pendingDeleteScriptId) ?? { title })}" will be
                removed from this browser. Restore Backup brings back the last script you deleted.
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="modal-button modal-button-primary"
                  onClick={() => {
                    deleteScript(pendingDeleteScriptId);
                    closeModal();
                  }}
                >
                  Delete Script
                </button>
                <button type="button" className="modal-button" onClick={closeModal}>
                  Cancel
                </button>
              </div>
            </>,
          )}

        <LineMeasurer lines={lines} front={front} blocks={frontMatter} measureRef={measureRef} kind={kind} />

        <div
          ref={pageStackRef}
          className="page-stack"
          aria-label="Screenplay pages"
          onMouseDown={handleEditorMouseDown}
          onCopy={(event) => handleRangeClipboard(event)}
          onCut={(event) => handleRangeClipboard(event, { cut: true })}
          onPaste={handleRangePaste}
        >
          {/* The title page: title, "By" and author, centered on the page. */}
          <div className={`sheet page title-sheet ${kindClass(kind)}`} aria-label="Title page">
            <div className="title-page">
              {/* A textarea so a long title wraps onto more lines, as it does
                  in the PDF. It never holds a line break of its own. */}
              <textarea
                ref={titleInputRef}
                rows={1}
                className="screenplay-title title-page-title"
                value={title}
                onChange={(event) => setTitle(event.target.value.replace(/\s*\n\s*/g, " "))}
                onKeyDown={(event) => {
                  const { selectionStart, value } = event.currentTarget;
                  if (event.key === "Enter" || (event.key === "ArrowDown" && selectionStart === value.length)) {
                    event.preventDefault();
                    const authorInput = document.getElementById("script-author");
                    authorInput?.focus();
                    const end = authorInput?.value.length ?? 0;
                    authorInput?.setSelectionRange(end, end);
                  }
                }}
                aria-label={kind === THEATER ? "Play title" : "Screenplay title"}
              />
              <div className="title-page-by">By</div>
              <input
                id="script-author"
                className="author-input title-page-author"
                value={author}
                placeholder="Author name"
                onChange={(event) => setAuthor(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "ArrowDown") {
                    event.preventDefault();
                    if (kind === THEATER) focusFrontField(1);
                    else focusNextScriptInput();
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    document.querySelector(".screenplay-title")?.focus();
                  }
                }}
                aria-label="Author name"
              />
            </div>
            {kind === THEATER && (
              <div className="title-page-contact" role="group" aria-label="Contact information">
                {CONTACT_FIELDS.map(({ id, label }) => (
                  <input
                    key={id}
                    className="author-input contact-input"
                    data-front-field={`contact-${id}`}
                    value={front.contact[id]}
                    placeholder={label}
                    aria-label={`Contact ${label.toLowerCase()}`}
                    onChange={(event) => updateContact(id, event.target.value)}
                    onKeyDown={(event) => {
                      if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
                      event.preventDefault();
                      focusFrontField(event.key === "ArrowUp" ? -1 : 1, event.currentTarget);
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* A play's front matter, numbered i, ii, iii. */}
          {frontPages.map((blocks, pageIndex) => (
            <div
              className={`sheet page ${kindClass(kind)}`}
              key={`front-${pageIndex}`}
              aria-label={`Front matter page ${romanNumeral(pageIndex + 1)}`}
            >
              <div className="sheet-number">{romanNumeral(pageIndex + 1)}.</div>
              {blocks.map(({ block, gap }) => (
                <div style={{ marginTop: gap }} key={block.id}>
                  {block.type === "text" ? (
                    <FrontField
                      fieldKey={block.field}
                      value={front[block.field]}
                      label={block.field === "setting" ? "Setting" : "Time"}
                      placeholder={FRONT_PLACEHOLDERS[block.field]}
                      multiline
                      focusRef={frontFocusRef}
                      onChange={(text) => setFront((current) => ({ ...current, [block.field]: text }))}
                    />
                  ) : block.type === "character" ? (
                    <div className="cast-row">
                      {CAST_COLUMNS.map(({ id, label }) => (
                        <FrontField
                          key={id}
                          fieldKey={`${block.character.id}-${id}`}
                          value={block.character[id]}
                          label={label}
                          focusRef={frontFocusRef}
                          onChange={(text) => updateCharacter(block.character.id, id, text)}
                          onEnter={(event) =>
                            id === "details" ? addCharacter(block.character.id) : focusFrontField(1, event.currentTarget)
                          }
                        />
                      ))}
                      {front.characters.length > 1 && (
                        <button
                          type="button"
                          className="line-type-toggle line-delete-button cast-delete"
                          onClick={() => deleteCharacter(block.character.id)}
                          aria-label={`Delete ${block.character.name.trim() || "character"}`}
                          title="Delete Character"
                        >
                          <X size={14} aria-hidden="true" />
                        </button>
                      )}
                      {block.character === front.characters.at(-1) && (
                        <button type="button" className="cast-add" onClick={() => addCharacter(block.character.id)}>
                          <Plus size={13} aria-hidden="true" />
                          Add Character
                        </button>
                      )}
                    </div>
                  ) : (
                    <FrontBlockSheet block={block} front={front} />
                  )}
                </div>
              ))}
            </div>
          ))}

          {pages.map((pageLines, pageIndex) => (
            <div className={`sheet page ${kindClass(kind)}`} key={`page-${pageIndex}`} aria-label={`Script page ${pageIndex + 1}`}>
              <PageHeader pageIndex={pageIndex} title={title} author={author} />

              <div className="script-lines">
                {pageLines.map(({ line, gapBefore }) => (
                  <div
                    className={[
                      "script-line",
                      line.type,
                      gapBefore && "has-gap",
                      line.id === activeId && "is-active",
                      line.type === DUAL && selectedSpans.has(line.id) && "is-in-range",
                      lineDrag?.ids.includes(line.id) && "is-being-moved",
                      lineDrag && lineDrag.dropIndex === lines.indexOf(line) && "is-drop-before",
                      lineDrag && lineDrag.dropIndex === lines.length && line === lines[lines.length - 1] && "is-drop-after",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    data-line-id={line.id}
                    key={line.id}
                  >
                    <button
                      type="button"
                      className="line-drag-handle"
                      onPointerDown={(event) => startLineDrag(event, line)}
                      onMouseDown={(event) => event.preventDefault()}
                      tabIndex={-1}
                      aria-label="Move line"
                    >
                      <GripVertical size={15} aria-hidden="true" />
                    </button>
                    {line.id === activeId && (
                      <div
                        className="line-type-menu-wrap"
                        onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget)) {
                            setOpenLineTypeMenuId(null);
                          }
                        }}
                      >
                        <button
                          type="button"
                          className="line-type-toggle"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.preventDefault();
                            setActiveId(line.id);
                            setOpenLineTypeMenuId((current) => (current === line.id ? null : line.id));
                          }}
                          aria-label="Change line type"
                        >
                          <ChevronDown size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="line-type-toggle line-copy-button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.preventDefault();
                            copyBlock(line);
                          }}
                          aria-label="Copy block"
                          title="Copy Block"
                        >
                          <Copy size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="line-type-toggle line-delete-button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.preventDefault();
                            deleteLine(line);
                          }}
                          aria-label="Delete line"
                        >
                          <X size={14} aria-hidden="true" />
                        </button>

                        {openLineTypeMenuId === line.id && (
                          <div className="line-type-menu" role="menu" ref={placeLineTypeMenu}>
                            {lineTypes.map((type) => (
                              <button
                                key={type.id}
                                type="button"
                                className={`line-type-menu-item ${line.type === type.id ? "is-active" : ""}`}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => {
                                  event.preventDefault();
                                  changeLineType(line, type.id);
                                }}
                                role="menuitem"
                              >
                                {type.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {line.styles?.length && line.type !== "character" && line.type !== DUAL ? (
                      // Bold/italic/strike can't show inside a textarea, so the styled
                      // text is drawn underneath it. Courier keeps every style the same
                      // width, so the two line up exactly.
                      <div className="formatted-mirror" aria-hidden="true">
                        <FormattedLineText line={line} />
                      </div>
                    ) : null}

                    {selectedSpans.has(line.id) &&
                      line.type !== DUAL &&
                      (() => {
                        // Highlight for the part of this line inside a selection across lines.
                        const [from, to] = selectedSpans.get(line.id).map((offset) => toBoxOffset(line, offset));
                        const text = isWrapped(line.type) ? parentheticalEditableText(line) : editableText(line);
                        return (
                          <div className="formatted-mirror selection-mirror" aria-hidden="true">
                            {text.slice(0, from)}
                            <mark>{text.slice(from, to) || " "}</mark>
                            {text.slice(to)}
                          </div>
                        );
                      })()}

                    {line.type === DUAL ? (
                      <div className="dual-dialogue-grid">
                        {DUAL_FIELDS.map((field) => renderDualField(line, field))}
                      </div>
                    ) : isWrapped(line.type) ? (
                      <textarea
                        ref={(element) => assignInputRef(line.id, element, true)}
                        className={line.styles?.length ? "is-formatted" : undefined}
                        value={parentheticalEditableText(line)}
                        onFocus={() => handleLineFocus(line.id)}
                        onBlur={(event) => handleLineBlur(event, line.id)}
                        onChange={(event) => handleParentheticalChange(event, line)}
                        onKeyDown={(event) => handleParentheticalKeyDown(event, line)}
                        onSelect={(event) => clampParentheticalSelection(event.target)}
                        rows={1}
                        aria-label={TYPE_BY_ID[line.type].label}
                      />
                    ) : line.type === "character" ? (
                      (() => {
                        const completion = line.id === activeId ? activeCharacterCompletion : null;
                        const typedWidth = completion ? scriptTextWidth(editableText(line)) : 0;
                        const suffixWidth = completion ? scriptTextWidth(completion.suffix) : 0;
                        return (
                          <div className="line-input-wrapper">
                            <input
                              ref={(element) => assignInputRef(line.id, element)}
                              className="line-input"
                              type="text"
                              value={editableText(line)}
                              placeholder={completion ? "" : placeholderFor(kind, line.type)}
                              // Room for the suggested rest of the name, so typed text plus
                              // suggestion sit centered where the accepted name will be.
                              // Theater names are left-aligned, so they need none.
                              style={completion && kind !== THEATER ? { paddingRight: `${suffixWidth}px` } : undefined}
                              onFocus={() => handleLineFocus(line.id)}
                              onBlur={(event) => handleLineBlur(event, line.id)}
                              onChange={(event) => handleLineChange(event, line)}
                              onKeyDown={(event) => handleKeyDown(event, line)}
                              aria-label={TYPE_BY_ID[line.type].label}
                              autoComplete="off"
                            />
                            {completion && (
                              <span
                                className="inline-completion-suffix"
                                style={{
                                  left:
                                    kind === THEATER
                                      ? `calc(3in + ${typedWidth}px)`
                                      : `calc(50% + ${(typedWidth - suffixWidth) / 2}px)`,
                                }}
                                aria-hidden="true"
                              >
                                {completion.suffix}
                              </span>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <textarea
                        ref={(element) => assignInputRef(line.id, element, true)}
                        className={line.styles?.length ? "is-formatted" : undefined}
                        value={editableText(line)}
                        placeholder={placeholderFor(kind, line.type)}
                        onFocus={() => handleLineFocus(line.id)}
                        onBlur={(event) => handleLineBlur(event, line.id)}
                        onChange={(event) => handleLineChange(event, line)}
                        onKeyDown={(event) => handleKeyDown(event, line)}
                        rows={1}
                        aria-label={TYPE_BY_ID[line.type].label}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* The scene list. Desktops show it down the right side; tablets drop
          it down from the Scenes button in the header. */}
      {isSceneMenuOpen && (
        <button
          type="button"
          className="scene-panel-backdrop"
          onMouseDown={keepEditorFocus}
          onClick={() => setIsSceneMenuOpen(false)}
          aria-label="Close scenes"
        />
      )}
      <aside id="scene-panel" className={`scene-panel ${isSceneMenuOpen ? "is-open" : ""}`} aria-label="Scene list">
        <div className="scene-panel-header">
          <h2 className="scene-panel-title">Scenes</h2>
          <span className="scene-panel-count">{sceneCount}</span>
        </div>
        <div className="scene-panel-body">{renderSceneList("panel")}</div>
      </aside>

      <nav className="script-tabs" aria-label="Scripts">
        <div className="script-tab-list" role="tablist">
          {liveScripts.map((script) => (
            <div key={script.id} className={`script-tab ${script.id === activeScriptId ? "is-active" : ""}`}>
              <button
                type="button"
                className="script-tab-name"
                role="tab"
                aria-selected={script.id === activeScriptId}
                onClick={() => switchToScript(script.id)}
                title={scriptName(script)}
              >
                {scriptName(script)}
              </button>
              <button
                type="button"
                className="script-tab-close"
                onClick={() => askToDeleteScript(script.id)}
                aria-label={`Delete ${scriptName(script)}`}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        <div className="script-tab-actions">
          <button type="button" className="script-tab-action" onClick={() => openModal("new-script")}>
            <Plus size={15} aria-hidden="true" />
            New
          </button>
          <button type="button" className="script-tab-action" onClick={duplicateScript}>
            <CopyPlus size={15} aria-hidden="true" />
            Duplicate
          </button>
        </div>
      </nav>

      {/* Phones: everything lives in one menu at the top right. */}
      <div className="mobile-menu">
        <button
          type="button"
          className="mobile-menu-button"
          onMouseDown={keepEditorFocus}
          onClick={() => setIsMenuOpen((open) => !open)}
          aria-label={isMenuOpen ? "Close menu" : "Open menu"}
          aria-expanded={isMenuOpen}
        >
          {isMenuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>

        {isMenuOpen && (
          <>
            <button
              type="button"
              className="mobile-menu-backdrop"
              onMouseDown={keepEditorFocus}
              onClick={() => setIsMenuOpen(false)}
              aria-label="Close menu"
            />
            <nav className="mobile-menu-panel" aria-label="Menu">
              <div className="mobile-menu-row" role="group" aria-label="Editing">
                {formatButtons.map(({ type, label, Icon }) => (
                  <button
                    key={type}
                    type="button"
                    className="icon-action-button icon-action-button--format"
                    onMouseDown={keepEditorFocus}
                    onClick={() => toggleFormat(type)}
                    aria-label={label.toLowerCase()}
                  >
                    <Icon size={18} aria-hidden="true" />
                  </button>
                ))}
                <button
                  type="button"
                  className="icon-action-button icon-action-button--undo"
                  onMouseDown={keepEditorFocus}
                  onClick={undo}
                  disabled={!historyState.canUndo}
                  aria-label="undo"
                >
                  <Undo2 size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-action-button icon-action-button--redo"
                  onMouseDown={keepEditorFocus}
                  onClick={redo}
                  disabled={!historyState.canRedo}
                  aria-label="redo"
                >
                  <Redo2 size={18} aria-hidden="true" />
                </button>
              </div>

              <div className="mobile-menu-section">
                {[
                  {
                    label: "New Script",
                    Icon: Plus,
                    onClick: () => {
                      setIsMenuOpen(false);
                      openModal("new-script");
                    },
                    tone: "new",
                  },
                  { label: "Duplicate Script", Icon: CopyPlus, onClick: duplicateScript, tone: "new" },
                  { label: "Download PDF", Icon: Download, onClick: downloadPdf, tone: "download" },
                  { label: "Copy Script", Icon: Copy, onClick: copyScriptToClipboard, tone: "copy" },
                  { label: "Restore Backup", Icon: RefreshCw, onClick: restoreBackupScript, tone: "restore" },
                  {
                    label: "How It Works",
                    Icon: CircleQuestionMark,
                    onClick: () => {
                      setIsMenuOpen(false);
                      openModal("help");
                    },
                    tone: "help",
                  },
                ].map(({ label, Icon, onClick, tone }) => (
                  <button
                    key={label}
                    type="button"
                    className={`mobile-menu-item mobile-menu-item--${tone}`}
                    onClick={onClick}
                  >
                    <span className="mobile-menu-item-icon">
                      <Icon size={16} aria-hidden="true" />
                    </span>
                    {label}
                  </button>
                ))}
              </div>

              <div className="mobile-menu-section">
                <div className="mobile-menu-heading">Scenes</div>
                {renderSceneList("menu")}
              </div>

              <div className="mobile-menu-section">
                <div className="mobile-menu-heading">Scripts</div>
                {liveScripts.map((script) => (
                  <div
                    key={script.id}
                    className={`mobile-menu-script ${script.id === activeScriptId ? "is-active" : ""}`}
                  >
                    <button
                      type="button"
                      className="mobile-menu-script-name"
                      aria-current={script.id === activeScriptId ? "true" : undefined}
                      onClick={() => switchToScript(script.id)}
                    >
                      {scriptName(script)}
                    </button>
                    <button
                      type="button"
                      className="script-tab-close"
                      onClick={() => askToDeleteScript(script.id)}
                      aria-label={`Delete ${scriptName(script)}`}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>

              {renderThemeToggle("theme-mobile")}
            </nav>
          </>
        )}
      </div>

      <PrintScript title={title} author={author} front={front} frontPages={frontPages} pages={pages} kind={kind} />
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
