# Frontend Standards

Conventions for the Sketchy UI. Follow these when adding or changing anything users see.

## Capitalization

**Capitalize every word in modal titles and button labels**, including short words like "a", "and", "to" and "the".

| Do | Don't |
| --- | --- |
| Upload A Script | Upload a script |
| Parse And Paste | Parse and paste |
| Delete And Start New Script | Delete and Start New Script |
| Start A New Script? | Start a new script? |

This covers:

- Modal titles
- Button labels, including icon buttons' tooltips (`data-tooltip`)
- Option labels in menus and toggles (line types, theme options)

These use normal sentence case instead:

- Body and description text in modals (`.modal-copy`)
- Helper text under a label, such as the accepted-file-types hint, written in parentheses and lowercase: `(this must be a .txt, .pdf file)`
- Status messages (`Copied script to clipboard.`)
- Placeholder text inside inputs
- The screenplay itself

## Modals

- **Colors:** each modal that opens takes the next theme button color in sidebar order: New Script, Download PDF, Copy Script, Upload Script, Restore Backup, then it repeats. Set it through `renderModal` in `src/main.jsx`. Don't hard-code a modal background.
- **Closing:** a modal that only offers choices has an X close button in its top-left corner (`renderModal(..., { closeButton: true })`) instead of a Cancel button. A modal that asks the user to confirm something destructive keeps an explicit Cancel button.
- Clicking the backdrop always closes the modal.

## Pages

- The pages on screen and the downloaded PDF must look identical. Both use the `.sheet` rules in `src/styles.css` and the page geometry constants at the top of `src/main.jsx` (`PAGE_CONTENT_HEIGHT`, `LINE_HEIGHT`, `BLOCK_GAP`). Change them together.
- Every script starts with a title page (title, "By", author, centered across and down the page) with no page number. Script pages after the first show "Title by Author" in light gray at the top left, on the page number's line.
- A play's title page also has contact details at the bottom right. Its front matter follows (character breakdown, setting, time), numbered in lowercase roman numerals where script pages have their number; the script itself still starts at page 1. It lives in `script.front`; film scripts never show it.
- Theater pages have 1in margins all around (6.5in of text). Film keeps a 1.5in left margin (6in of text).
- A script is film or theater (`script.kind`), chosen when it's made. Pages carry `.is-film` or `.is-theater`, and theater-only layout rules hang off `.is-theater`.
- Nothing may change the width of a line's text box on screen (padding, borders, buttons). Controls such as the line-type toggle sit in the page margin.

## Keyboard Shortcuts

- The app handles ⌘/Ctrl+B (bold), ⌘/Ctrl+I (italic), ⌘/Ctrl+Shift+X (strikethrough), ⌘/Ctrl+Z (undo) and ⌘/Ctrl+Shift+Z or Ctrl+Y (redo) itself and always calls `preventDefault`, so the browser's own action for that key (for example Safari's ⌘I "Email This Page") never runs.
- Any new shortcut must do the same, and its toolbar button's tooltip shows the key (`Bold ⌘B`).

## Undo And Redo

- Every change to a script must be undoable. Change lines only through `setLines`, `setTitle`, `setAuthor` or `setFront`: the history effect in `src/main.jsx` records them.
- Typing runs collapse into one step, but only while it stays in one place: moving on to another line, the title or the author starts a new step.
- Anything else (adding, deleting, moving or reordering lines, changing a line's type, formatting) sets `historyRef.current.isolateNext = true` so it's one step of its own.

## Scene List

- Desktops show the scene list down the right side. Tablets drop it down from the Scenes button in the header, and phones list the scenes in the menu.
- A scene is its scene title and every line up to the next scene or act title; an act is its act title and everything up to the next act title. Dragging (or ⌥↑/⌥↓) in the list moves those lines in the script through `moveLines`, as one undo step.
