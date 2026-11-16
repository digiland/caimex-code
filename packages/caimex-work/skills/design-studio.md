---
name: design-studio
description: How to make a visual design: poster, slide or deck, social post, story, flyer, banner, landing page, email, one-page report, menu, invitation, certificate. Load before making anything meant to be looked at rather than read as text.
---

# Making a design

A design is **one self-contained HTML file** in `designs/`, named for what it is:
`designs/<short-name>.html`. The desktop app renders it in its preview panel at the
size you declare, and exports it to PNG or PDF from there, so the file has to look
finished on its own.

## The file

- Declare the size in the head, in CSS pixels:
  `<meta name="caimex:size" content="1080x1350">`
  The app lays the design out at exactly this size and scales it to fit the panel.
- Set `html, body { margin: 0; width: <W>px; }` and make the design fill the size you
  declared. No scrollbars, no content below the fold of a single-page format.
- All CSS inline in one `<style>` block. No JavaScript unless the design needs it.
- Fonts: Google Fonts `<link>`s are fine; always give a system fallback.
- Pictures: use images already in the folder (`../images/...` relative to the design),
  or make one first (image tool if you have one) and save it under `images/`. Never
  hotlink random images from the web.
- Text is real text, not pictures of text, so it stays sharp in PDF.

## Sizes

| Format | Size | Notes |
|---|---|---|
| Poster, flyer | 1080x1350 | Portrait. One strong focal point. |
| Social post (square) | 1080x1080 | Readable as a thumbnail. |
| Story, reel cover | 1080x1920 | Keep text out of the top and bottom 220px. |
| Slide, deck | 1600x900 | One `<section data-page>` per slide, each exactly 1600x900, stacked vertically. |
| Banner, header | 1500x500 | |
| Landing page | 1440x2400 | Sections stacked; this one may run long. |
| Email | 640x1600 | Single column, tables-friendly simple layout. |
| One-page report, menu, certificate | 794x1123 | A4 at 96dpi. |

Multi-page designs (decks, multi-page reports) use one `<section data-page>` per page,
each exactly the declared size; the app counts them to export every page.

## Making it look designed

1. Decide the one thing a viewer should take away, and make it the biggest thing.
2. Pick a palette of 3-5 colours with real contrast (text 4.5:1 or better), and one
   typeface family, two at most, used at a clear scale (e.g. 96 / 48 / 24 / 16).
3. Align to a grid with generous, consistent margins (64px or more at these sizes).
   Fewer words than you think; cut every line that isn't doing work.
4. Avoid template tells: centred everything, gradient blobs, stock "tech" imagery,
   all-caps labels over every heading, emoji as decoration.

## When asked to change it

Edit the same file in place (the person is looking at it in the panel) and keep the
format, size and anything they didn't ask to change. Say in one line what you changed.

## When you're done

Say what you made and where (`designs/<name>.html`), and that it's in the preview panel
under **Made**, where it can be exported to PNG or PDF.
