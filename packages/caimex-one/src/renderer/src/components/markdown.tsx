import DOMPurify from "dompurify"
import { marked } from "marked"
import { createEffect, createMemo, onCleanup, useContext } from "solid-js"
import { highlight } from "../highlight"
import { ImageResultsContext, sameImage } from "./chat-image"
import { previewURL } from "../preview"

// Model output is untrusted HTML once parsed. Sanitize it, and send links to the
// system browser (the main process turns target=_blank into shell.openExternal).
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName !== "A") return
  node.setAttribute("target", "_blank")
  node.setAttribute("rel", "noopener noreferrer")
})

// Code blocks get a language label, a copy button and highlighting. Highlighting waits
// for the text to settle, so a streaming reply isn't re-coloured on every chunk; each
// new render replaces the DOM, and a stale result is dropped once its block is gone.
function enhance(root: HTMLElement) {
  for (const code of root.querySelectorAll<HTMLElement>("pre > code")) {
    const pre = code.parentElement as HTMLPreElement
    if (pre.parentElement?.classList.contains("codeblock")) continue
    const tag = [...code.classList].find((name) => name.startsWith("language-"))?.slice("language-".length)
    const text = (code.textContent ?? "").replace(/\n+$/, "")

    const block = document.createElement("div")
    block.className = "codeblock"
    const bar = document.createElement("div")
    bar.className = "codeblock-bar"
    const label = document.createElement("span")
    label.textContent = tag ?? ""
    const copy = document.createElement("button")
    copy.textContent = "Copy"
    copy.onclick = () =>
      void navigator.clipboard.writeText(text).then(() => {
        copy.textContent = "Copied"
        setTimeout(() => (copy.textContent = "Copy"), 1500)
      })
    bar.append(label, copy)
    pre.replaceWith(block)
    block.append(bar, pre)

    void highlight(text, tag)
      .then((html) => {
        if (!html || !pre.isConnected) return
        const template = document.createElement("template")
        template.innerHTML = html
        const colored = template.content.firstElementChild
        if (colored) pre.replaceWith(colored)
      })
      .catch(() => {})
  }
}

// A reply that links a picture on this computer (![…](/path/to/image.png)). The page
// can't load file paths, so each is shown through the preview once the main process
// allows that one file; one already shown in a picture card is dropped, not doubled.
function localImages(root: HTMLElement, shown: string[]) {
  for (const img of root.querySelectorAll<HTMLImageElement>("img")) {
    const source = img.getAttribute("src") ?? ""
    if (!source.startsWith("/") || img.dataset.local) continue
    const path = decodeURI(source)
    img.dataset.local = "1"
    if (shown.some((other) => sameImage(other, path))) {
      const parent = img.parentElement
      img.remove()
      if (parent?.tagName === "P" && !parent.textContent?.trim() && !parent.children.length) parent.remove()
      continue
    }
    img.removeAttribute("src")
    img.classList.add("md-local-image")
    void window.caimex.studio
      .allowImage(path)
      .then((ok) => {
        if (ok && img.isConnected) img.src = previewURL(path)
        else img.replaceWith(document.createTextNode(img.alt || path))
      })
      .catch(() => img.replaceWith(document.createTextNode(img.alt || path)))
  }
}

export function Markdown(props: { text: string }) {
  const results = useContext(ImageResultsContext)
  let root!: HTMLDivElement
  let timer: ReturnType<typeof setTimeout> | undefined
  const html = createMemo(() => DOMPurify.sanitize(marked.parse(props.text, { gfm: true, async: false })))
  createEffect(() => {
    html()
    localImages(
      root,
      [...results().values()].flatMap((result) => (result.path ? [result.path] : [])),
    )
    clearTimeout(timer)
    timer = setTimeout(() => enhance(root), 350)
  })
  onCleanup(() => clearTimeout(timer))
  return <div ref={root} class="md" innerHTML={html()} />
}
